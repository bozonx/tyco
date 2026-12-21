"""Regression tests for VM isolation and protocol handling; no VM required."""

import http.client
import io
import json
import shutil
import signal
import subprocess
import sys
from pathlib import Path
import tempfile
import threading
from importlib import import_module
import unittest
from unittest.mock import Mock, patch

from vmlib import Qmp, ResourceLock, StepFailed, Vm, run_isolated, sha256, wait_for
from matrix import report_result
from native_scenarios import scenario_checker, single_instance
from webdriver import WebDriver
from media import capture_client_indexes
from monitors import output_settings_match
from accessibility import application_nodes
from tray import tyco_tray_menu
from wallet import WalletFixture


class NativeScenarioTests(unittest.TestCase):
    def test_records_failure_even_when_screenshot_is_unavailable(self):
        with tempfile.TemporaryDirectory() as directory:
            vm = Mock(run_dir=Path(directory))
            vm.qmp.screenshot.side_effect = OSError("No display")
            record, capture = Mock(), Mock()
            check = scenario_checker(vm, record, capture)

            self.assertFalse(check("VM-01", Mock(side_effect=StepFailed("Launch failed"))))
            record.assert_called_once_with("VM-01", "FAIL", "Launch failed")
            capture.assert_called_once_with("VM-01")
            self.assertIn("Launch failed", (vm.run_dir / "VM-01-exception.txt").read_text())

    def test_verifies_the_second_launch_keeps_the_original_owner(self):
        vm = Mock(user="tester")
        vm.ssh.side_effect = ["45\n", "45\n"]
        guest = Mock()
        single_instance(vm, guest, Path("Tyco.AppImage"))
        guest.assert_called_once_with("env-run /home/tester/tyco-vm/Tyco.AppImage editor")


class TrayTests(unittest.TestCase):
    def test_finds_the_tray_by_owner_with_both_object_paths(self):
        vm = Mock()
        vm.ssh.return_value = "42\n"
        for path in (
            "/StatusNotifierItem",
            "/org/ayatana/NotificationItem/tray_icon_tray_app_main_tray",
        ):
            with self.subTest(path=path):
                guest = Mock(
                    side_effect=[
                        json.dumps({"data": [":1.5/StatusNotifierItem", ":1.6" + path]}),
                        json.dumps({"data": [99]}),
                        json.dumps({"data": [42]}),
                        json.dumps({"data": "/MenuBar"}),
                    ]
                )
                self.assertEqual(tyco_tray_menu(vm, guest), (":1.6", "/MenuBar"))
                self.assertIn(f":1.6 {path}", guest.call_args.args[0])

    def test_rejects_duplicate_items_owned_by_tyco(self):
        vm = Mock()
        vm.ssh.return_value = "42\n"
        guest = Mock(
            side_effect=[
                json.dumps({"data": [":1.5/StatusNotifierItem", ":1.6/StatusNotifierItem"]}),
                json.dumps({"data": [42]}),
                json.dumps({"data": [42]}),
            ]
        )
        with self.assertRaisesRegex(StepFailed, "duplicate native tray items"):
            tyco_tray_menu(vm, guest)


class GnomeSetupTests(unittest.TestCase):
    def test_answers_the_native_dialog_while_status_waits_for_binding(self):
        approved = threading.Event()
        driver = Mock()

        def status(command):
            self.assertEqual(command, "get_hotkey_provider_info")
            if not approved.wait(2):
                raise RuntimeError("Binding blocked on unanswered native prompt")
            return {"registered": True}

        driver.invoke.side_effect = status

        def guest(command):
            if "native-ui.py" in command:
                return json.dumps(
                    [
                        {
                            "application": "gnome-control-center-global-shortcuts-provider",
                            "name": "Add",
                            "showing": True,
                            "sensitive": True,
                        }
                    ]
                )
            self.assertIn("native-control.py click", command)
            approved.set()
            return ""

        import_module("gnome-setup").ensure_shortcuts(driver, guest)
        driver.invoke.assert_called_once_with("get_hotkey_provider_info")
        self.assertTrue(approved.is_set())


