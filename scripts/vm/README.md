# Tyco virtual desktop stands

Run from the Tyco repository root on a Linux KVM host. Python 3.11+, QEMU,
qemu-img, SSH/SCP and access to `/dev/kvm` are required. Copy
[`local.example.json`](local.example.json) to `dev_files/vm/local.json` and set
each stand's `base`, `ssh_key` and `directory`. Relative paths in that file
resolve from its directory. Use `--local-config` to select another file.
The versioned profiles define the guest settings and the default SSH ports.
Override `ssh_port` in a separate local config and use a separate stand directory
to run a manual desktop alongside automation. Both directories may use
the same read-only prepared disk and its manifest.

All generated images, binaries, known hosts and detailed results live in the
ignored `dev_files/vm/` directory. `--vm` overrides the stand directory for an
individual run. Use a Tyco-owned directory. The prepared qcow2 references the
original image, so every file in that chain must remain available and read-only.
A previously prepared bundled profile can still boot if its original preparation
report is available and its guest settings and source image identity still match.

```sh
python3 scripts/vm/matrix.py inventory
python3 scripts/vm/matrix.py run --suite smoke --artifact /path/to/tyco --ctl /path/to/tyco-ctl
```

The inventory checks the prepared manifest, qcow2 chain, SSH key and port,
host tools, KVM and free space without starting QEMU. The Linux matrix runs
Fedora, Ubuntu GNOME and Mint sequentially and saves a summary and child logs
under `dev_files/vm/matrix/`. An unavailable required stand, suite or artifact
is `BLOCKED`. This currently includes the Mint runner and GNOME package acceptance.
A blocked or failed stand makes the command exit nonzero. Use `--suite native
--only ID` for a targeted matrix run. A requested scenario without an implemented
check is blocked. Windows acceptance is tracked in the release plan.

## Prepare once

The local desktop-test Docker image supplies tauri-driver 2.0.5, WebKitWebDriver
and its private ICU libraries. AppImage bundling also needs `patchelf`. If the
image is missing or predates the dependency, build it directly using the versions
pinned by the current repository:

```sh
playwright_version=$(node -p "require('./apps/desktop-ui/package.json').devDependencies['@playwright/test']")
rust_version=$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)
docker build --file scripts/containers/desktop-smoke.Dockerfile \
  --build-arg PLAYWRIGHT_VERSION="$playwright_version" --build-arg RUST_TOOLCHAIN="$rust_version" \
  --tag "tyco-desktop-smoke:$playwright_version-$rust_version" scripts/containers
```

The image build and guest preparation need network access; later test runs do
not. Tool extraction never gives its container network access. The AppImage bundles its Ubuntu WebKitGTK runtime; Fedora system package
versions do not identify the runtime loaded by the AppImage. Process maps are
collected to distinguish them. The external automation driver also comes from
the image, with isolated ICU dependencies.

```sh
python3 scripts/vm/prepare-tools.py
pnpm test:vm --suite prepare
```

Preparation boots an independent overlay, installs guest dependencies and stops
LHC processes/autostarts in that overlay. It enables a root-owned ydotoold with
a private user-owned socket, prepares the WebDriver, and checks an unlocked real
KDE Wayland session. It does not upgrade the distribution explicitly; dependency
resolution may update installed packages, whose versions are captured in the
preparation report. No package installs happen during subsequent test runs.

A successfully powered-off preparation becomes `prepared.qcow2` (read-only).
A failed preparation keeps its disk and report. Resume it explicitly:

```sh
pnpm test:vm --suite prepare --resume-prepare dev_files/vm/fedora44-kde-current/runs/FAILED_RUN
```

A new preparation over an existing prepared base is refused. Use a new `--vm`
directory when rebuilding the stand or changing its profile/preparation script.
Only a stopped failed preparation from that same stand can be resumed.

## Build and run

For a Fedora AppImage, build against the existing Ubuntu 24.04 container image.
An AppImage built on a newer host can bundle libraries requiring a glibc version
that the guest does not have. The build cache is separate and persistent.

