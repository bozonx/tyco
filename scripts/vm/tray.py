"""Locate the application's tray menu through the desktop's StatusNotifierWatcher."""

import json
import shlex

from vmlib import StepFailed, wait_for


def tyco_tray_menu(vm, guest):
    def registered_menu():
        pids = vm.ssh("pgrep -x tyco || true").split()
        if not pids:
            return None
        if len(pids) != 1:
            raise StepFailed(f"Expected a single Tyco process, got {pids}")
        pid = int(pids[0])
        entries = json.loads(
            guest(
                "env-run busctl --user --json=short get-property "
                "org.kde.StatusNotifierWatcher /StatusNotifierWatcher "
                "org.kde.StatusNotifierWatcher RegisteredStatusNotifierItems"
            )
        )["data"]
        owned_items = []
        for item in entries:
            service, separator, path = item.partition("/")
            if not separator:
                continue
            try:
                owner = json.loads(
                    guest(
                        "env-run busctl --user --json=short call "
                        "org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus "
                        f"GetConnectionUnixProcessID s {shlex.quote(service)}"
                    )
                )["data"][0]
            except StepFailed:
                # The watcher may still contain an item whose bus name just vanished.
                continue
            if owner == pid:
                owned_items.append((service, "/" + path))
        if len(owned_items) > 1:
            raise StepFailed(f"Tyco registered duplicate native tray items: {owned_items}")
        if not owned_items:
            return None
        service, path = owned_items[0]
        menu = json.loads(
            guest(
                "env-run busctl --user --json=short get-property "
                f"{shlex.quote(service)} {shlex.quote(path)} org.kde.StatusNotifierItem Menu"
            )
        )["data"]
        if menu == "/":
            raise StepFailed(f"Tyco's native tray item has no menu: {owned_items[0]}")
        return service, menu

    return wait_for("one native tray menu owned by Tyco", registered_menu, timeout=15)
