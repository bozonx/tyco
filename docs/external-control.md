# External control: CLI and D-Bus

Tyco exposes a deliberately limited API for local desktop integration. It does
not expose arbitrary Tauri functions, secret management, plugin installation,
or configuration writes. The CLI and D-Bus share one Rust authorization and
execution dispatcher. External API version 5 adds quiet command runs and a
dedicated exit code for an occupied run slot. Version 4 removed `jobs list`.

## Prerequisites and transports

Tyco must already be running. Install `tyco-ctl` in `PATH` (on Windows,
`tyco-ctl.exe`). Build the client with:

```sh
cargo build --manifest-path src-tauri/Cargo.toml -p tyco-ctl --release
```

The binary is written to `src-tauri/target/release/tyco-ctl` (with `.exe` on
Windows), unless Cargo's target directory is overridden. Building does not
install it in `PATH`. To build and install the client in Cargo's binary directory:

```sh
cargo install --path src-tauri/tyco-ctl --locked
```

There is no TCP listener and no network fallback. Application shutdown is not
part of the external API: neither CLI nor raw local IPC accepts `quit`. Use the
application's own Quit action to exit.

| Platform | CLI transport | Access boundary                            |
| -------- | ------------- | ------------------------------------------ |
| Linux    | Unix socket   | Current UID; private directory and socket  |
| Windows  | Named pipe    | Current logon SID; remote clients rejected |
| macOS    | Unix socket   | Current UID; private directory and socket  |

On Unix the endpoint is `$XDG_RUNTIME_DIR/tyco-control/control.sock`. Without
`XDG_RUNTIME_DIR`, it is under the system temporary directory at
`tyco-<uid>/tyco-control/control.sock`. The base and control directories must be owned by
the current UID with mode `0700`; the socket has mode `0600`. A lifetime lock
prevents two servers from racing to remove a stale socket. Both ends check
peer credentials. An insecure directory is rejected rather than repaired.

On Windows the name is `\\.\pipe\tyco-control-<logon-sid>`. The server uses an
explicit protected DACL for that logon SID, rejects remote clients, and claims
the first pipe instance exclusively. A client in a different login session
cannot use this endpoint even if it belongs to the same account.

Linux also exposes the session-bus service `org.tyco.Service`, object
`/org/tyco/Object`, public interface `org.tyco.Interface`. The service must
already be running; this API does not install D-Bus activation files.

Local access does not identify a trusted application: an allowed command may
be invoked by other processes with access to the same user/session boundary.
There is no per-script identity or per-client grant system.

## Open the text action chooser

Use `selection-actions` (or `selection-actions:1`) to open the action menu for text. Additional action pages open with `selection-actions:<page>`, e.g. `selection-actions:2`, `selection-actions:3`. Action pages accept explicit text or the current selection; opening either without input does not capture the selection.

```sh
# Open the text action menu for the current selection.
tyco-ctl open selection-actions --selection

# Open the text action menu with supplied text.
tyco-ctl open selection-actions --text 'Please improve this text.'

# Open action page 2 for the current selection.
tyco-ctl open selection-actions:2 --selection
```

The action chooser opens on its first page by default. Specific pages (1 to 5) open with `selection-actions:<page>`. A custom hotkey slot can open any of these pages.

Custom action slots (1 to 5) run with `custom-action:<slot>` (e.g. `custom-action:1`). Settings → Hotkeys shows the CLI command for each custom action slot.

`chat-prompts` opens the prompt menu, `styling` opens text styling, `transformation` opens text transformation, and `favorites` opens saved favorites.

On Linux the same windows can be opened through the session bus:

```sh
# Open the text action menu for the current selection.
busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  OpenWithSelection s selection-actions

# Open the text action menu with supplied text.
busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  OpenWithText ss selection-actions 'Please improve this text.'

# Open action page 2 for the current selection.
busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  OpenWithSelection s selection-actions:2
```

Selection capture and library commands require **Features in development**.
Selection capture requires **Allow external programs to read and replace selected text**
in Settings → General → External control.
Executing an external library command requires that command's individual
grant; there is no global command-execution grant. Supplied text is visible in process
arguments. Use `tyco-ctl run --stdin` to keep input out of process arguments.
The editor history keeps the input, including stdin, according to its storage
settings. On-disk history may sync through the data folder.

