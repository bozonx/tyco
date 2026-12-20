"""Drive real guest audio through Listen and a local transcription fixture."""

import json
from importlib import import_module
import shlex

from vmlib import wait_for


def listen_offline(vm, driver, guest, report):
    prefix = f"/home/{vm.user}/tyco-vm"
    fixture = prefix + "/sherpa-fixture.py"
    state_path = prefix + "/listen-fixture.json"
    transcript = "Native audio fixture received"

    def audio_clients():
        return json.loads(guest("env-run pactl --format=json list source-outputs"))

    def active_capture():
        return [item["index"] for item in audio_clients() if item["index"] not in before]

    def start_unit(name, command):
        guest(
            "env-run " + shlex.join([
                "systemd-run", "--user", "--quiet", "--collect",
                f"--unit=tyco-vm-{name}", *command,
            ])
        )

    config = driver.invoke("get_desktop_state")["settings"]["userConfig"]
    settings = json.loads(json.dumps(config))
    settings["stt"]["provider"] = "sherpaOnnx"
    settings["stt"]["providers"]["sherpaOnnx"]["baseUrl"] = "ws://127.0.0.1:16006"
    settings["stt"]["listenAppId"] = ""
    settings["stt"]["isListenMicrophoneMixed"] = False
    prior_sink = guest("env-run pactl get-default-sink").strip()
    sink = guest("env-run pactl load-module module-null-sink sink_name=tyco_vm_listen").strip()
    try:
        before = {item["index"] for item in audio_clients()}
        guest("env-run pactl set-default-sink tyco_vm_listen")
        tone = vm.run_dir / "listen-tone.wav"
        import_module("sherpa-fixture").write_tone(tone)
        vm.copy_to(tone, "tyco-vm/")
        start_unit("sherpa", ["python3", fixture, state_path])
        wait_for("loopback speech fixture", lambda: "16006" in vm.ssh("ss -ltn"))
        driver.invoke("save_user_config", {"baseConfig": config, "userConfig": settings})
        driver.invoke("activate_mode", {"mode": "listen"})
        driver.window("quick", ".listen-bar")
        active = wait_for("real system audio capture client", active_capture, timeout=20)
        start_unit("listen-tone", ["paplay", "--device=tyco_vm_listen", prefix + "/listen-tone.wav"])
        wait_for(
            "transcript rendered from nonzero native audio",
            lambda: transcript in driver.execute("return document.body.innerText"),
            timeout=20,
        )
        driver.execute("""
            const stop = [...document.querySelectorAll(".listen-bar-actions button")]
              .find(button => button.textContent.includes("Finish"));
            if (!stop) throw new Error("Listen Finish button is missing");
            stop.click();
        """)
        evidence = wait_for(
            "local provider acknowledged the end of audio",
            lambda: vm.ssh(f"cat {state_path} 2>/dev/null || true").strip(),
        )
        wait_for("Listen released the native capture clients", lambda: not active_capture())
        report["listenOffline"] = {"provider": json.loads(evidence), "captureClients": active}
    finally:
        guest("env-run systemctl --user stop tyco-vm-listen-tone.service tyco-vm-sherpa.service || true")
        guest("env-run pactl unload-module " + shlex.quote(sink))
        if guest("env-run pactl get-default-sink").strip() != prior_sink:
            guest("env-run pactl set-default-sink " + shlex.quote(prior_sink))
        driver.window("main", ".cm-editor")
        current = driver.invoke("get_desktop_state")["settings"]["userConfig"]
        driver.invoke("save_user_config", {"baseConfig": current, "userConfig": config})
    return "Listen showed a local transcript from nonzero PipeWire audio and released capture after Finish"
