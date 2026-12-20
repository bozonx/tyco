"""Control a fixture window and verify its native fullscreen state."""

import json
import uuid

from vmlib import wait_for


def apply_window_action(vm, guest, target, action):
    prefix = f"/home/{vm.user}/tyco-vm"
    name = f"tyco-vm-window-{uuid.uuid4().hex}"
    path = vm.run_dir / f"{name}.js"
    path.write_text(
        "const target = workspace.windowList().find(w => w.internalId.toString() === "
        + json.dumps(target)
        + f"); if (target) {{ {action} }}"
    )
    vm.copy_to(path, f"tyco-vm/{path.name}")
    loaded = guest(
        f"env-run busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting loadScript ss {prefix}/{path.name} {name}"
    )
    try:
        guest(
            f"env-run busctl --user call org.kde.KWin /Scripting/Script{int(loaded.split()[-1])} org.kde.kwin.Script run"
        )
    finally:
        guest(
            f"env-run busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting unloadScript s {name}"
        )


def set_window_fullscreen(vm, guest, target, enabled):
    apply_window_action(vm, guest, target, f"target.fullScreen = {json.dumps(enabled)};")
    wait_for(
        "actual native fullscreen state",
        lambda: any(
            window["id"] == target and window["fullScreen"] == enabled
            for window in json.loads(vm.ssh("cat tyco-vm/windows.json"))["windows"]
        ),
    )


def focus_window(vm, guest, target):
    apply_window_action(vm, guest, target, "workspace.activeWindow = target;")
    wait_for(
        "actual KWin focus",
        lambda: json.loads(vm.ssh("cat tyco-vm/windows.json"))["activeWindowId"] == target,
    )
