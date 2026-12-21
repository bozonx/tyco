# Manual acceptance

Use a disposable VM for desktop workflows and the candidate package.
Use a physical machine for hardware checks. Review the
[automated coverage](../scripts/vm/coverage.md) first and spend operator time
on desktop behavior, readability and recovery that the automatic checks miss.

## Open a test desktop

Use a graphical Linux KVM host and a prepared Fedora KDE or Ubuntu GNOME
stand from the [VM setup instructions](../scripts/vm/README.md). Use the
same profile and stand directory as in automation.

```sh
pnpm test:vm:manual --profile fedora44-kde \
  --artifact /path/to/candidate.AppImage --ctl /path/to/tyco-ctl
pnpm test:vm:manual --profile ubuntu2604-gnome \
  --artifact /path/to/candidate.AppImage --ctl /path/to/tyco-ctl
```

You can also store these paths (and optionally `TYCO_VM_PROFILE`) in environment
variables or the repository root `.env` file (`TYCO_VM_ARTIFACT`, `TYCO_VM_CTL`,
and optionally `TYCO_VM_PREVIOUS_ARTIFACT`) and run
`pnpm test:vm:manual --profile <name>` without path flags. CLI flags override
environment variables.

For an AppImage artifact, the runner preinstalls it into
`~/.local/lib/tyco/Tyco.AppImage`, creates `~/.local/bin/tyco`, and adds a
`TyCo` desktop entry so you can launch it directly from the desktop application
menu. The staged copy also remains at `~/tyco-vm/Tyco.AppImage` (or
`~/tyco-vm/tyco` for an embedded executable). Pass `--no-install` to skip
preinstallation when testing manual installation steps from scratch. The runner
opens the guest window; finish the session by pressing Enter in the **host
terminal**. Closing the QEMU window also ends the session and releases the
stand lock. Use `--keep` if the disposable disk is needed for diagnosis.

For KDE multi-monitor acceptance, add `--manual-two-displays` to configure two
virtual VGA outputs at 100% and 150%. Adjust them in KDE System Settings under
Display & Monitor. QEMU exposes each display through its View menu. Pass a
separate `--local-config` with its own stand directory and SSH port to run this
alongside automation.

Edit the generated `manual-acceptance.md` at the host path printed by the
runner. The guest copy in `~/tyco-vm` is available for reference.
For upgrade acceptance, pass `--previous-artifact /path/to/older.AppImage`
to stage the prior release as `~/tyco-vm/Previous.AppImage`.

Use test files and credentials. A new run starts with fresh guest state.
Keep local screenshots free of secrets. The runner's result describes the VM
session, and the operator records the checklist verdicts separately.

## Fedora AppImage installation

For a portable launch, open the staged `~/tyco-vm/Tyco.AppImage` in Dolphin.
The runner makes the staged file executable. To check the installed desktop
entry and launcher, run the following in the fresh guest:

```sh
install -Dm755 ~/tyco-vm/Tyco.AppImage ~/.local/lib/tyco/Tyco.AppImage
mkdir -p ~/.local/bin ~/.local/share/applications
ln -s ../lib/tyco/Tyco.AppImage ~/.local/bin/tyco
cat > ~/.local/share/applications/com.tyco.app.desktop <<EOF
[Desktop Entry]
Type=Application
Name=TyCo
Exec=$HOME/.local/lib/tyco/Tyco.AppImage editor
Terminal=false
Categories=Utility;
EOF
```

Open TyCo from Plasma's application launcher. On first launch, choose Start fresh
in the data folder setup and wait for TyCo to restart. If KDE asks for Remote
Control permission on the first insertion attempt, approve it and try inserting
again. Quit from the tray before
removing the installation. Remove the desktop entry, launcher link and
AppImage, then reopen a fresh installation and verify your data is still present.

```sh
rm ~/.local/share/applications/com.tyco.app.desktop ~/.local/bin/tyco ~/.local/lib/tyco/Tyco.AppImage
```

## Desktop checklist

### Required operator checks

Focus on visual quality, live typing feel and recovery UX that automated tests
cannot judge:

- [ ] From a text editor, browser and terminal, trigger Quick, type a natural
      passage with a layout switch, submit and continue typing. Check the visible
      caret, focus, modifier release and that terminal input is never executed
      by paste. Try an Escape cancellation and a closed source window.
- [ ] Deny a requested desktop permission (RemoteDesktop, GlobalShortcuts,
      Screenshot or KWallet), then grant it through the normal recovery path.
      Inspect messages and the controls offered by the desktop. On GNOME,
      confirm that the UI describes the available insertion and selection
      capabilities.
- [ ] At the available scales and on more than one output, inspect Quick and
      subtitles over normal and fullscreen apps. Check keyboard navigation,
      truncation, contrast, focus and recovery after moving between outputs.

### Recommended / diagnostic checks (already covered by automation)

These workflows are verified by the automated `native` and `package` VM suites.
Run them manually when diagnosing a regression or double-checking a specific
release change:

- [ ] Use the tray, real file picker and file-manager drag-and-drop. Quit the
      application and open it again through the desktop.
- [ ] With synthetic audio and a supported local test provider, exercise
      dictation, Dialog and Listening. Switch or close a source and check that
      status and subtitles remain understandable and that Stop releases capture.
      Record provider-dependent cases as blocked if no fixture is available.
- [ ] Start from a clean guest with `--no-install` and follow the install
      instructions offline using the actual candidate. Open the app from the
      documented entry point. If there is an older release, install it first in
      a separate run, create sample data and verify it after upgrading. Check
      documented removal behavior.

## Offline audio fixture

In a prepared Fedora guest, run the local streaming fixture in Konsole:

```sh
python3 ~/tyco-vm/sherpa-fixture.py ~/tyco-vm/listen-fixture.json
```

In TyCo's speech recognition settings, select Sherpa ONNX and set its URL to
`ws://127.0.0.1:16006`. Open Listening. In a second Konsole window, play a
synthetic tone:

```sh
python3 ~/tyco-vm/sherpa-fixture.py --tone ~/tyco-vm/listen-tone.wav
paplay ~/tyco-vm/listen-tone.wav
```

The fixture returns “Native audio fixture received” after it gets nonzero
samples. Click Finish and verify the transcript remains visible. Run
`pactl list short source-outputs` before starting and after finishing to check
capture release. Use Ctrl+C in the fixture terminal to stop the server.

## Hardware checks

- [ ] Repeat focus and visual checks with the physical GPU, mixed-DPI displays
      and an output disconnect.
- [ ] Try a real microphone, headset and Bluetooth device. Switch or unplug a
      device during capture and verify recovery.
- [ ] Sleep and wake the machine. Check recovery of hotkeys, audio and the app.

Record tester, date, commit, artifact SHA256, OS/session, run directory and
PASS, FAIL, SKIP or BLOCKED for each applicable item. Include reproduction
steps and evidence for problems. Record hardware and VM evidence separately.