```sh
python3 scripts/vm/build-appimage.py
pnpm test:vm --suite smoke --artifact "src-tauri/target/container/debug/bundle/appimage/TyCo - typing companion_0.1.0_amd64.AppImage" --ctl src-tauri/target/container/debug/tyco-ctl
```

Build a production package separately; its acceptance uses the native desktop,
CLI and tray, without WebDriver. The build writes a matching `.build.json`
provenance sidecar required by the package suite:

```sh
python3 scripts/vm/build-appimage.py --release
pnpm test:vm --suite package --artifact "src-tauri/target/container/release/bundle/appimage/TyCo - typing companion_0.1.0_amd64.AppImage" --ctl src-tauri/target/container/release/tyco-ctl
```

Use `--clean-package` with `--suite package` to start from the original
read-only image. The guest remains offline and the runner does not install
observation dependencies. A clean run requires an image with the native
desktop, SSH, nftables and the tools used to observe package behavior.
The runner checks for a fresh Tyco profile and records the original image hash.
The default package mode uses the prepared VM base.

Production installation, offline launch, native clipboard copy, reinstall,
restart and removal have passed. Upgrade remains BLOCKED until a previous real
release is available. Supply it with `--previous-artifact /path/to/older.AppImage`;
the runner rejects identical hashes, equal versions and downgrades. This upgrade
branch has not been exercised with a real older release. Reinstalling the current
artifact does not test upgrade migrations.

For diagnostics using a host executable (provided its library requirements are
compatible with the guest):

```sh
pnpm tauri:build --debug --no-bundle
cargo build --manifest-path src-tauri/Cargo.toml --locked -p tyco-ctl
pnpm test:vm --suite smoke --artifact src-tauri/target/debug/tyco --ctl src-tauri/target/debug/tyco-ctl
```

The broader native suite executes independent desktop, clipboard, permission,
keychain, audio and session checks. Target a subcase while diagnosing it:

```sh
pnpm test:vm --suite native --only VM-11.tray-show-quit,VM-13.command-grants --artifact "src-tauri/target/container/debug/bundle/appimage/TyCo - typing companion_0.1.0_amd64.AppImage" --ctl src-tauri/target/container/debug/tyco-ctl
```

Run the complete Fedora native suite with:

```sh
pnpm test:vm --suite native --artifact "src-tauri/target/container/debug/bundle/appimage/TyCo - typing companion_0.1.0_amd64.AppImage" --ctl src-tauri/target/container/debug/tyco-ctl
```

Portal cancellation, the Plasma shell restart and each session transition run
in separate disposable VMs, then the remaining cases run in a fresh VM. Each run
freezes its Python/JS runner files and records their hashes. Later source edits
cannot alter that running snapshot.

Input dependency tests deny actual KDE Remote Control requests when the
RemoteDesktop fallback is offered. `VM-09.portal-fallback` separately removes
ydotool, approves that native permission and checks exact insertion/focus. Main-only
IPC status/settings commands stay in the main webview; test capabilities are not
broadened.

`--only` limits the acceptance scope recorded in the report. Its success does
not certify the whole native suite. VM-16 fixtures change only the disposable
guest account password and auto-login configuration, then reboot that guest
before the checks. Unlock uses actual native greeter controls and PAM. Privileged
session unlock is cleanup after a failure and never counts as a successful test.

Use `--hold-on-failure` only for interactive infrastructure diagnostics; press
Enter to shut down the failed guest. Normal runs always clean up automatically.
Use `--show` to display QEMU and `--keep` to retain a successful test overlay.
Failures always retain the overlay. Every run prints its artifacts directory
and writes `report.json`, native screenshots, QMP events and guest diagnostics.
Large artifacts do not belong in Git. Resource locks prevent concurrent use of
the same stand/port; port availability and the frozen base identity are checked
before boot. Cleanup shuts down the guest and releases locks on failure too.