## Permissions

Each library command is allowed on its own: the terminal icon in its row in
Settings → Commands, or **Available from outside** in its settings. The command
must also be enabled. External access is off by default for new commands.
Compatible commands can also run without opening a window using `--quiet`.

In Settings → General → External control, **Allow external programs to read and
replace selected text** permits explicit `--selection`, `--replace`, and
selection actions. This setting is independent of the command grants.

It is off by default. Internal hotkeys and UI actions do not acquire external
permissions merely because they share the underlying execution code.

While it is off, `tyco-ctl run <id> --selection` does not fail at once: Tyco
captures the selection and asks the user in the command overlay whether the
call may use it. **Allow once** runs this call only, **Always allow** turns the
permission on, and **Deny** or Esc fails the job with `AccessDenied`. The
prompt cannot tell which application is asking. A prompt left unanswered ends
with the start limit of the job, see below. `open --selection` still requires
the permission and does not ask.

Opening a mode that records, such as `voice` or `quick-input`, needs no
permission: the recording happens in a visible Tyco window and nothing of it is
returned to the caller. Hotkeys bound in the desktop's own configuration, as on
Hyprland and Sway, run `tyco-ctl open voice` and rely on that.

`tyco-ctl open` passes on the activation token it was started with
(`XDG_ACTIVATION_TOKEN` on Wayland, `DESKTOP_STARTUP_ID` on X11). Launchers and
shortcut daemons set it, and with it the compositor lets the opened window take
the focus instead of only marking it as demanding attention.

The corresponding user configuration is:

```json
{ "externalAccess": { "canAccessSelection": false } }
```

A command's external grant does not bypass its operation's availability or permission
checks. Permission and command configuration are checked again when the
command executor claims a job. A command changed after submission is rejected
with `ConfigurationChanged` instead of executing a stale configuration.

## CLI

```text
 tyco-ctl status
 tyco-ctl open <mode> [--text TEXT | --selection]
 tyco-ctl commands list [--json]
 tyco-ctl commands describe <id | --name NAME>
 tyco-ctl run <id | --name NAME> [--text TEXT | --stdin | --input-json JSON | --selection]
              [--replace] [--quiet] [--wait] [--json] [--timeout SECONDS]
 tyco-ctl replace correction
 tyco-ctl jobs <status|cancel|wait> <job-id> [--json] [--timeout SECONDS]
```

`--help` and `--version` work without a running Tyco instance.

`status` prints a JSON object with `apiVersion`, the app `version`, and the
`externalAccess` capabilities that are currently allowed.

Choose the command by the result you need:

| Need                                                  | Command                      |
| ----------------------------------------------------- | ---------------------------- |
| Check whether Tyco is reachable                       | `status`                     |
| Open a visible Tyco window                            | `open`                       |
| Find callable library command IDs                     | `commands list`              |
| Inspect a command's accepted input                    | `commands describe`          |
| Execute a library command and obtain its output       | `run ... --wait`             |
| Submit work and collect the result later              | `run`, then `jobs wait`      |
| Inspect or cancel a submitted invocation              | `jobs status`, `jobs cancel` |
| Correct the current selection from a desktop shortcut | `replace correction`         |

`open` and `replace correction` return no stdout on success. They
acknowledge a request, rather than return a job or wait for the operation to
finish. `status`, descriptions, and non-waiting job operations return JSON.
Errors go to stderr as `Code: message`. Every request accepts `--json`; with
it errors are JSON objects on stderr with `success: false`, `code`, and `error`. Successful
responses without a result still produce no stdout. JSON output never mixes
errors into stdout. For example:

```sh
tyco-ctl commands describe my-fix --json
tyco-ctl run my-fix --stdin --wait --json < draft.txt
```

Use `--help` / `-h` at any command level, without a running Tyco instance:

```sh
tyco-ctl run --help
tyco-ctl commands describe --help
tyco-ctl jobs wait --help
```

### Open the UI

```sh
tyco-ctl open editor
tyco-ctl open settings
tyco-ctl open chat --text 'Explain this paragraph'
tyco-ctl open editor --selection
```

