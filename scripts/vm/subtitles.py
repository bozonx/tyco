"""Observe the native subtitle layer and keyboard routing above fullscreen."""

from vmlib import StepFailed, wait_for


def capture_pixels(vm, name, device=None):
    path = vm.run_dir / f"{name}.ppm"
    options = {"device": device} if device else {}
    vm.qmp.execute("screendump", filename=str(path), format="ppm", **options)
    with path.open("rb") as frame:
        magic = frame.readline().strip()
        width, height = map(int, frame.readline().split())
        depth = frame.readline().strip()
        pixels = frame.read()
    if magic != b"P6" or depth != b"255" or len(pixels) != width * height * 3:
        raise StepFailed("QEMU did not return an RGB frame")
    return width, height, pixels


def check_subtitle_surface(
    vm, driver, report, receiver_focused, read_receiver, *, output=None, device=None,
):
    suffix = f"-{output}" if output else ""
    width, height, before = capture_pixels(vm, f"fullscreen-without-subtitles{suffix}", device)
    driver.invoke(
        "publish_subtitles",
        {"view": {
            "mainText": "Native fullscreen subtitle fixture",
            "pendingText": "",
            "secondaryText": "",
            "placeholder": "",
            "errorText": "",
            "isActive": True,
            "stopLabel": "Stop",
            "expandLabel": "Expand",
        }},
    )
    driver.invoke("show_subtitles", {"geometry": None})

    def observed_strip():
        if not receiver_focused() or not read_receiver().get("focused"):
            raise StepFailed("Subtitles took keyboard focus from the fullscreen receiver")
        observed_width, observed_height, after = capture_pixels(vm, f"fullscreen-with-subtitles{suffix}", device)
        if (observed_width, observed_height) != (width, height):
            raise StepFailed("Output mode changed while showing subtitles")
        bottom = (height * 2 // 3) * width * 3
        changed = sum(a != b for a, b in zip(before[bottom:], after[bottom:]))
        return changed if changed > 4000 else None

    try:
        changed = wait_for("visible native subtitle layer", observed_strip, timeout=15)
        vm.qmp.tap("q")
        def received_key():
            state = read_receiver()
            if state.get("text") == "q" and state.get("focused") and receiver_focused():
                return state
            return None

        receiver = wait_for(
            "fullscreen receiver got the physical key through the subtitle layer",
            received_key,
        )
        report.setdefault("fullscreenSubtitles", []).append({
            "output": output,
            "changedColorChannels": changed,
            "frameSize": [width, height],
            "receiver": receiver,
        })
        options = {"device": device} if device else {}
        vm.qmp.execute(
            "screendump", filename=str(vm.run_dir / f"fullscreen-subtitles{suffix}.png"),
            format="png", **options,
        )
    finally:
        driver.invoke("hide_subtitles")
    return "Native subtitle layer visible in the QEMU frame; fullscreen receiver retained focus and got the physical key"