The test boot has QEMU restricted networking plus a guest output firewall.
Only loopback fixtures and SSH replies are permitted. The runner verifies a
public TCP destination is unreachable. It preserves the actual desktop runtime
and session D-Bus; no Xvfb, private runtime directory, or `dbus-run-session` is
used. The test fixture sets English Tyco UI and Ctrl+Alt+I for quick input before
Tyco first registers with the real desktop portal. Test history is explicitly
enabled with the development setting. Virtual VGA uses explicit software
rendering for WebKit and Qt; all graphics environment overrides are reported.

```sh
pnpm test:vm:unit
```

See [coverage.md](coverage.md) for exact assertions and acceptance gaps. Any
failed or blocked check makes the suite exit nonzero. Historical native findings
include repeated suspend, secret bytes after cold reboot, and microphone removal;
the follow-up report distinguishes fixes from native dependency defects. Unsupported
suites are not silently replaced by smoke or a manual checklist.

Historical baseline: [9d5b3b64 results](../../dev_docs/testing-results/2026-10-25-fedora44-kde-current-head.md).

## Native executable follow-up

AppImage packaging can be excluded while testing the real Fedora desktop.
Build an embedded debug executable with `pnpm tauri:build --debug --no-bundle`
inside the existing Ubuntu build container (the same source mount, user,
`CARGO_HOME` and persistent target directory used by `build-appimage.py`).
Pass the resulting `src-tauri/target/container/debug/tyco` to `--artifact` and
its `tyco-ctl` sibling to `--ctl`. No AppImage is built or installed. This uses
Fedora's system WebKitGTK; record that runtime distinction when comparing reports.
Copy/strip binaries to a separate artifact path before a long run so a later
build cannot replace the tested executable.

`VM-11.multi-monitor` runs in its own disposable Q35 VM with a second VGA device.
It tests two actual connected outputs, mixed DPI, primary changes, left/right
layouts and disabling an output while Quick is visible. Requested KScreen
positions, scales and priorities must match independently observed state before
input is sent. The draft and activation survive output removal. The normal VM
retains one output for the single-output DPI case.

`VM-16.suspend-resume` uses the i440fx (`pc`) machine because QEMU 11.1.1/Q35
fails repeated S3 even without Tyco. Both the chosen machine and extra display
are recorded alongside the profile and in the QEMU command. Sleep is observed
in QMP before waking; no reboot or immediate wake substitutes for suspended state.

Lifecycle secret fixtures cross a real collection lock/unlock boundary before
transitions. This verifies existing durable credentials, not a new key followed
immediately by reboot: KWallet's deferred-write loss window remains a separately
reproduced native dependency defect. Empty values returned by the vault are not
usable Tyco credentials. See the [follow-up report](../../dev_docs/testing-results/2026-10-25-fedora44-kde-followup.md).

Interrupting a parent run forwards SIGINT to its owned isolated child and waits
for guest teardown. Escalation is restricted to that child process group; other
VMs are never targeted. Frozen runner copies and original failed reports remain
available for diagnostics.

After creating a WebDriver session, the controller observes a usable main
window before configuring timeouts. Process-persistence checks also observe
the previous native process exit before starting the next session. Transport
failures retain the HTTP method/path. Only pure window/origin observations and
idempotent WebDriver context/timeout configuration are polled on the same session;
each disconnect is recorded. Application startup, IPC, clicks and physical input
are not replayed.

## Ubuntu GNOME stand

`profiles/ubuntu2604-gnome.json` uses port 2254. Configure its read-only
source and stand directory in the same local config. The old LHC Ubuntu VM
directory is no longer required.

```sh
pnpm test:vm --profile scripts/vm/profiles/ubuntu2604-gnome.json --suite prepare
```

Pass the same `--profile` for later runs. Without it the runner selects Fedora.
Preparation installs Ubuntu packages and disables only LHC Shell extensions in
the disposable guest; it keeps the real GNOME session and native portals.
Use a fresh stand directory after changing the preparation recipe.

