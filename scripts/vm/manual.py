"""Write operator worksheets for disposable desktop sessions."""

import json
import select
import sys

from monitors import output_settings_match
from vmlib import StepFailed, wait_for

KDE_REQUIRED_CASES = (
    (
        "VM-02/04/05/06/08",
        "In Kate, Firefox and Konsole, open Quick, switch input layouts and insert exact text. "
        "Check caret and focus, modifier release and that paste does not execute a command. "
        "Cancel with Escape, then repeat with a closed source window.",
    ),
    (
        "VM-03/09",
        "Deny a native permission request (RemoteDesktop, GlobalShortcuts, Screenshot or KWallet) "
        "and recover through the desktop UI. Check the explanation and controls, and confirm "
        "the shortcut or insertion works after granting permission.",
    ),
    (
        "VM-20/22",
        "Inspect subtitles and Quick above normal and fullscreen apps. Move between outputs at "
        "100% and 150%, check readability, contrast, truncation and keyboard navigation, then "
        "disable an output while Quick is visible.",
    ),
)

KDE_RECOMMENDED_CASES = (
    (
        "VM-11/14",
        "Already covered by automation. Optionally verify tray Show/Quit, relaunch from the "
        "desktop menu, native file picker and file drop from Dolphin.",
    ),
    (
        "VM-12/16",
        "Already covered by automation. Optionally save a disposable provider credential in "
        "KWallet, lock/unlock the session and check credential availability and hotkeys.",
    ),
    (
        "VM-19",
        "Already covered by automation. Optionally exercise dictation, Dialog and Listening "
        "with the local audio fixture (`~/tyco-vm/sherpa-fixture.py`), switch or close a source "
        "and verify Stop releases capture.",
    ),
    (
        "VM-21",
        "Already covered by automation. Optionally use KDE screenshot permission and crop a "
        "region on each mixed-DPI output, checking the resulting chat attachments.",
    ),
    (
        "VM-23",
        "Already covered by automation. Optionally run "
        "`systemctl --user restart plasma-plasmashell.service` in Konsole and verify tray, "
        "shortcuts, Quick focus and insertion recover.",
    ),
    (
        "VM-24",
        "Already covered by automation. Optionally verify Klipper keeps ordinary copies and "
        "omits transient insertion text.",
    ),
    (
        "VM-18 installation",
        "Already covered by automated package suite (`package.py`). Optionally run manual mode "
        "with `--no-install` to test manual AppImage installation and removal.",
    ),
    (
        "VM-18 upgrade",
        "Install the previous release in a fresh run and create test data. Upgrade to the "
        "candidate and verify the data. Record BLOCKED if no previous release is available.",
    ),
)


def install_appimage(vm, directory):
    installed = f"/home/{vm.user}/.local/lib/tyco/Tyco.AppImage"
    desktop = directory / "com.tyco.app.desktop"
    desktop.write_text(
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=TyCo\n"
        f"Exec={installed} editor\n"
        "Terminal=false\n"
        "Categories=Utility;\n",
        encoding="utf-8",
    )
    vm.ssh(
        "mkdir -p .local/lib/tyco .local/bin .local/share/applications && "
        "install -Dm755 tyco-vm/Tyco.AppImage .local/lib/tyco/Tyco.AppImage && "
        "ln -sf ../lib/tyco/Tyco.AppImage .local/bin/tyco"
    )
    vm.copy_to(desktop, ".local/share/applications/com.tyco.app.desktop")
    vm.ssh(
        "command -v update-desktop-database >/dev/null 2>&1 "
        "&& update-desktop-database .local/share/applications || true"
    )


def configure_displays(directory, guest):
    def displays():
        return json.loads(guest("env-run kscreen-doctor -j"))

    enabled = [
        output
        for output in displays()["outputs"]
        if output["connected"] and output["enabled"]
    ]
    if len(enabled) != 2:
        raise StepFailed(f"Expected two active KDE outputs, observed {len(enabled)}")

    left, right = sorted(
        enabled, key=lambda output: (output["pos"]["x"], output["pos"]["y"])
    )
    left_id, right_id = str(left["id"]), str(right["id"])
    guest(
        f"env-run kscreen-doctor output.{left_id}.scale.1 output.{right_id}.scale.1.5"
    )
    desired = {
        left_id: {"scale": 1, "enabled": True, "connected": True},
        right_id: {"scale": 1.5, "enabled": True, "connected": True},
    }

    def applied():
        state = displays()
        return state if output_settings_match(state["outputs"], desired) else None

    state = wait_for("active KDE displays at 100% and 150%", applied, timeout=20)
    (directory / "manual-displays.json").write_text(
        json.dumps(state, indent=2) + "\n", encoding="utf-8"
    )


def write_checklist(directory, report):
    path = directory / "manual-acceptance.md"
    artifact = report["artifact"]
    os_release = dict(
        line.split("=", 1)
        for line in report["environment"]["os"].splitlines()
        if "=" in line and not line.startswith("#")
    )
    platform = report["profile"]
    title = os_release.get("PRETTY_NAME", platform["name"]).strip('"')
    lines = [
        "# Manual acceptance",
        "",
        "- Tester:",
        f"- Started: {report['startedAt']}",
        f"- Platform: {title}, {platform['desktop']} {platform['session']}",
        f"- Second virtual VGA: {'yes' if report['extraDisplay'] else 'no'}",
        f"- AppImage preinstalled: {'yes' if report.get('manualInstalled') else 'no'}",
        f"- Runner commit: `{report['source']['commit']}`",
        f"- Artifact: `{artifact['path']}`",
        f"- Artifact SHA-256: `{artifact['sha256']}`",
        f"- Run directory: `{directory}`",
    ]
    for key, label in (("cli", "CLI"), ("previousArtifact", "Previous AppImage")):
        if key in report:
            lines.append(f"- {label} SHA-256: `{report[key]['sha256']}`")
    lines.extend(
        (
            "",
            "Record PASS, FAIL, SKIP or BLOCKED and include evidence or the reason.",
            "Use only test data. Record hardware checks separately.",
            "",
        )
    )
    if platform["desktop"] == "KDE":
        lines.extend(("## Required operator checks", ""))
        for identifier, steps in KDE_REQUIRED_CASES:
            lines.extend(
                (f"### {identifier}", "", steps, "", "- Verdict:", "- Evidence:", "")
            )
        lines.extend(
            (
                "## Recommended / diagnostic checks (covered by automation)",
                "",
                "Skip unless diagnosing a regression or verifying a specific workflow manually.",
                "",
            )
        )
        for identifier, steps in KDE_RECOMMENDED_CASES:
            lines.extend(
                (f"### {identifier}", "", steps, "", "- Verdict:", "- Evidence:", "")
            )
    else:
        lines.extend(("Use the repository guide at `docs/manual-acceptance.md`.", "", "## Results", ""))
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def wait_for_session_end(process):
    while process.poll() is None:
        ready, _, _ = select.select([sys.stdin], [], [], 0.5)
        if ready:
            sys.stdin.readline()
            return "Operator ended the session"
    if process.returncode != 0:
        raise StepFailed(f"QEMU exited with status {process.returncode}")
    return "QEMU closed"
