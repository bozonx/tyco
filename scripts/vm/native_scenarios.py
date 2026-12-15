"""Assertions shared by the native desktop fixtures."""

import traceback

from vmlib import StepFailed, wait_for


def single_instance(vm, guest, artifact):
    executable = "Tyco.AppImage" if artifact.suffix == ".AppImage" else "tyco"
    application = f"/home/{vm.user}/tyco-vm/{executable}"

    def owner():
        return vm.ssh("pgrep -x tyco || true").strip().splitlines()

    before = owner()
    if len(before) != 1:
        raise StepFailed(f"Expected one native owner, found {before}")
    guest(f"env-run {application} editor")
    wait_for("second launch retained the original application owner", lambda: owner() == before)
    return "The second embedded launch retained the original TyCo process"


def scenario_checker(vm, record, capture_failure):
    """Run a case and preserve its original failure alongside best-effort evidence."""

    def check(identifier, action):
        try:
            record(identifier, "PASS", action())
            return True
        except Exception as error:
            record(identifier, "FAIL", str(error) or type(error).__name__)
            (vm.run_dir / f"{identifier}-exception.txt").write_text(traceback.format_exc())
            try:
                vm.qmp.screenshot(vm.run_dir / f"{identifier}.png")
            except Exception:
                pass
            try:
                capture_failure(identifier)
            except Exception:
                pass
            return False

    return check