GNOME scenarios are separate from KWin controls. The native runner covers the
supported focus-return path through the actual UI, physical shortcuts, native
permission decisions, clipboard/selection degradation, CLI/D-Bus, keyring/audio,
tray, GTK dialogs, native file drops, Mutter display configuration and session
transitions. See [coverage.md](coverage.md) and the dated follow-up report for
actual execution status; implementation alone is not acceptance.

GNOME cannot track/classify or reactivate arbitrary foreign windows. Terminal
insertion is tested with an explicitly configured paste shortcut. Clipboard
snapshots/restoration are intentionally unavailable; the inserted text remains
in the clipboard. No full addressed-target guarantee is inferred from ydotool.
`VM-10.backend-insertion` is a targeted diagnostic and is excluded from default
coverage; `VM-10.insertion` must use an enabled UI action.

Portal cancellation, display topology and each lifecycle transition use disposable
isolated VMs. Lifecycle fixtures configure actual GDM timed login before a
bootstrap reboot; logout requires a new graphical session before controls are
restored. Lock/unlock uses the real password prompt and PAM. Privileged session
unlock is never a successful test. GNOME package acceptance remains a separate,
unimplemented suite.

```sh
python3 scripts/vm/run.py --profile scripts/vm/profiles/ubuntu2604-gnome.json --vm dev_files/vm/ubuntu2604-gnome-current --suite native --only VM-02.register,VM-12,VM-13,VM-15 --artifact /path/to/tyco --ctl /path/to/tyco-ctl
```

## Operator sessions

Use `--suite manual` from an interactive terminal on a graphical host. Pass
the same profile, local config and candidate artifact as for automated
testing. The runner opens QEMU, verifies the guest session and artifact
transfer, generates a worksheet in the run directory, then waits for Enter.
For Fedora, `pnpm test:vm:manual --artifact /path/to/candidate --ctl /path/to/tyco-ctl`
also configures two virtual displays at 100% and 150% through KScreen. The initial
output state is saved as `manual-displays.json`. Open the staged artifact from
`~/tyco-vm` inside the guest. Record operator verdicts in `manual-acceptance.md`
using the
[manual acceptance guide](../../docs/manual-acceptance.md).

## Run levels and acceptance policy

- `--suite smoke`: three insertion cycles and the essential startup/input path.
- `--suite native`: the applicable native matrix, five insertion/hotkey cycles.
- `--suite native --stress`: the same matrix with at least twenty cycles.
- `--suite native --only ID`: targeted diagnosis; never full-platform acceptance.
- `--suite package`: production installation lifecycle, separately from functionality.

`--cycles N` overrides insertion/activation repetitions (positive, at least twenty
with `--stress`). Session lifecycle cases still perform three real transitions.
Isolated child runners receive the parent's repetition settings.

Build an embedded executable with `python3 scripts/vm/build-appimage.py --no-bundle`.
The build records a provenance sidecar for that executable. Copy/strip a dedicated
artifact before launching a long run; do not overwrite a running suite's binary.

Input observation reads the guest USB keyboard without grabbing it and confirms
new kernel press/release edges after each bounded QMP chord. SSH/observer latency
cannot extend the held chord or introduce autorepeat. This is fixture evidence; native
focus, exact received text, activation count and released modifiers are still
required application assertions. No failed application action is replayed.

Confirmed OS/dependency/hypervisor defects are recorded external limitations,
not product acceptance blockers. Their original FAIL evidence remains unchanged.
The suite must not silently convert a failure into PASS. Functional acceptance,
package acceptance and hardware validation have separate status.

GNOME hotkey stress observes WebKit modifier release before testing plain Escape.
A single physical Shift probe changes no text and covers shortcut releases consumed
by the portal before Quick focus; key-up observation excludes the modifier being
released. Raw events and exception diagnostics remain available on failure. This
is not a certification of zero-gap modifier chords.