Modes: `editor`, `quick-input`, `chat`, `voice-commands`, `voice`, `selection-actions`
(optionally with `:page`, e.g. `selection-actions:2`), `custom-action` (with `:slot`, e.g. `custom-action:1`), `styling`, `transformation`, `chat-prompts`, `favorites`, `correction`, `translation`, `history`, `settings`.
The old camelCase spellings and `config` remain valid aliases.

Opening UI does not implicitly capture a selection. `--selection` captures
before opening the window and requires the selection permission. It restores
the clipboard after capture. Later changes to clipboard content are preserved.

### Discover commands

```sh
tyco-ctl commands list --json
tyco-ctl commands describe my-fix
tyco-ctl commands describe --name 'My command'
```

`commands list` prints one `id<TAB>name` line per command; `--json` prints the
full list instead. Descriptions are always JSON. The list includes the commands
that are currently callable, with `id`, `name`, `input`,
`canReplaceSelection`, and `output` (`"return"`). A structured input is marked `structured`; a description also
includes `textAccepted` and the operation's `inputSchema` when the catalog provides
one. Command-specific schema overrides are validated by the executing operation
registry. Disabled, denied, missing, or unavailable commands return a coded
error when described.

`commands describe` inspects a command; it does not execute it. Use it before
writing a script to determine whether to send text, a JSON object, or no input.
For example, a text command description can look like:

```json
{
  "id": "my-fix",
  "name": "My fix",
  "input": "text",
  "textAccepted": true,
  "canReplaceSelection": true,
  "canRunQuietly": true,
  "output": "return",
  "inputSchema": null
}
```

- `input: "none"`: omit input flags.
- `input: "text"`: use `--text`, `--stdin`, or an explicit selection.
- `input: "structured"`: use `--input-json` with an object matching the operation's
  schema. Text is also accepted when `textAccepted` is true (LLM argument
  parsing is enabled). Selection input is not supported for structured commands.
- `canReplaceSelection` tells whether `--selection` (and `--replace`) may be
  used. It is true for a text command and also for a script or webhook that
  takes no text but uses `{{SELECTION}}`. It describes command compatibility,
  not the current selection permission or platform support.
- `canRunQuietly` checks whether the operations and configured tools in the
  command and its callable commands support running without a window. It does
  not validate input or predict approvals that depend on a runtime tool call.
- `output: "return"` means external runs return tool output instead of applying
  the library command's configured `afterRun` action.
- `inputSchema` is the effective schema after command-specific overrides,
  presets, and plugin defaults, or `null` when no schema has been published.
  It is the schema used by the operation registry to validate explicit JSON input.
  While updated command settings are waiting for catalog synchronization,
  discovery/execution can return `NotReady`; retry after synchronization.

An empty list does not prove the library is empty: commands without grants,
disabled commands, and unavailable operations are omitted. During startup the operation
catalog may still be loading; execution can return `NotReady` even when a
backend-known script or webhook appears in the list.

Use stable IDs in scripts. Without `--name` the target is only ever an ID.
`--name` explicitly selects a display name, ignoring case and redundant
whitespace; an ambiguous name is rejected with `AmbiguousName`. Display names
can change with configuration or localization.

### Execute and return the result

```sh
tyco-ctl run my-fix --stdin --wait < draft.txt > corrected.txt
tyco-ctl run my-backup --wait
tyco-ctl run my-reminder --input-json '{"at":"18:00","message":"Call"}' --wait
```

These commands require individual external grants. By default the Tyco
command overlay shows the run and its result or error. Esc cancels it. A command that takes text and gets none asks for the text in the
overlay; a command that takes only structured input fails with
`InputRequired` without `--input-json` and with `InvalidInput` when given text. A run never captures a selection
implicitly, and it does not perform the command's configured after-run action:
the output goes back to the caller.

The overlay has one slot shared by external calls, hotkeys, and the action
menu. A run requested while another one runs, including one that
is still replacing its selection, fails with `Busy`, and the running overlay
tells the user which command was not started. There is no queue. A finished
run whose result is still shown does not count: the new run replaces it.

