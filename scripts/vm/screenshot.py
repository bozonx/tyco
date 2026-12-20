"""Verify KDE's real screenshot portal, area selection and chat attachment."""

import http.client
import json
import shlex
import struct
import time

from vmlib import StepFailed, wait_for


def screenshot_to_chat(
    vm, driver, guest, report, main_handle, activation_id, *,
    allow=True, expected_colors=(),
):
    screenshot = vm.run_dir / "screenshot-display.png"
    vm.qmp.screenshot(screenshot)
    width, height = struct.unpack(">II", screenshot.read_bytes()[16:24])

    driver.execute(
        """
        window.tycoVmScreenshot = null;
        const ipc = window.__TAURI_INTERNALS__;
        const capture = () => ipc.invoke('capture_screenshot_to_chat', {
            activationId: arguments[0],
        });
        const setup = arguments[1] ? ipc.invoke('plugin:event|listen', {
            event: 'app://screenshot-select-area',
            target: { kind: 'Any' },
            handler: ipc.transformCallback(event => {
                window.tycoVmSelectionId = event.payload.selectionId;
            })
        }) : Promise.resolve();
        setup.then(capture).then(
            () => { window.tycoVmScreenshot = { ok: true }; },
            error => { window.tycoVmScreenshot = { ok: false, error }; },
        );
        """,
        [activation_id, bool(expected_colors)],
    )

    def observe(script, args=None):
        # Re-read on the same session when WebKit disconnects during a remap.
        try:
            return driver.execute(script, args)
        except (http.client.RemoteDisconnected, ConnectionResetError):
            return None

    consent = None
    attachment = "return document.querySelectorAll('.chat-composer .image-attachment img').length"

    def preview():
        nonlocal consent
        result = observe("return window.tycoVmScreenshot")
        if result is not None:
            if not allow and consent is not None:
                return result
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
        if image and (not allow or consent is None):
            raise StepFailed("Screenshot preview appeared without fresh native permission")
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
            button = "Allow" if allow else "Deny"
            guest(f"env-run python3 tyco-vm/native-control.py click xdg-desktop-portal-kde {button}")
        return None

    if not allow:
        result = wait_for("screenshot request finished after native denial", preview, timeout=30)
        report["screenshotDenial"] = {"nativeConsent": consent, "result": result}
        driver.call("POST", "/window", {"handle": main_handle})
        if driver.execute(attachment) != 0:
            raise StepFailed("Denied screenshot attached an image to the clean chat")
        return "Native screenshot permission denied; no preview or chat attachment"

    image = wait_for("portal capture and Tyco area selector", preview, timeout=30)
    report["screenshotCapture"] = image
    image["nativeConsent"] = consent
    if not expected_colors and (image["size"] != [width, height] or any(
        abs(actual - expected) > 1
        for actual, expected in zip(image["rect"], [0, 0, *image["viewport"]])
    )):
        raise StepFailed(
            f"Selector does not cover the actual {width}x{height} output: {image}"
        )
    vm.qmp.screenshot(vm.run_dir / "screenshot-selector.png")
    if expected_colors:
        markers = observe(
            """
            const image = document.querySelector('.screenshot-selector-image');
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            return arguments[0].map(color => {
              const matches = (x, y) => {
                const index = (y * canvas.width + x) * 4;
                return color.every((value, channel) => pixels[index + channel] === value);
              };
              for (let y = 32; y < canvas.height - 32; y += 32) {
                for (let x = 32; x < canvas.width - 32; x += 32) {
                  if ([-16, 0, 16].every(dy =>
                    [-16, 0, 16].every(dx => matches(x + dx, y + dy))))
                    return [x, y];
                }
              }
              return null;
            });
            """,
            [expected_colors],
        )
        image["markerPixels"] = markers
        if not markers or any(point is None for point in markers):
            raise StepFailed(f"Portal image did not show the markers from both outputs: {markers}")
        xs, ys = zip(*markers)
        crop = {
            "x": min(xs) - 16,
            "y": min(ys) - 16,
            "width": max(xs) - min(xs) + 32,
            "height": max(ys) - min(ys) + 32,
        }
        selection_id = wait_for(
            "selector ID from the actual desktop event",
            lambda: observe("return window.tycoVmSelectionId"),
        )
        driver.invoke("confirm_screenshot_crop", {"selectionId": selection_id, "crop": crop})
        wait_for(
            "mixed-output screenshot capture finished",
            lambda: observe("return window.tycoVmScreenshot"),
        )
        driver.call("POST", "/window", {"handle": main_handle})
        pixels = wait_for(
            "both output colors in the cropped attachment",
            lambda: observe(
                """
                const image = document.querySelector('.chat-composer .image-attachment img');
                if (!image?.naturalWidth) return null;
                const [crop, markers] = arguments;
                const canvas = document.createElement('canvas');
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(image, 0, 0);
                return {
                  size: [canvas.width, canvas.height],
                  colors: markers.map(([x,y]) =>
                    Array.from(ctx.getImageData(x - crop.x, y - crop.y, 1, 1).data).slice(0,3))
                };
                """,
                [crop, markers],
            ),
            timeout=15,
        )
        image["mixedOutputCrop"] = {"rect": crop, "attachment": pixels}
        # Chat images are encoded as WebP, so RGB channels can change slightly.
        colors_match = all(
            abs(actual - expected) <= 4
            for sample, marker in zip(pixels["colors"], expected_colors, strict=True)
            for actual, expected in zip(sample, marker, strict=True)
        )
        if pixels["size"] != [crop["width"], crop["height"]] or not colors_match:
            raise StepFailed(f"Unexpected mixed-output cropped pixels: {pixels}")
        return "Native screenshot contained both mixed-DPI outputs and the cropped chat attachment retained both markers at the expected pixels"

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


def mark_outputs(vm, guest):
    from kwin import apply_window_action
    from manual import configure_displays

    configure_displays(vm.run_dir, guest)
    state = json.loads((vm.run_dir / "manual-displays.json").read_text())
    enabled = sorted(
        (output for output in state["outputs"] if output["enabled"] and output["connected"]),
        key=lambda output: output["pos"]["x"],
    )
    colors = [[255, 0, 255], [0, 255, 0]]
    prefix = f"/home/{vm.user}/tyco-vm"
    for index, (output, color) in enumerate(zip(enabled, colors)):
        title = f"Tyco output marker {index}"
        guest("env-run " + shlex.join([
            "systemd-run", "--user", "--quiet", "--collect",
            f"--unit=tyco-vm-color-output-{index}", "python3",
            prefix + "/color-output.py", title, *map(str, color),
        ]))

        def target_window():
            snapshot = json.loads(vm.ssh("cat tyco-vm/windows.json"))
            return next((window for window in snapshot["windows"] if window["title"] == title), None)

        target = wait_for("native color fixture window", target_window)
        x, y = output["pos"]["x"], output["pos"]["y"]
        apply_window_action(
            vm, guest, target["id"],
            f"workspace.sendClientToScreen(target, workspace.screenAt({{x:{x + 32},y:{y + 32}}}));"
            "target.fullScreen = true;",
        )

        def on_output():
            window = target_window()
            return window and window["fullScreen"] and (
                window["geometry"]["x"], window["geometry"]["y"]
            ) == (x, y)

        wait_for("full-screen marker on its independent output", on_output)
    return colors
