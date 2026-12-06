"""Verify KDE's real screenshot portal, area selection and chat attachment."""

import http.client
import json
import struct
import time

from vmlib import StepFailed, wait_for


def screenshot_to_chat(vm, driver, guest, report, main_handle, activation_id):
    screenshot = vm.run_dir / "screenshot-display.png"
    vm.qmp.screenshot(screenshot)
    width, height = struct.unpack(">II", screenshot.read_bytes()[16:24])

    driver.execute(
        """
        window.tycoVmScreenshot = null;
        window.__TAURI_INTERNALS__.invoke('capture_screenshot_to_chat', {
            activationId: arguments[0],
        }).then(
            () => { window.tycoVmScreenshot = { ok: true }; },
            error => { window.tycoVmScreenshot = { ok: false, error }; },
        );
        """,
        [activation_id],
    )

    def observe(script):
        # Re-read on the same session when WebKit disconnects during a remap.
        try:
            return driver.execute(script)
        except (http.client.RemoteDisconnected, ConnectionResetError):
            return None

    consent = None

    def preview():
        nonlocal consent
        result = observe("return window.tycoVmScreenshot")
        if result is not None:
            raise StepFailed(f"Capture ended before the area selector: {result}")
        image = observe(
            """
            const image = document.querySelector('.screenshot-selector-image');
            if (!image?.naturalWidth) return null;
            const rect = image.getBoundingClientRect();
            return {size: [image.naturalWidth, image.naturalHeight],
                    rect: [rect.x, rect.y, rect.width, rect.height],
                    viewport: [innerWidth, innerHeight], pixelRatio: devicePixelRatio};
            """
        )
        if image or consent is not None:
            return image
        nodes = json.loads(
            guest("env-run python3 tyco-vm/native-ui.py --application xdg-desktop-portal-kde")
        )
        if any(
            node["showing"] and node["name"] == "Allow TyCo to Take Screenshots?"
            for node in nodes
        ):
            consent = nodes
            vm.qmp.screenshot(vm.run_dir / "screenshot-permission.png")
            guest("env-run python3 tyco-vm/native-control.py click xdg-desktop-portal-kde Allow")
        return None

    image = wait_for("portal capture and Tyco area selector", preview, timeout=30)
    report["screenshotCapture"] = image
    image["nativeConsent"] = consent
    if image["size"] != [width, height] or any(
        abs(actual - expected) > 1
        for actual, expected in zip(image["rect"], [0, 0, *image["viewport"]])
    ):
        raise StepFailed(
            f"Selector does not cover the actual {width}x{height} output: {image}"
        )
    vm.qmp.screenshot(vm.run_dir / "screenshot-selector.png")

    def move(x, y):
        vm.qmp.execute(
            "input-send-event",
            events=[
                {
                    "type": "abs",
                    "data": {"axis": "x", "value": round(x * 32767 / (width - 1))},
                },
                {
                    "type": "abs",
                    "data": {"axis": "y", "value": round(y * 32767 / (height - 1))},
                },
            ],
        )

    move(width // 4, height // 4)
    time.sleep(0.1)
    vm.qmp.execute(
        "input-send-event",
        events=[{"type": "btn", "data": {"down": True, "button": "left"}}],
    )
    try:
        time.sleep(0.1)
        move(width // 2, height // 2)
        time.sleep(0.1)
    finally:
        vm.qmp.execute(
            "input-send-event",
            events=[{"type": "btn", "data": {"down": False, "button": "left"}}],
        )
    wait_for(
        "native pointer selected a screenshot region",
        lambda: observe("return Boolean(document.querySelector('.selection-box'))"),
        timeout=5,
    )
    vm.qmp.tap("ret")

    def capture_finished():
        result = observe("return window.tycoVmScreenshot")
        if result is not None and not result["ok"]:
            raise StepFailed(f"Screenshot crop failed: {result['error']}")
        return result

    wait_for("screenshot crop committed", capture_finished, timeout=15)
    driver.call("POST", "/window", {"handle": main_handle})
    crop = wait_for(
        "cropped image loaded in the chat composer",
        lambda: observe(
            """
            const image = document.querySelector('.chat-composer .image-attachment img');
            return image?.naturalWidth ? [image.naturalWidth, image.naturalHeight] : null;
            """
        ),
        timeout=15,
    )
    report["screenshotCapture"]["crop"] = crop
    expected_crop = [width // 2 - width // 4, height // 2 - height // 4]
    if any(abs(actual - expected) > 4 for actual, expected in zip(crop, expected_crop)):
        raise StepFailed(f"Chat received crop {crop}, expected approximately {expected_crop}")
    return "Native portal preview filled the output; physical drag and Enter attached the cropped image to the chat"