Before a visible run starts or an `open` shows its window, Tyco ends what is visible
gracefully: a voice dictation or the dialog stops recording and saves its
result to the history, and a run of another command is cancelled. What the main
window keeps while it is hidden, such as the editor or a chat, stays.

`--stdin` preserves the input exactly, including trailing newlines. `--text`
also preserves the supplied argument. Both text and JSON are limited by the
1 MiB serialized protocol frame limit. JSON must be an object and is validated
against the effective tool input schema without LLM argument parsing. Explicit
JSON is useful for structured tools that cannot parse ordinary text.

Input sources are mutually exclusive. Supplying input to a command with no
input is an error. Explicitly empty text remains an input; the operation decides
whether it is valid. The CLI does not trim, normalize, or silently drop it.
Stdin keeps text out of process lists. The history storage policy still applies.

Tool content is always returned in the job's `output`. `--wait` writes that
content to stdout exactly, without adding a newline. `--wait --json` instead
prints the complete final job object. An operation can have its own intrinsic side
effects (for example a webhook, script, `core.copy`, or `core.insert`); choosing
returned output does not undo or disable those effects. For custom scripts and
webhooks, Tyco substitutes `{{TEXT}}` with the provided input text (`TYCO_TEXT`
environment variable in scripts) and `{{SELECTION}}` with the selection captured
by `--selection` (`TYCO_SELECTION` in scripts); without one it is empty.

### Quiet runs and scheduling

Enable **Available from outside** in the command’s settings. Any local
process in the same desktop session can then run the enabled command,
including AI requests that use provider tokens or web tools.

`tyco-ctl run <id> --quiet --wait` runs without opening a Tyco window or
changing focus. It has an independent slot, so it can run alongside dictation,
dialog recording, or a command in the overlay. Opening Tyco or using a hotkey
does not interrupt a quiet run. A second quiet run returns `Busy` with exit
status 8 and stays out of the UI. There is no queue.

Pass required input explicitly. `--selection` and `--replace` are incompatible
with `--quiet` (`InvalidInput`). Missing input gives `InputRequired`. An AI
command never asks for confirmation: every tool on its list runs with full
access, in a quiet run as in a visible one.