class AccessibilityTests(unittest.TestCase):
    def test_disconnected_applications_do_not_hide_live_controls(self):
        stale = Mock()
        stale.get_name.side_effect = RuntimeError("Application disconnected")
        live = Mock()
        live.get_name.return_value = "ksecretd"
        desktop = Mock()
        desktop.get_child_count.return_value = 3
        desktop.get_child_at_index.side_effect = [None, stale, live]
        self.assertEqual(list(application_nodes(desktop)), [(live, "ksecretd")])


class WalletFixtureTests(unittest.TestCase):
    def test_checkpoint_locks_the_provider_before_unlock_and_independent_read(self):
        guest = Mock(
            side_effect=[
                json.dumps({"data": ["/collection/test"]}),
                "",
                json.dumps({"data": True}),
            ]
        )
        wallet = WalletFixture(guest)
        wallet.assert_available = Mock(return_value={"byteCount": 37})
        self.assertEqual(
            wallet.checkpoint(Mock(), "fixture", "value"), {"byteCount": 37}
        )
        self.assertIn(" Lock ao 1 /collection/test", guest.call_args_list[1].args[0])
        wallet.assert_available.assert_called_once()


class MonitorConfigurationTests(unittest.TestCase):
    def test_successful_cli_exit_does_not_certify_an_ignored_layout(self):
        stale = [
            {"id": 1, "scale": 1, "pos": {"x": 0, "y": 0}, "priority": 1},
            {"id": 2, "scale": 2, "pos": {"x": 1920, "y": 0}, "priority": 2},
        ]
        desired = {
            "1": {"scale": 1, "pos": {"x": 1280, "y": 0}, "priority": 2},
            "2": {"scale": 1.5, "pos": {"x": 0, "y": 0}, "priority": 1},
        }
        self.assertFalse(output_settings_match(stale, desired))
        actual = [
            {"id": int(identifier), **settings}
            for identifier, settings in desired.items()
        ]
        self.assertTrue(output_settings_match(actual, desired))
        actual[1]["priority"] = 2
        self.assertFalse(output_settings_match(actual, desired))


class AudioClientTests(unittest.TestCase):
    def test_loopback_and_existing_clients_are_not_app_capture_leaks(self):
        outputs = [
            {"index": 12, "owner_module": None},
            {"index": 80, "owner_module": "536870917"},
            {"index": 81, "properties": {"pulse.module.id": "536870917"}},
            {"index": 91, "owner_module": None},
        ]
        self.assertEqual(capture_client_indexes(outputs, {12}, {"536870917"}), {91})
        self.assertEqual(
            capture_client_indexes(outputs[:-1], {12}, {"536870917"}), set()
        )

    def test_a_new_recorder_without_a_module_still_counts_as_a_leak(self):
        self.assertEqual(
            capture_client_indexes(
                [{"index": 92, "owner_module": None}], set(), {"536870917"}
            ),
            {92},
        )


