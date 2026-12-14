# Testing Tyco

Run the automated checks from the repository root using Node.js 24, pnpm 11 and
the repository's pinned Rust toolchain.

| Command                                | Scope                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------- |
| `pnpm check`                           | Repository, configuration, translation and frontend checks             |
| `pnpm test`                            | Tooling, frontend and plugin tests                                     |
| `pnpm check:rust` and `pnpm test:rust` | Rust formatting, Clippy and Rust tests                                 |
| `pnpm test:browser`                    | UI workflows in a browser with simulated desktop IPC                   |
| `pnpm test:desktop`                    | Embedded Tauri application and system webview on Linux/X11 and Windows |
| `pnpm test:platform:linux x11`         | Linux platform adapters in containers (also accepts `kwin` and `sway`) |
| `pnpm test:vm:unit`                    | VM runner tests without a guest                                        |
| `pnpm test:vm`                         | Automation in a real desktop session on a Linux KVM host               |

See the [developer testing guide](../dev_docs/testing.md) for dependencies and
build commands for each test layer.

## Virtual machines

Use the [VM setup instructions](../scripts/vm/README.md) to prepare a guest and
build or stage an artifact. Use a fresh run against a prepared stand for each
test. Keep the base disks read-only. Setup can use the network. Test sessions
use restricted networking and synthetic data.

- Run `--suite smoke` after desktop integration changes, then use
  `--suite native --only ID` to investigate individual checks.
- Before release, run full native coverage for the applicable desktop sessions.
  Run the package suite separately against the release artifact wherever the
  runner supports its format. Use the same candidate files for
  [manual acceptance](manual-acceptance.md).
- Automated native sessions currently cover Fedora KDE and Ubuntu GNOME on
  Wayland. Automated package acceptance covers the Fedora AppImage. See the
  [current matrix](../dev_docs/vm-testing.md) for host setup and pending stands.

Keep the run path, commit, artifact SHA256, guest session and scenario verdicts
with the acceptance record. A targeted run only covers the selected cases.
Record blocked and unsupported cases with their reason. Keep generated
diagnostics in the run directory and link to them from the acceptance record.
