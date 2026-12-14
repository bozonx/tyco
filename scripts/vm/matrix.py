#!/usr/bin/env python3
"""Inventory the Linux release stands or run one suite on each in sequence."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid

from vmlib import LOCAL_CONFIG, ROOT, StepFailed, Vm, run_isolated

SCRIPTS = Path(__file__).resolve().parent
RELEASE_STANDS = ("fedora44-kde", "ubuntu2604-gnome", "mint223-cinnamon")


def report_result(child):
    prefix = "Artifacts: "
    directory = next(
        (
            line.removeprefix(prefix)
            for line in child.stdout.splitlines()
            if line.startswith(prefix)
        ),
        None,
    )
    if not directory:
        return {"status": "BLOCKED", "detail": "Runner produced no report"}
    path = Path(directory) / "report.json"
    if not path.is_file():
        return {"status": "BLOCKED", "detail": f"Missing runner report: {path}"}
    report = json.loads(path.read_text())
    statuses = {check["status"] for check in report["checks"]}
    if report["result"] == "PASS" and child.returncode == 0:
        status = "PASS"
    elif "FAIL" in statuses or "BLOCKED" not in statuses:
        status = "FAIL"
    else:
        status = "BLOCKED"
    return {"status": status, "report": str(path)}


def run_stand(name, args, output):
    profile = SCRIPTS / "profiles" / (name + ".json")
    if not profile.is_file():
        raise StepFailed(f"Missing required profile: {profile.name}")
    vm = Vm(profile, local_config=args.local_config, inventory=True)
    try:
        vm.preflight()
    finally:
        vm.stop(keep=True)
    if args.action == "inventory":
        return {"status": "READY", "directory": str(vm.directory)}
    if args.suite == "package" and vm.config["desktop"] != "KDE":
        raise StepFailed("Package acceptance is not implemented for this desktop")
    if not args.artifact or not args.artifact.is_file():
        raise StepFailed("Missing application artifact (--artifact)")
    if not args.ctl or not args.ctl.is_file():
        raise StepFailed("Missing CLI artifact (--ctl)")
    if args.suite == "package" and args.artifact.suffix != ".AppImage":
        raise StepFailed("Fedora package acceptance requires an AppImage")
    command = [
        sys.executable,
        str(SCRIPTS / "run.py"),
        "--profile",
        str(profile),
        "--local-config",
        str(args.local_config.absolute()),
        "--suite",
        args.suite,
        "--artifact",
        str(args.artifact.resolve()),
        "--ctl",
        str(args.ctl.resolve()),
    ]
    if args.only:
        command.extend(["--only", args.only])
    if args.previous_artifact:
        if not args.previous_artifact.is_file():
            raise StepFailed("Missing previous release artifact (--previous-artifact)")
        command.extend(["--previous-artifact", str(args.previous_artifact.resolve())])
    log = output / (name + ".log")
    return {"log": str(log), **report_result(run_isolated(command, log))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("inventory", "run"))
    parser.add_argument("--local-config", type=Path, default=LOCAL_CONFIG)
    parser.add_argument("--suite", choices=("smoke", "native", "package"), default="smoke")
    parser.add_argument("--only", help="Comma-separated native scenario IDs")
    parser.add_argument("--artifact", type=Path)
    parser.add_argument("--ctl", type=Path)
    parser.add_argument("--previous-artifact", type=Path)
    args = parser.parse_args()
    if args.only and (args.action != "run" or args.suite != "native"):
        parser.error("--only requires a native matrix run")
    if args.previous_artifact and args.suite != "package":
        parser.error("--previous-artifact requires --suite package")
    output = None
    if args.action == "run":
        output = ROOT / "dev_files/vm/matrix" / (
            time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
        )
        output.mkdir(parents=True)
        print(f"Matrix report: {output / 'report.json'}", flush=True)
    entries = {}
    for name in RELEASE_STANDS:
        try:
            entries[name] = run_stand(name, args, output)
        except (
            StepFailed, OSError, KeyError, ValueError, subprocess.TimeoutExpired
        ) as error:
            entries[name] = {"status": "BLOCKED", "detail": str(error)}
        print(name + ": " + json.dumps(entries[name]), flush=True)
        if output:
            (output / "report.json").write_text(
                json.dumps(
                    {"suite": args.suite, "requestedChecks": args.only, "stands": entries},
                    indent=2,
                ) + "\n"
            )
    expected = "PASS" if output else "READY"
    return int(any(entry["status"] != expected for entry in entries.values()))


if __name__ == "__main__":
    sys.exit(main())
