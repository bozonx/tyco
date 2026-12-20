"""Production AppImage desktop integration without WebDriver instrumentation."""

import json
import re
import shlex
import struct
import time

from tray import tyco_tray_menu
from vmlib import ROOT, StepFailed, sha256, wait_for


def validate_upgrade_versions(previous, current):
    def precedence(version):
        match = (
            re.fullmatch(
                r"(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?",
                version,
            )
            if isinstance(version, str)
            else None
        )
        if not match:
            raise StepFailed(
                "Both actual applications must report semantic release versions"
            )
        prerelease = match[4]
        identifiers = (
            tuple(
                (0, int(value)) if value.isdecimal() else (1, value)
                for value in prerelease.split(".")
            )
            if prerelease
            else ()
        )
        return tuple(int(match[index]) for index in (1, 2, 3)) + (
            int(prerelease is None),
            identifiers,
        )

    if precedence(previous) >= precedence(current):
        raise StepFailed(
            "Upgrade requires an older actual release version; reinstall/downgrade does not count"
        )


def run_package_checks(*, vm, args, guest, record, report, setup_observer):
    metadata_path = args.artifact.with_name(args.artifact.name + ".build.json")
    if not metadata_path.is_file():
        raise StepFailed(
            "Package acceptance requires the release .AppImage.build.json produced by build-appimage.py --release"
        )
    metadata = json.loads(metadata_path.read_text())
    if metadata.get("profile") != "release" or metadata.get("artifactSha256") != sha256(
        args.artifact
    ):
        raise StepFailed("Release build provenance does not match the package")
    if args.ctl is None:
        raise StepFailed("Package acceptance requires --ctl")
    if metadata.get("cliSha256") != report["cli"]["sha256"]:
        raise StepFailed("Release build provenance does not match the CLI")
    current_version = json.loads((ROOT / "package.json").read_text())["version"]
    report["productionBuild"] = metadata
    prefix = f"/home/{vm.user}/tyco-vm"
    installed = f"/home/{vm.user}/.local/lib/tyco/Tyco.AppImage"
    config = json.loads(
        (ROOT / "packages/shared/src/user-config-defaults.json").read_text()
    )
    config["configVersion"] = json.loads(
        (ROOT / "packages/shared/src/config-version.json").read_text()
    )
    config["language"]["ui"] = "en-US"
    config["appearance"]["theme"] = "dark"
    config["hotkeys"] = dict.fromkeys(config["hotkeys"], "")
    config["hotkeys"]["launcherPages"] = {}
    fixture = vm.run_dir / "package-config.json"
    fixture.write_text(json.dumps(config))
    if args.clean_package:
        vm.ssh(
            "test ! -e .config/com.tyco.app && test ! -e .local/share/com.tyco.app"
            " && test ! -e .local/share/applications/com.tyco.app.desktop"
            " && test ! -e .local/bin/tyco && test ! -e .local/lib/tyco"
        )
    vm.ssh("mkdir -p .local/lib/tyco .local/bin .local/share/applications")

    def seed_preserved_data():
        vm.ssh(
            "mkdir -p .local/share/com.tyco.app && "
            "printf %s 'VM package user data fixture' > .local/share/com.tyco.app/vm-preserved.txt"
        )

    if not args.clean_package:
        seed_preserved_data()
        vm.ssh(
            'printf %s \'{"formatVersion":1,"dataId":"00000000-0000-4000-8000-000000000001"}\' > .local/share/com.tyco.app/tyco-user.json'
        )
        if not args.previous_artifact:
            vm.copy_to(fixture, ".local/share/com.tyco.app/config.json")
    desktop = vm.run_dir / "com.tyco.app.desktop"
    desktop.write_text(
        f"[Desktop Entry]\nType=Application\nName=TyCo\nExec={installed} editor\nTerminal=false\nCategories=Utility;\n"
    )
    initial_artifact = (
        "Previous.AppImage" if args.previous_artifact else "Tyco.AppImage"
    )
    vm.ssh(
        f"cp tyco-vm/{initial_artifact} .local/lib/tyco/Tyco.AppImage && chmod 755 .local/lib/tyco/Tyco.AppImage && ln -s ../lib/tyco/Tyco.AppImage .local/bin/tyco"
    )
    vm.copy_to(desktop, ".local/share/applications/com.tyco.app.desktop")
    vm.ssh(
        "desktop-file-validate .local/share/applications/com.tyco.app.desktop && update-desktop-database .local/share/applications"
    )
    setup_observer()
    guest(
        "env-run busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status IsEnabled b true"
    )
    guest(
        "env-run busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status ScreenReaderEnabled b true"
    )

    def status():
        try:
            return json.loads(guest(f"env-run {prefix}/tyco-ctl status", timeout=10))
        except StepFailed:
            return None

    def launch():
        code = "import subprocess; log=open('tyco-vm/package-launch.log','ab'); p=subprocess.Popen(['env','QT_QUICK_BACKEND=software','LIBGL_ALWAYS_SOFTWARE=1','gtk-launch','com.tyco.app'],stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True); print(p.pid)"
        guest("env-run python3 -c " + shlex.quote(code))
        info = wait_for("production CLI service", status, timeout=60)
        wait_for(
            "production native window",
            lambda: any(
                window["resourceClass"] == "tyco" and window["normalWindow"]
                for window in json.loads(vm.ssh("cat tyco-vm/windows.json"))["windows"]
            ),
            timeout=30,
        )
        return info

    def stop():
        service, menu = tyco_tray_menu(vm, guest)
        layout = json.loads(
            guest(
                f"env-run busctl --user --json=short call -- {service} {menu} com.canonical.dbusmenu GetLayout iias 0 -1 0"
            )
        )
        matches = []

        def visit(value):
            if isinstance(value, list):
                if (
                    len(value) >= 2
                    and isinstance(value[0], int)
                    and isinstance(value[1], dict)
                ):
                    label = value[1].get("label", {})
                    if isinstance(label, dict):
                        label = label.get("data", "")
                    if str(label).replace("&", "").lower().startswith("quit"):
                        matches.append(value[0])
                for child in value:
                    visit(child)
            elif isinstance(value, dict):
                for child in value.values():
                    visit(child)

        visit(layout)
        if len(matches) != 1:
            raise StepFailed("Production tray does not expose one Quit action")
        guest(
            f"env-run busctl --user call {service} {menu} com.canonical.dbusmenu Event isvu {matches[0]} clicked i 0 0"
        )
        wait_for(
            "production process exits",
            lambda: vm.ssh("pgrep -xc tyco || true").strip() == "0",
        )
        runtime_probe = (
            "import json,pathlib; target=pathlib.Path("
            + repr(installed)
            + ").stat(); active=[]\n"
            "for process in pathlib.Path('/proc').iterdir():\n"
            " if not process.name.isdigit(): continue\n"
            " try:\n"
            "  image=(process/'exe').stat()\n"
            "  if (image.st_dev,image.st_ino)==(target.st_dev,target.st_ino):\n"
            "   active.append({'pid':int(process.name),'cmdline':(process/'cmdline').read_text().replace(chr(0),' ').strip(),'wait':(process/'wchan').read_text().strip(),'cwd':str((process/'cwd').readlink())})\n"
            " except (OSError,PermissionError): pass\n"
            "print(json.dumps(active))"
        )
        observation = {"activeRuntimePids": [], "processes": []}
        report.setdefault("productionRuntimeExitChecks", []).append(observation)

        def runtime_exited():
            active = json.loads(vm.ssh("python3 -c " + shlex.quote(runtime_probe)))
            observation["activeRuntimePids"] = [item["pid"] for item in active]
            observation["processes"] = active
            return not active

        wait_for(
            "AppImage runtime exits after native tray Quit", runtime_exited, timeout=20
        )

    def replace_installed_image():
        vm.ssh(
            "cp tyco-vm/Tyco.AppImage .local/lib/tyco/Tyco.AppImage.next && chmod 755 .local/lib/tyco/Tyco.AppImage.next && mv -f .local/lib/tyco/Tyco.AppImage.next .local/lib/tyco/Tyco.AppImage"
        )

    def complete_onboarding():
        def start_fresh_button():
            nodes = json.loads(guest("env-run python3 tyco-vm/native-ui.py all"))
            return next(
                (node for node in nodes if node["name"] == "Start fresh"
                 and node["role"] in {"button", "push button"} and node["showing"]),
                None,
            )

        from kwin import focus_window

        wait_for("first-run data folder setup", start_fresh_button, timeout=20)
        windows = json.loads(vm.ssh("cat tyco-vm/windows.json"))
        main = next(
            window for window in windows["windows"]
            if window["resourceClass"] == "tyco" and window["title"]
        )
        def service_owner():
            reply = guest(
                "env-run busctl --user --json=short call org.freedesktop.DBus "
                "/org/freedesktop/DBus org.freedesktop.DBus GetNameOwner s org.tyco.Service "
                "2>/dev/null || true"
            )
            return json.loads(reply)["data"][0] if reply.strip() else None

        previous_owner = service_owner()
        if not previous_owner:
            raise StepFailed("Tyco did not own its service before onboarding")
        focus_window(vm, guest, main["id"])
        for _ in range(8):
            button = start_fresh_button()
            if button and button["focused"]:
                break
            vm.qmp.tap("tab")
        else:
            raise StepFailed("Start fresh could not be focused with the physical Tab key")
        vm.qmp.screenshot(vm.run_dir / "production-onboarding.png")
        vm.qmp.tap("ret")
        wait_for(
            "new data folder created by the product",
            lambda: vm.ssh(
                "test ! -f .local/share/com.tyco.app/tyco-user.json || echo ready"
            ).strip() and (owner := service_owner()) and owner != previous_owner,
        )

    def accept_shortcut_permission():
        from kwin import focus_window

        def windows():
            return json.loads(vm.ssh("cat tyco-vm/windows.json"))

        def portal_window():
            return next(
                (window for window in windows()["windows"]
                 if "Global Shortcuts Requested" in window["title"]),
                None,
            )

        dialog = wait_for("first-run KDE shortcut permission", portal_window, timeout=20)
        focus_window(vm, guest, dialog["id"])
        vm.qmp.tap("ret")
        wait_for("shortcut permission dialog closed", lambda: portal_window() is None)
    def physical_insertion():
        from kwin import focus_window

        def windows():
            return json.loads(vm.ssh("cat tyco-vm/windows.json"))

        receiver_pid = int(guest("receiver wayland").strip())

        def receiver_state():
            raw = vm.ssh("cat tyco-vm/receiver-wayland.json 2>/dev/null || true")
            return json.loads(raw) if raw.strip() else {}

        receiver = wait_for(
            "independent Wayland receiver window",
            lambda: next((window for window in windows()["windows"] if window["pid"] == receiver_pid), None),
        )
        def focused_quick():
            observed = windows()
            return any(
                window["id"] == observed["activeWindowId"]
                and window["resourceClass"] == "tyco"
                and not window["title"]
                for window in observed["windows"]
            )

        def type_in_quick():
            focus_window(vm, guest, receiver["id"])
            wait_for("receiver focused before shortcut", lambda: receiver_state().get("focused"))
            vm.qmp.tap("ctrl", "alt", "shift", "w")
            wait_for("production Quick got native focus", focused_quick)
            vm.qmp.tap("ctrl", "a")
            vm.qmp.tap("q")
            vm.qmp.tap("ret")

        def delivered():
            state = receiver_state()
            return state.get("text") == "q" and state.get("focused")

        application = "xdg-desktop-portal-kde"

        def permission_or_delivery():
            if delivered():
                return {"delivered": True}
            nodes = json.loads(guest(f"env-run python3 tyco-vm/native-ui.py --application {application}"))
            if any(node["showing"] and node["name"] == "Remote Control" for node in nodes):
                return {"delivered": False, "nodes": nodes}
            return None

        type_in_quick()
        outcome = wait_for("physical insertion or native permission", permission_or_delivery)
        if not outcome["delivered"]:
            report["productionInsertionConsent"] = outcome["nodes"]
            if not any(
                node["showing"] and node["name"] == "TyCo is asking for special privileges:"
                for node in outcome["nodes"]
            ):
                raise StepFailed("Unexpected production RemoteDesktop requester")
            guest(f"env-run python3 tyco-vm/native-control.py click {application} Approve")
            wait_for(
                "production RemoteDesktop dialog closed",
                lambda: not any(window["title"] == "Remote Control" for window in windows()["windows"]),
            )
            if receiver_state().get("text") != "":
                raise StepFailed("Insertion reached the receiver before the permission request finished")
            type_in_quick()
        wait_for("exact physical typing and insertion in the separate process", delivered)
        report["productionQuickReceiver"] = receiver_state()

    upgraded = False
    try:
        if args.previous_artifact:
            previous_status = launch()
            if args.clean_package:
                seed_preserved_data()
            report["previousReleaseStatus"] = previous_status
            validate_upgrade_versions(previous_status.get("version"), current_version)
            stop()
            previous_config = json.loads(vm.ssh("cat .local/share/com.tyco.app/config.json"))
            previous_config["appearance"]["theme"] = "dark"
            previous_config["language"]["ui"] = "en-US"
            # the hotkeys are kept in device.json, apart from the user data
            saved = vm.run_dir / "previous-release-config.json"
            saved.write_text(json.dumps(previous_config))
            vm.copy_to(saved, ".local/share/com.tyco.app/config.json")
            replace_installed_image()
            current_status = launch()
            if current_status.get("version") != current_version:
                raise StepFailed(
                    "Upgraded application does not report the current release version"
                )
            migrated = json.loads(vm.ssh("cat .local/share/com.tyco.app/config.json"))
            if (
                migrated["appearance"]["theme"] != "dark"
                or migrated["language"]["ui"] != "en-US"
                or vm.ssh("cat .local/share/com.tyco.app/vm-preserved.txt").strip()
                != "VM package user data fixture"
            ):
                raise StepFailed("Upgrade lost saved preferences or user data")
            report["upgradedReleaseStatus"] = current_status
            upgraded = True
            record(
                "VM-18.upgrade",
                "PASS",
                "Two distinct actual release versions launched; older application configuration migrated with retained preferences and user data",
            )
            stop()
        report["productionStatus"] = launch()
        if args.clean_package and not args.previous_artifact:
            accept_shortcut_permission()
            complete_onboarding()
            record(
                "VM-18.first-run-data",
                "PASS",
                "Start fresh created the data marker and restarted the packaged application",
            )
            seed_preserved_data()
        if report["productionStatus"].get("version") != current_version:
            raise StepFailed(
                "Production artifact version does not match the current project version"
            )
        tyco_tray_menu(vm, guest)
        vm.qmp.screenshot(vm.run_dir / "production-installed.png")
        vm.ssh(
            "for pid in $(pgrep -x tyco); do cat /proc/$pid/maps; done > tyco-vm/production-app-maps.txt"
        )
        record(
            "VM-18.install-launch",
            "PASS",
            "Release AppImage installed with validated desktop entry and launcher symlink; actual desktop launch, native window, CLI and tray observed",
        )
        guest(
            f"env-run {prefix}/tyco-ctl open editor --text 'VM production package text'"
        )
        wait_for(
            "production editor has native focus",
            lambda: (
                lambda state: any(
                    window["id"] == state["activeWindowId"]
                    and window["resourceClass"] == "tyco"
                    for window in state["windows"]
                )
            )(json.loads(vm.ssh("cat tyco-vm/windows.json"))),
            timeout=20,
        )
        vm.ssh(
            "printf %s 'Unrelated clipboard sentinel' | python3 tyco-vm/guest.py env-run -- wl-copy --type text/plain > /dev/null 2>tyco-vm/package-clipboard.log"
        )
        state = json.loads(vm.ssh("cat tyco-vm/windows.json"))
        window = next(
            window
            for window in state["windows"]
            if window["id"] == state["activeWindowId"]
        )
        geometry = window["geometry"]
        image_width, image_height = struct.unpack(
            ">II", (vm.run_dir / "production-installed.png").read_bytes()[16:24]
        )
        x = int((geometry["x"] + geometry["width"] / 2) * 32767 / image_width)
        y = int((geometry["y"] + geometry["height"] / 2) * 32767 / image_height)
        try:
            vm.qmp.execute(
                "input-send-event",
                events=[
                    {"type": "abs", "data": {"axis": "x", "value": x}},
                    {"type": "abs", "data": {"axis": "y", "value": y}},
                    {"type": "btn", "data": {"down": True, "button": "left"}},
                ],
            )
            time.sleep(0.06)
        finally:
            vm.qmp.execute(
                "input-send-event",
                events=[{"type": "btn", "data": {"down": False, "button": "left"}}],
            )
            time.sleep(0.06)
        vm.qmp.tap("ctrl", "a")
        vm.qmp.tap("ctrl", "c")

        def copied_text():
            probe = (
                "import json,subprocess; result=subprocess.run(['wl-paste','--no-newline','--type','text/plain'],capture_output=True,text=True,timeout=3); "
                "print(json.dumps({'exitCode':result.returncode,'text':result.stdout,'error':result.stderr}))"
            )
            observed = json.loads(guest("env-run python3 -c " + shlex.quote(probe)))
            report.setdefault("productionClipboardObservations", []).append(observed)
            report["productionCopiedText"] = observed["text"]
            return (
                observed["exitCode"] == 0
                and observed["text"] == "VM production package text"
            )

        wait_for("exact production editor copy", copied_text, timeout=20)
        record(
            "VM-18.offline-ui",
            "PASS",
            "Real production editor focused independently; physical Select All/Copy returned exact CLI-delivered text through the native clipboard while external egress was blocked",
        )
        if args.clean_package and not args.previous_artifact:
            physical_insertion()
            record(
                "VM-18.physical-insertion",
                "PASS",
                "Physical global shortcut and typed text reached an independent Wayland receiver",
            )
        stop()
        def installed_user_data():
            return vm.ssh(
                "cd .local/share/com.tyco.app && "
                "sha256sum tyco-user.json vm-preserved.txt && "
                "if test -f config.json; then sha256sum config.json; fi"
            )

        before_reinstall = installed_user_data()
        replace_installed_image()
        require_preserved = installed_user_data()
        if require_preserved != before_reinstall:
            raise StepFailed(
                "Same-version reinstall changed configuration or user data"
            )
        report["productionRestartStatus"] = launch()
        record(
            "VM-18.reinstall",
            "PASS",
            "Same release reinstalled and launched successfully; exact config/user-data hashes retained; this does not count as an upgrade",
        )
        if (
            vm.ssh("cat .local/share/com.tyco.app/vm-preserved.txt").strip()
            != "VM package user data fixture"
        ):
            raise StepFailed("Production restart lost user data")
        record(
            "VM-18.restart",
            "PASS",
            "Production tray Quit and desktop relaunch succeeded; user data retained",
        )
        stop()
        vm.ssh(
            "rm .local/share/applications/com.tyco.app.desktop .local/bin/tyco .local/lib/tyco/Tyco.AppImage && rmdir .local/lib/tyco && update-desktop-database .local/share/applications"
        )
        vm.ssh(
            "test ! -e .local/bin/tyco && test ! -e .local/share/applications/com.tyco.app.desktop"
        )
        if installed_user_data() != before_reinstall:
            raise StepFailed("Removal changed configuration or user data")
        record(
            "VM-18.uninstall",
            "PASS",
            "AppImage, launcher and desktop entry removed; application stopped and user data/config retained",
        )
    except Exception as error:
        record("VM-18.package", "FAIL", str(error))
    if not args.previous_artifact:
        record(
            "VM-18.upgrade",
            "BLOCKED",
            "A previous real release artifact is required; reinstalling the same version cannot validate migrations",
        )
    elif not upgraded:
        record(
            "VM-18.upgrade",
            "FAIL",
            "Upgrade did not complete; see package failure and previous release diagnostics",
        )