Commands that insert text, write to the clipboard, or open a chat return
`QuietRunUnsupported` (exit status 2). The same check covers nested commands.
Plugin operations must opt in, and plugins with editor or browser access are
excluded. Quiet AI commands can use compatible library commands, the built-in
web and system tools, and the date/time tool when that development tool is
available.
A **profile AI command** can also run quietly with its profile’s files,
projects and read-only memory. It uses the same permissions as a visible run
and refuses calls that need confirmation. The command’s profile must be
available on this device. See [profile AI command permissions](assistant-capabilities.md#where-tools-are-available).
Command settings explain when a configured operation or tool prevents quiet runs.
`tyco-ctl commands describe` reports eligibility in `canRunQuietly` and
the reason code in `quietRunCode`. Scripts and webhooks still perform their configured actions, so use scripts
that leave the desktop alone when scheduling unattended runs.

The CLI reports when an older
Tyco instance lacks API 5.

While running, the tray shows an activity indicator and the command name.
The tray menu and the main window chip offer **Stop**. Linux and Windows
send start and completion notices through the desktop notification system.
The desktop controls their visibility. Completion notices are suppressed
when TyCo’s main window or quick overlay has focus. You can also stop the
job with `tyco-ctl jobs cancel <job-id>`.

The editor history records input, result or failure, and command name.
Use **Commands** to see quiet, external and other command runs together
(each entry is labeled with its kind and command name; search narrows them
further), and **Problems** to see failures, cancellations, and timeouts.
Clicking the completion chip opens the saved entry for that run. Choose
**While TyCo is running** in history settings to keep new history in memory
for this session.

For a Linux desktop session managed by systemd, put the following files in
`~/.config/systemd/user/`. Replace the binary path and command ID as needed.

```ini
# tyco-daily.service
[Unit]
Description=Run the Tyco daily command

[Service]
Type=oneshot
ExecStart=%h/.local/bin/tyco-daily
```

```ini
# tyco-daily.timer
[Unit]
Description=Run the Tyco daily command each morning

[Timer]
OnCalendar=*-*-* 08:00:00

[Install]
WantedBy=timers.target
```

Enable it with `systemctl --user enable --now tyco-daily.timer`. The desktop
instance must already be running. If it is absent, the client reports
`Unavailable` with exit status 4 and leaves startup to the desktop session.

Save this script as `~/.local/bin/tyco-daily` and make it executable.
It retries an occupied slot (8) or an executor or tool catalog still loading
(9) twice. Other failures return immediately.

```sh
#!/bin/sh
attempt=1
while :; do
  "$HOME/.cargo/bin/tyco-ctl" run daily --quiet --wait && exit 0
  status=$?
  case "$status" in
    8|9) [ "$attempt" -lt 3 ] || exit "$status" ;;
    *) exit "$status" ;;
  esac
  attempt=$((attempt + 1))
  sleep 10
done
```

Cron can call the same script with an absolute binary path. Its environment
may lack `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`. Set them to the
logged-in user's runtime directory and session-bus address when the
desktop setup requires them, for example `/run/user/1000` and
`unix:path=/run/user/1000/bus` on a typical systemd session.

#### Windows Task Scheduler

Build or install the Windows client with the Cargo command above. It also
produces `tyco-ctlw.exe`, a Windows-subsystem executable that runs without
opening a console window. In Task Scheduler, create a task with these settings.

- **General**. Select the user who runs TyCo and **Run only when user is
  logged on**.
- **Triggers**. Add the desired schedule.
- **Actions**. Select **Start a program**. Set **Program/script** to the
  absolute path of `tyco-ctlw.exe`, for example
  `C:\Users\Alice\.cargo\bin\tyco-ctlw.exe`. Set **Add arguments** to
  `run daily --quiet --wait`.

TyCo must already be running in the same interactive logon session.
**Run whether user is logged on or not** uses a separate logon session and
cannot reach TyCo’s pipe. Check **Last Run Result** for the exit status
or use `tyco-ctl.exe` from an interactive terminal to see the error text.

### Selection

```sh
tyco-ctl run my-fix --selection --replace --wait
tyco-ctl run my-transform --selection --wait
```

`--selection` captures the focused application's selected
text; without `--replace`, the output is returned and the clipboard is left as
the user had it. `--replace` requires `--selection`, overrides configured after-run output handling, and inserts the
result back into the original target: the overlay hides first and the focus
returns to that window. Empty replacement output is a failure.

If the foreground window or selection changes, or the platform cannot verify
the selection position, TyCo copies the result to the clipboard. The job fails
with `SelectionFailed` and its output remains available for recovery. No window is forcibly focused when an unrelated
application has taken focus.

Without the global selection permission, the call asks the user first. The
selection is captured before that prompt opens, since the prompt takes the
focus away from it; it stays in memory only and is dropped if the user refuses.

`tyco-ctl replace correction` runs the same correction as the inline hotkey.
It replaces a verified selection in place and copies the result to the
clipboard when the selection cannot be verified. It is meant for a
desktop shortcut: the capture starts after a short delay, once the keys of that
shortcut are released, and the call returns without waiting for the result.
While the selection permission is off it fails with `AccessDenied`.

Selection jobs are exclusive. A second external invocation returns a busy/
selection error; it does not toggle cancellation of the first one. Internal
selection hotkeys also cannot cancel an active external selection job.
`replace correction` and the selection hotkeys are not library command runs:
they work in the background and report through the status bubble.

Capture presses the copy keys in the focused window and gives the clipboard
its content back right away, so it holds neither the selection while a job
runs nor loses what the user copies meanwhile. Before replacing, the
selection is copied again: when it changed, or the focus moved, the result
stays in the clipboard and the job fails with `SelectionFailed`.

No window ever gets Ctrl+C, which would interrupt the program in a
terminal, also one embedded in an editor: applications copy with
`Ctrl+Insert`. An editor that copies the current line when nothing is
selected counts as having no selection. Terminal windows on Linux get no
copy keys: their selection is read from the primary selection; on Windows the
console, Windows Terminal and mintty copy with `Ctrl+Insert`, Alacritty and
WezTerm with `Ctrl+Shift+C`, and PuTTY-like terminals, which have no copy
keys, are refused. A terminal selection is never replaced: the result goes to
the clipboard. A terminal is told by its window class and, on KDE Plasma, also
by the program that runs it. Where Tyco cannot track windows (GNOME under
Wayland), terminals are not recognized and get the paste keys of other
windows. On Linux the paste keys are the **Paste shortcut** setting: by
default `Ctrl+V`, and `Ctrl+Shift+V` in terminals; a combination chosen there
is pressed in every window, terminals included.

Windows clipboard snapshots preserve HGLOBAL-backed formats; handle-backed
and private formats are skipped, and snapshots over 16 MiB are rejected
before mutation. Text Tyco moves through the clipboard is kept out of the
clipboard history and its cloud sync. A target running as administrator is
refused, since Windows silently drops simulated input from a non-elevated
Tyco. Linux selection capture uses the platform clipboard tools, window
tracking and key injection.

macOS selection replacement is currently unsupported and returns a selection
error; ordinary command execution still uses the Unix transport.

### Jobs, completion, and cancellation

Without `--wait`, `run` returns a JSON job object immediately:

```json
{ "id": "job-1-5f0c…", "commandId": "my-backup", "state": "accepted" }
```

```sh
tyco-ctl jobs status job-1234-1
tyco-ctl jobs wait job-1234-1 --timeout 60 --json
tyco-ctl jobs cancel job-1234-1
```

A job is one invocation of a library command, not the command definition, an
OS process, or a scheduled task. Two runs of the same command have different
job IDs. Jobs are created by `run` (and the corresponding D-Bus library command
calls), not by `open` or `replace correction`.

| Operation             | stdout                                                | Exit status                                   |
| --------------------- | ----------------------------------------------------- | --------------------------------------------- |
| `jobs status ID`      | Current job JSON, including any retained output/error | 0 if found, even if the job failed            |
| `jobs cancel ID`      | Job JSON after the cancellation request               | 0 if found, including an already terminal job |
| `jobs wait ID`        | Successful output, with no added newline              | The job's completion code                     |
| `jobs wait ID --json` | Full terminal job JSON, also on failure/cancellation  | The job's completion code                     |

`jobs status` and `jobs cancel` always return JSON on stdout; `--json` also
selects JSON errors on stderr. `--timeout` is only valid for `jobs wait`.
`jobs wait` polls the server; it neither reruns nor claims the command.
Jobs are not listed. A job has no per-client owner, so its ID, returned only
to the caller of `run`, is what keeps other local clients from reading its
output or cancelling it: keep the ID if you need the job later.

Keep the ID returned by submission when a script needs its own result. For
example, with the optional external `jq` utility:

```sh
job_id=$(tyco-ctl run my-fix --stdin < draft.txt | jq -er '.id')
tyco-ctl jobs status "$job_id"
tyco-ctl jobs wait "$job_id" --timeout 60 > corrected.txt
# If waiting times out, explicitly cancel if the result is no longer needed:
# tyco-ctl jobs cancel "$job_id"
```

States: `accepted`, `running`, `succeeded`, `failed`, `cancelled`. `accepted`
means dispatch succeeded, not that the operation completed. A job has optional
`output`, `error`, and `code` fields. Completion is single-use; late results
cannot overwrite cancellation. Cancel is idempotent for a retained terminal job.

Cancellation aborts the operation signal and restores an outstanding selection
snapshot. Esc or the close button of the overlay cancels the job the same way;
a click elsewhere does not, even when the quick window hides on focus loss. An operation may already have performed irreversible side effects; cancel
is not rollback.

Jobs are in-memory and disappear when Tyco exits. One visible and one quiet
job can be active at once. At most 128 jobs are retained, evicting the oldest
terminal jobs first. If the command webview reloads, its active jobs fail
with `Unavailable`. Two limits end a job with
`TimedOut`:

- **Start**: a quiet job must be claimed within 10 seconds. An overlay job has
  300 seconds to allow time for the selection permission and text prompts.
- **Run**: a command is stopped once it runs longer than its limit,
  counted from its start. The limit is configured globally in the command
  settings ("Run time limit", `commandRunTimeoutSec`), 300 seconds (5 minutes)
  by default, 0 for unbounded, up to 3600.

A script is killed with its whole process tree when its job is cancelled or
times out. A script command set to **Start and don't wait** is the exception:
it is started on its own, the job succeeds at once without output, and Tyco
does not stop what it started. Returned output
is capped at 512 KiB and must also fit the escaped 1 MiB protocol envelope. Oversized output fails with `OutputTooLarge`.

Client `--timeout` bounds waiting (1–3600 seconds); it is accepted only
together with waiting. Without it `--wait` and `jobs wait` last until Tyco ends
the job, which the start and run limits above bound; with the run limit set to
0 that can take as long as the command runs. A client wait timeout does not
itself cancel the job; use `jobs cancel` explicitly. Local
IPC frames have a 10-second read/write deadline and a 1 MiB limit. Idle clients
do not block the listener; connections are bounded.

### Exit codes

| Code | Meaning                                                      |
| ---- | ------------------------------------------------------------ |
| 0    | Request accepted, or successful completion when waiting      |
| 2    | Invalid arguments/input, missing input, ambiguous name       |
| 3    | Permission denied or confirmation required                   |
| 4    | Service/command unavailable, disabled, not found             |
| 5    | Execution or other API failure (including `JobLimitReached`) |
| 6    | Timeout                                                      |
| 7    | Cancellation                                                 |
| 8    | Run slot occupied (`Busy`)                                   |
| 9    | Command executor or catalog still loading (`NotReady`)       |

Use `--wait` when the calling script needs the operation's success or failure.
Machine error codes are stable identifiers separate from human-readable text.

## D-Bus

D-Bus is a shortcut-friendly launcher on Linux: it opens Tyco windows and
starts library commands. Use the job ID returned by `Run` to query or
cancel that job. Use `tyco-ctl` for discovery and waiting. Both transports
share the authorization dispatcher.

| Method                    | Arguments           | What it does                                                     |
| ------------------------- | ------------------- | ---------------------------------------------------------------- |
| `Open`                    | `s` mode            | Opens the window of the mode                                     |
| `OpenWithText`            | `s` mode, `s` text  | Opens it with the text as input                                  |
| `OpenWithSelection`       | `s` mode            | Opens it with the selection of the focused window                |
| `OpenWithActivationToken` | `s` mode, `s` token | Opens it with an `xdg-activation-v1` token, so it gets the focus |
| `Run`                     | `s` JSON request    | Returns the accepted job as JSON and accepts `quiet`             |
| `JobStatus`               | `s` job ID          | Returns the job state and result as JSON                         |
| `JobCancel`               | `s` job ID          | Cancels the job and returns its state as JSON                    |
| `RunCommand`              | `s` command ID      | Runs the command in the command overlay                          |
| `ReplaceSelection`        | `s` command ID      | Replaces the selection with the command's output                 |
| `CorrectSelection`        |                     | Corrects the selection in place                                  |

Pass the same fields as a local IPC run payload to `Run`, for example:

```sh
busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  Run s '{"target":"daily","quiet":true}'
```

Modes are those of `tyco-ctl open`. `RunCommand` behaves like
`tyco-ctl run <id>`: a command that takes text asks for it in the overlay.
`ReplaceSelection` behaves like `tyco-ctl run <id> --selection --replace`, and
`CorrectSelection` like `tyco-ctl replace correction`. Command IDs are
stable library IDs; display names are not accepted.

```sh
busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  Open s editor

busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  RunCommand s my-backup

busctl --user call org.tyco.Service /org/tyco/Object org.tyco.Interface \
  ReplaceSelection s my-fix
```

Successful calls acknowledge activation; they do not return command results or
wait for completion. A failure is a D-Bus error named after the machine code,
for example `org.tyco.Error.AccessDenied`, `org.tyco.Error.NotFound`, or
`org.tyco.Error.Disabled`; the message is human-readable. Malformed
arguments fail with the standard `org.freedesktop.DBus.Error.InvalidArgs`.

KWin reports use the separate `org.tyco.KwinTracker` interface at the same
object. `KwinWindowActivated`, `KwinWindowClosed`, and `KwinWindowMissing` are
internal methods: they accept only the current owner of `org.kde.KWin`, not
ordinary API clients.