class IsolatedRunTests(unittest.TestCase):
    def child(self, responses):
        process = Mock()
        process.pid = 88123
        process.returncode = 0
        process.communicate.side_effect = responses
        context = Mock()
        context.__enter__ = Mock(return_value=process)
        context.__exit__ = Mock(return_value=False)
        return process, context

    def test_normal_child_keeps_output_and_exit_status(self):
        process, context = self.child([("output", "diagnostics")])
        process.returncode = 1
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("vmlib.subprocess.Popen", return_value=context) as start,
        ):
            path = Path(directory) / "child.log"
            result = run_isolated(["child"], path)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(path.read_text(), "outputdiagnostics")
            self.assertTrue(start.call_args.kwargs["start_new_session"])

    def test_interrupt_waits_for_teardown_before_propagating(self):
        process, context = self.child([KeyboardInterrupt(), ("child teardown", "")])
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("vmlib.subprocess.Popen", return_value=context),
        ):
            path = Path(directory) / "child.log"
            with self.assertRaisesRegex(KeyboardInterrupt, "after child teardown"):
                run_isolated(["child"], path)
            process.send_signal.assert_called_once_with(signal.SIGINT)
            self.assertEqual(process.communicate.call_count, 2)
            self.assertEqual(path.read_text(), "child teardown")

    def test_real_interrupt_reaps_the_isolated_process(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ready = root / "ready"
            log = root / "child.log"
            child = (
                "import os,signal,sys,time; from pathlib import Path; signal.signal(signal.SIGINT,lambda *_:(print('child stopped',flush=True),sys.exit(0))); Path("
                + repr(str(ready))
                + ").write_text(str(os.getpid())); time.sleep(60)"
            )
            helper = (
                "import sys; sys.path.insert(0,"
                + repr(str(Path(__file__).parent))
                + "); from pathlib import Path; from vmlib import run_isolated; run_isolated([sys.executable,'-c',"
                + repr(child)
                + "],Path("
                + repr(str(log))
                + "))"
            )
            process = subprocess.Popen(
                [sys.executable, "-c", helper],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
            try:
                wait_for("isolated child ready", ready.exists, timeout=5, interval=0.02)
                child_pid = int(ready.read_text())
                process.send_signal(signal.SIGINT)
                process.communicate(timeout=10)
                self.assertNotEqual(process.returncode, 0)
                self.assertIn("child stopped", log.read_text())
                with self.assertRaises(ProcessLookupError):
                    import os

                    os.kill(child_pid, 0)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate(timeout=5)

    def test_hung_cleanup_terminates_only_the_child_process_group(self):
        process, context = self.child(
            [
                KeyboardInterrupt(),
                subprocess.TimeoutExpired("child", 180),
                ("terminated", ""),
            ]
        )
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("vmlib.subprocess.Popen", return_value=context),
            patch("vmlib.os.killpg") as terminate,
        ):
            with self.assertRaises(KeyboardInterrupt):
                run_isolated(["child"], Path(directory) / "child.log")
            terminate.assert_called_once_with(process.pid, signal.SIGTERM)


class ResourceLockTests(unittest.TestCase):
    def test_exclusive_lock_rejects_another_owner_and_releases(self):
        with tempfile.TemporaryDirectory() as directory:
            first = ResourceLock(Path(directory), "port:2253")
            with self.assertRaises(StepFailed):
                ResourceLock(Path(directory), "port:2253")
            first.close()
            ResourceLock(Path(directory), "port:2253").close()

    def test_readers_share_a_base_but_block_a_writer(self):
        with tempfile.TemporaryDirectory() as directory:
            first = ResourceLock(Path(directory), "base", shared=True)
            second = ResourceLock(Path(directory), "base", shared=True)
            with self.assertRaises(StepFailed):
                ResourceLock(Path(directory), "base")
            first.close()
            second.close()


class QmpTests(unittest.TestCase):
    def test_events_do_not_hide_command_errors(self):
        qmp = Qmp.__new__(Qmp)
        qmp.socket = Mock()
        with tempfile.TemporaryDirectory() as directory:
            qmp.log = Path(directory) / "events.jsonl"
            qmp.read = Mock(
                side_effect=[{"event": "STOP"}, {"error": {"desc": "denied"}}]
            )
            with self.assertRaisesRegex(StepFailed, "denied"):
                qmp.execute("input-send-event")
            self.assertEqual(json.loads(qmp.log.read_text())["event"], "STOP")

    def test_failed_key_press_releases_all_modifiers(self):
        qmp = Qmp.__new__(Qmp)
        qmp.execute = Mock(side_effect=[None, StepFailed("input failure"), None, None])
        with self.assertRaisesRegex(StepFailed, "input failure"):
            qmp.tap("ctrl", "i")
        calls = qmp.execute.call_args_list
        self.assertEqual(
            [call.kwargs["events"][0]["data"]["down"] for call in calls],
            [True, True, False, False],
        )
        self.assertEqual(calls[-1].kwargs["events"][0]["data"]["key"]["data"], "ctrl")

    def test_unobserved_guest_delivery_fails_and_releases_the_chord(self):
        qmp = Qmp.__new__(Qmp)
        qmp.execute = Mock()
        qmp.verify_keys = Mock(side_effect=StepFailed("No guest key event"))
        with self.assertRaisesRegex(StepFailed, "No guest key event"):
            qmp.tap("ctrl", "i")
        transitions = [
            call.kwargs["events"][0]["data"]["down"]
            for call in qmp.execute.call_args_list
        ]
        self.assertEqual(transitions, [True, True, False, False])
        qmp.verify_keys.assert_called_once_with(("ctrl", "i"))

    def test_invalid_key_release_does_not_leave_control_pressed(self):
        qmp = Qmp.__new__(Qmp)
        qmp.execute = Mock(
            side_effect=[
                None,
                StepFailed("press failed"),
                StepFailed("release failed"),
                None,
            ]
        )
        with self.assertRaisesRegex(StepFailed, "press failed"):
            qmp.tap("ctrl", "invalid")
        last = qmp.execute.call_args_list[-1].kwargs["events"][0]["data"]
        self.assertFalse(last["down"])
        self.assertEqual(last["key"]["data"], "ctrl")


class PreflightTests(unittest.TestCase):
    def test_local_ssh_port_does_not_change_the_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile = root / "vm.json"
            profile.write_text(
                json.dumps({"name": "fedora", "ssh_port": 2253, "user": "tester"})
            )
            local = root / "local.json"
            local.write_text(
                json.dumps(
                    {
                        "fedora": {
                            "base": "base.qcow2",
                            "ssh_key": "key",
                            "directory": "manual",
                            "ssh_port": 2256,
                        }
                    }
                )
            )
            vm = Vm(profile, local_config=local, inventory=True)
            self.assertEqual(vm.port, 2256)
            self.assertEqual(vm.config["ssh_port"], 2253)

    def test_prepared_base_can_be_reached_through_its_historical_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            base = root / "base.qcow2"
            base.touch()
            base.chmod(0o444)
            historical_path = root / "old.qcow2"
            historical_path.symlink_to(base)
            key = root / "key"
            key.touch()
            profile = root / "vm.json"
            profile.write_text(
                json.dumps(
                    {
                        "base": str(historical_path),
                        "ssh_key": str(key),
                        "ssh_port": 0,
                        "user": "tester",
                    }
                )
            )
            vm = Vm(profile, root / "tyco")
            vm.prepared.touch()
            vm.prepared.chmod(0o444)
            (vm.directory / "prepared.json").write_text(
                json.dumps(
                    {
                        "base": str(historical_path),
                        "baseSize": base.stat().st_size,
                        "baseMtimeNs": base.stat().st_mtime_ns,
                        "profileSha256": sha256(profile),
                        "guestSha256": sha256(Path(__file__).with_name("guest.py")),
                    }
                )
            )
            chain = [
                {
                    "filename": str(image),
                    "format": "qcow2",
                    "format-specific": {"data": {"corrupt": False}},
                    "dirty-flag": False,
                }
                for image in (vm.prepared, historical_path)
            ]
            with (
                patch("vmlib.shutil.which", return_value="tool"),
                patch("vmlib.os.access", return_value=True),
                patch("vmlib.shutil.disk_usage", return_value=Mock(free=9 * 1024**3)),
                patch("vmlib.run", return_value=json.dumps(chain)),
            ):
                try:
                    vm.preflight()
                finally:
                    vm.stop()

    def test_shared_base_writable_is_rejected_before_launch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            base = root / "base.qcow2"
            base.touch()
            key = root / "key"
            key.touch()
            profile = root / "vm.json"
            profile.write_text(
                json.dumps(
                    {
                        "base": str(base),
                        "ssh_key": str(key),
                        "ssh_port": 2253,
                        "user": "tester",
                    }
                )
            )
            vm = Vm(profile, root / "tyco", prepare=True)
            with (
                patch("vmlib.shutil.which", return_value="tool"),
                patch("vmlib.os.access", return_value=True),
            ):
                with self.assertRaisesRegex(StepFailed, "frozen read-only"):
                    vm.preflight()
            vm.stop()
            self.assertTrue(base.exists())

    def test_timeout_never_turns_a_missing_observation_into_success(self):
        with self.assertRaisesRegex(StepFailed, "Timed out"):
            wait_for("foreign text", lambda: False, timeout=0)


class MatrixTests(unittest.TestCase):
    def test_keeps_failed_scenarios_even_when_a_requested_check_is_blocked(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            child = subprocess.CompletedProcess(
                [], 1, stdout=f"Artifacts: {directory}\n"
            )
            for checks, expected in (
                ([{"status": "BLOCKED"}], "BLOCKED"),
                ([{"status": "BLOCKED"}, {"status": "FAIL"}], "FAIL"),
            ):
                path.write_text(json.dumps({"result": "FAIL", "checks": checks}))
                with self.subTest(expected=expected):
                    self.assertEqual(
                        report_result(child), {"report": str(path), "status": expected}
                    )


class WebDriverTests(unittest.TestCase):
    def test_start_observes_window_readiness_before_configuring_timeouts(self):
        driver = WebDriver(4444)
        observed = []
        driver.request = Mock(return_value={"sessionId": "fixture"})
        driver.window = Mock(side_effect=lambda *args: observed.append("ready"))
        driver.call = Mock(side_effect=lambda *args: observed.append("timeouts"))
        driver.execute = Mock(return_value="tauri://localhost")
        driver.start("/fixture/tyco")
        self.assertEqual(observed, ["ready", "timeouts"])
        driver.request.assert_called_once()

    def test_origin_read_disconnect_does_not_restart_or_reconfigure_the_app(self):
        driver = WebDriver(4444)
        driver.request = Mock(return_value={"sessionId": "fixture"})
        driver.window = Mock()
        driver.call = Mock(
            side_effect=[
                None,
                http.client.RemoteDisconnected("closed"),
                "tauri://localhost",
            ]
        )
        driver.start("/fixture/tyco")
        driver.request.assert_called_once()
        driver.window.assert_called_once()
        self.assertEqual(len(driver.read_disconnects), 1)
        self.assertEqual(driver.read_disconnects[0]["observation"], "location.origin")
        self.assertEqual(
            [call.args[1] for call in driver.call.call_args_list],
            ["/timeouts", "/execute/sync", "/execute/sync"],
        )

    def test_window_discovery_polls_a_disconnected_read_without_restarting(self):
        driver = WebDriver(4444)
        driver.session = "existing-session"
        driver.call = Mock(
            side_effect=[http.client.RemoteDisconnected("closed"), ["main"], None]
        )
        driver.execute = Mock(return_value=True)
        self.assertEqual(driver.window("main", ".cm-editor"), "main")
        self.assertEqual(driver.session, "existing-session")
        self.assertEqual(len(driver.read_disconnects), 1)
        self.assertEqual(
            [call.args[0] for call in driver.call.call_args_list],
            ["GET", "GET", "POST"],
        )

    def test_disconnected_context_selection_only_repeats_window_observation(self):
        driver = WebDriver(4444)
        driver.session = "existing-session"
        driver.call = Mock(
            side_effect=[
                ["main"],
                http.client.RemoteDisconnected("closed"),
                ["main"],
                None,
            ]
        )
        driver.execute = Mock(return_value=True)
        self.assertEqual(driver.window("main"), "main")
        self.assertEqual(driver.session, "existing-session")
        self.assertEqual(driver.read_disconnects[0]["path"], "/window")

    def test_start_repeats_only_idempotent_driver_configuration(self):
        driver = WebDriver(4444)
        driver.request = Mock(return_value={"sessionId": "fixture"})
        driver.window = Mock()
        driver.call = Mock(
            side_effect=[
                http.client.RemoteDisconnected("closed"),
                None,
                "tauri://localhost",
            ]
        )
        driver.start("/fixture/tyco")
        driver.request.assert_called_once()
        self.assertEqual(
            [call.args[1] for call in driver.call.call_args_list],
            ["/timeouts", "/timeouts", "/execute/sync"],
        )
        self.assertEqual(
            driver.read_disconnects[0]["kind"], "idempotent driver configuration"
        )

    def test_application_error_payload_is_not_a_webdriver_protocol_error(self):
        payload = {"value": {"ok": False, "error": "AccessDenied"}}
        response = io.BytesIO(json.dumps(payload).encode())
        with patch("urllib.request.urlopen", return_value=response):
            result = WebDriver(4444).request("POST", "/execute/async", {})
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"], "AccessDenied")

    def test_native_capture_error_state_is_application_data(self):
        payload = {
            "value": {"error": "Microphone disappeared", "bytes": 3200, "ended": False}
        }
        response = io.BytesIO(json.dumps(payload).encode())
        with patch("urllib.request.urlopen", return_value=response):
            result = WebDriver(4444).request("POST", "/execute/sync", {})
        self.assertEqual(result, payload["value"])

    def test_actual_webdriver_error_fails_the_check(self):
        payload = {"value": {"error": "no such window", "message": "gone"}}
        response = io.BytesIO(json.dumps(payload).encode())
        with patch("urllib.request.urlopen", return_value=response):
            with self.assertRaisesRegex(StepFailed, "no such window"):
                WebDriver(4444).request("POST", "/window", {})


class VmCleanupTests(unittest.TestCase):
    def test_unresponsive_ssh_master_does_not_leave_a_child_process_or_lock(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            profile = root / "profile.json"
            profile.write_text(
                json.dumps(
                    {
                        "base": str(root / "base.qcow2"),
                        "ssh_key": str(root / "key"),
                        "ssh_port": 2253,
                        "user": "tester",
                    }
                )
            )
            vm = Vm(profile, root / "stand", prepare=True)
            vm.sockets = root / "sockets"
            vm.sockets.mkdir()
            (vm.sockets / "ssh").touch()
            vm.locks.append(ResourceLock(root / "locks", "owned-vm"))
            child = subprocess.Popen(
                [sys.executable, "-c", "import time; time.sleep(60)"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            vm.process = child

            def poweroff(_command, timeout):
                child.terminate()
                return ""

            vm.ssh = poweroff
            try:
                with patch(
                    "vmlib.subprocess.run",
                    side_effect=subprocess.TimeoutExpired("ssh -O exit", 3),
                ):
                    vm.stop(keep=True)
                self.assertIsNotNone(
                    child.poll(), "Transport cleanup orphaned the owned process"
                )
                self.assertIsNone(vm.sockets)
                ResourceLock(root / "locks", "owned-vm").close()
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=5)


class EmbeddedJavaScriptTests(unittest.TestCase):
    def test_webdriver_scripts_parse_before_booting_a_vm(self):
        import ast
        import subprocess

        favorites = []
        for path in Path(__file__).parent.glob("*.py"):
            for node in ast.walk(ast.parse(path.read_text())):
                if isinstance(node, ast.Dict):
                    for key, value in zip(node.keys, node.values):
                        if (
                            isinstance(key, ast.Constant)
                            and key.value == "script"
                            and isinstance(value, ast.Constant)
                            and isinstance(value.value, str)
                        ):
                            favorites.append(
                                {
                                    "file": path.name,
                                    "line": value.lineno,
                                    "script": value.value,
                                }
                            )
                elif (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr == "execute"
                    and isinstance(node.func.value, ast.Name)
                    and node.func.value.id == "driver"
                    and node.args
                    and isinstance(node.args[0], ast.Constant)
                    and isinstance(node.args[0].value, str)
                ):
                    favorites.append(
                        {
                            "file": path.name,
                            "line": node.lineno,
                            "script": node.args[0].value,
                        }
                    )
        self.assertTrue(favorites, "No embedded WebDriver scripts were collected")
        validator = "const fs=require('node:fs'); const scripts=JSON.parse(fs.readFileSync(0,'utf8')); const errors=[]; for(const item of scripts){try{new Function(item.script)}catch(error){errors.push({file:item.file,line:item.line,error:error.message})}} process.stdout.write(JSON.stringify(errors)); process.exitCode=errors.length?1:0;"
        result = subprocess.run(
            ["node", "-e", validator],
            input=json.dumps(favorites),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class UpgradeVersionTests(unittest.TestCase):
    def test_reinstall_or_downgrade_never_counts_as_upgrade(self):
        from package import validate_upgrade_versions

        for previous, current in (
            ("0.1.0", "0.1.0"),
            ("0.2.0", "0.1.0"),
            ("0.1.0+old", "0.1.0+new"),
            (None, "0.1.0"),
        ):
            with (
                self.subTest(previous=previous, current=current),
                self.assertRaises(StepFailed),
            ):
                validate_upgrade_versions(previous, current)

    def test_real_version_precedence_including_prereleases(self):
        from package import validate_upgrade_versions

        for previous, current in (
            ("0.0.9", "0.1.0"),
            ("0.1.0-rc.2", "0.1.0-rc.10"),
            ("0.1.0-rc.10", "0.1.0"),
        ):
            with self.subTest(previous=previous, current=current):
                validate_upgrade_versions(previous, current)


class RunnerSnapshotTests(unittest.TestCase):
    def test_running_scenarios_keep_their_original_bytes_after_source_edits(self):
        from run import snapshot_runner

        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "source"
            source.mkdir()
            script = source / "scenario.py"
            script.write_text("ORIGINAL = True\n")
            snapshot = Path(temporary) / "snapshot"
            hashes = snapshot_runner(source, snapshot)
            script.write_text("ORIGINAL = False\n")
            self.assertEqual((snapshot / script.name).read_text(), "ORIGINAL = True\n")
            self.assertEqual(
                hashes[script.name],
                __import__("hashlib").sha256(b"ORIGINAL = True\n").hexdigest(),
            )


class RequestedScopeTests(unittest.TestCase):
    def test_isolation_selects_only_requested_groups_and_never_a_typo(self):
        from run import requested_isolated_cases

        self.assertEqual(requested_isolated_cases("VM-16.reboot"), ["VM-16.reboot"])
        self.assertEqual(len(requested_isolated_cases("VM-16")), 4)
        self.assertEqual(requested_isolated_cases("VM-16.typo"), [])
        self.assertEqual(
            requested_isolated_cases("VM-23"), ["VM-23.plasma-shell-restart"]
        )
        self.assertEqual(requested_isolated_cases("VM-23", is_gnome=True), [])

    def test_combined_fedora_case_satisfies_either_group(self):
        from run import unmatched_requests

        checks = [{"id": "VM-02-04.wayland"}]
        self.assertEqual(unmatched_requests("VM-02,VM-04,VM-04.typo", checks), ["VM-04.typo"])

    def test_unknown_target_cannot_pass_only_bootstrap_checks(self):
        from run import unmatched_requests

        checks = [{"id": "VM-01.startup"}, {"id": "VM-03.allow"}]
        self.assertEqual(unmatched_requests("VM-16.typo", checks), ["VM-16.typo"])

    def test_group_matches_children_but_not_similar_prefixes(self):
        from run import unmatched_requests

        checks = [{"id": "VM-16.reboot"}, {"id": "VM-01.startup"}]
        self.assertEqual(
            unmatched_requests("VM-16,VM-1,VM-16.reboot", checks), ["VM-1"]
        )


class LlmStubTests(unittest.TestCase):
    """The loopback model answers what the scenario set, in both API modes."""

    def setUp(self):
        import socket
        import time
        import urllib.request

        self.urlopen = urllib.request.urlopen
        self.Request = urllib.request.Request
        self.work = Path(tempfile.mkdtemp())
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        (self.work / "llm-stub-reply.json").write_text(json.dumps({"text": "Fixed"}))
        self.server = subprocess.Popen(
            [
                sys.executable,
                str(Path(__file__).with_name("llm-stub.py")),
                str(self.work),
                str(self.port),
            ]
        )
        self.addCleanup(shutil.rmtree, self.work)
        self.addCleanup(self.stop_server)
        for _ in range(100):
            try:
                self.urlopen(self.url("/v1/models"), timeout=1)
                return
            except OSError:
                time.sleep(0.05)
        self.fail("LLM stub did not start")

    def stop_server(self):
        self.server.terminate()
        try:
            self.server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.server.kill()
            self.server.wait(timeout=5)

    def url(self, path):
        return f"http://127.0.0.1:{self.port}{path}"

    def post(self, body):
        request = self.Request(
            self.url("/v1/chat/completions"),
            data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
        )
        return self.urlopen(request, timeout=5).read().decode()

    def test_plain_and_streamed_answers_are_logged(self):
        plain = json.loads(
            self.post({"model": "m", "messages": [{"role": "user", "content": "Ths"}]})
        )
        self.assertEqual(plain["choices"][0]["message"]["content"], "Fixed")
        stream = self.post({"model": "m", "stream": True, "messages": []})
        chunks = [
            json.loads(line[len("data: ") :])
            for line in stream.splitlines()
            if line.startswith("data: {")
        ]
        self.assertEqual(
            "".join(c["choices"][0]["delta"].get("content", "") for c in chunks),
            "Fixed",
        )
        self.assertEqual(chunks[-1]["choices"][0]["finish_reason"], "stop")
        self.assertTrue(stream.rstrip().endswith("data: [DONE]"))
        requests = (self.work / "llm-stub-requests.jsonl").read_text().splitlines()
        self.assertEqual(len(requests), 2)
        self.assertIn("Ths", requests[0])


class RunEnvDefaultsTests(unittest.TestCase):
    def test_load_dotenv_parses_comments_exports_and_quotes(self):
        vm_run = import_module("run")
        with tempfile.TemporaryDirectory() as directory:
            dotenv_file = Path(directory) / ".env"
            dotenv_file.write_text(
                "\n".join(
                    [
                        "# comment",
                        "TYCO_VM_ARTIFACT=\"/path/with spaces/TyCo.AppImage\"",
                        "export TYCO_VM_CTL='/path/to/tyco-ctl'",
                        "EMPTY=",
                        "INVALID_LINE",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            parsed = vm_run.load_dotenv(dotenv_file)
            self.assertEqual(
                parsed,
                {
                    "TYCO_VM_ARTIFACT": "/path/with spaces/TyCo.AppImage",
                    "TYCO_VM_CTL": "/path/to/tyco-ctl",
                    "EMPTY": "",
                },
            )

    def test_env_path_prefers_process_env_over_dotenv(self):
        vm_run = import_module("run")
        dotenv = {
            "TYCO_VM_ARTIFACT": "/from/dotenv.AppImage",
            "TYCO_VM_CTL": "/from/dotenv/tyco-ctl",
            "EMPTY": "   ",
        }
        with patch.dict("os.environ", {"TYCO_VM_ARTIFACT": "/from/env.AppImage"}, clear=True):
            self.assertEqual(
                vm_run.env_path("TYCO_VM_ARTIFACT", dotenv),
                Path("/from/env.AppImage"),
            )
            self.assertEqual(
                vm_run.env_path("TYCO_VM_CTL", dotenv),
                Path("/from/dotenv/tyco-ctl"),
            )
            self.assertIsNone(vm_run.env_path("EMPTY", dotenv))
            self.assertIsNone(vm_run.env_path("MISSING", dotenv))

    def test_resolve_profile_accepts_short_name_and_path(self):
        vm_run = import_module("run")
        expected = vm_run.SCRIPTS / "profiles" / "ubuntu2604-gnome.json"
        self.assertEqual(vm_run.resolve_profile("ubuntu2604-gnome"), expected)
        self.assertEqual(vm_run.resolve_profile("ubuntu2604-gnome.json"), expected)
        self.assertEqual(vm_run.resolve_profile(str(expected)), expected)
        self.assertIn("fedora44-kde", vm_run.available_profiles())
        self.assertIn("ubuntu2604-gnome", vm_run.available_profiles())

    def test_manual_write_checklist_splits_required_and_recommended(self):
        manual = import_module("manual")
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            report = {
                "startedAt": "2026-12-21T14:00:00-0300",
                "extraDisplay": True,
                "manualInstalled": True,
                "source": {"commit": "abc1234"},
                "artifact": {"path": "/tmp/Tyco.AppImage", "sha256": "deadbeef"},
                "profile": {"name": "fedora44-kde", "desktop": "KDE", "session": "wayland"},
                "environment": {"os": 'PRETTY_NAME="Fedora Linux 44"\n'},
            }
            path = manual.write_checklist(directory, report)
            text = path.read_text(encoding="utf-8")
            self.assertIn("- AppImage preinstalled: yes", text)
            self.assertIn("## Required operator checks", text)
            self.assertIn("## Recommended / diagnostic checks (covered by automation)", text)
            self.assertLess(
                text.index("### VM-02/04/05/06/08"),
                text.index("## Recommended / diagnostic checks"),
            )
            self.assertGreater(
                text.index("### VM-24"),
                text.index("## Recommended / diagnostic checks"),
            )

    def test_manual_install_appimage_stages_desktop_entry(self):
        manual = import_module("manual")
        commands = []
        copies = []

        class FakeVm:
            user = "tester"

            def ssh(self, cmd):
                commands.append(cmd)
                return ""

            def copy_to(self, src, dst):
                copies.append((Path(src), dst))

        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            manual.install_appimage(FakeVm(), directory)
            desktop = directory / "com.tyco.app.desktop"
            self.assertTrue(desktop.is_file())
            self.assertIn(
                "Exec=/home/tester/.local/lib/tyco/Tyco.AppImage editor",
                desktop.read_text(encoding="utf-8"),
            )
            self.assertEqual(
                copies, [(desktop, ".local/share/applications/com.tyco.app.desktop")]
            )
            self.assertTrue(
                any("install -Dm755 tyco-vm/Tyco.AppImage" in cmd for cmd in commands)
            )
            self.assertTrue(any("update-desktop-database" in cmd for cmd in commands))


if __name__ == "__main__":
    unittest.main()
