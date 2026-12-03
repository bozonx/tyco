# Desktop API

The Rust code is the source of truth for the native command surface. Run
`pnpm generate:desktop` after changing a command, an IPC type or an event:

- `src-tauri/src/bindings.rs` declares every IPC type with ts-rs into
  `packages/shared/src/generated/desktop-types.ts`, along with the error codes
  and the payload of every event of `src-tauri/src/events.rs`. `cargo test`
  fails while the file is stale.
- `scripts/generate-desktop-commands.mjs` reads the command signatures of
  `src-tauri/src/commands` into `packages/shared/src/generated/desktop-commands.ts`.
  A type without a binding fails the generation rather than becoming `any`.
  `pnpm check:architecture` rejects stale commands, missing registration and
  missing explicit permissions.

A type keeps its Rust name in TypeScript. `#[ts(rename)]` is for nested types
only, where the Rust module gives the context the TypeScript name must carry.

## Naming

Commands are `verb_noun`: `get_*` returns a DTO, `read_*`/`write_*` move file
contents or bytes, `save_*` stores a DTO, `delete_*` removes an entity, `list_*`
returns a collection, `open_*` shows something in the system.

## Errors

Every command fails with `DesktopErrorPayload { code, message }`. The code says
what the webview may decide on (`configConflict`, `fileTooLarge`, `stale`, ...),
the message is for people.

## Events

Each event of `src-tauri/src/events.rs` names its payload type; it is emitted
with `events::emit::<E>` or `events::emit_to::<E>`, so the payload cannot drift
from `DesktopEventPayloads`. `DESKTOP_EVENTS` of `@tyco/shared` must name every
event.

## Binary arguments

A command that takes bytes takes a `BinaryRequest<M>`: the bytes go as the raw
IPC body, the metadata `M` as percent-encoded JSON in the `x-tyco-meta` header.
In TypeScript the argument is `BinaryArgs<M>`; `invokeDesktop` splits it.

## Calling commands

- `apps/desktop-ui/src/lib/desktop/invoke.ts`: the native boundary; rejects with
  `DesktopIpcError`. Native adapters (network, microphone, images, file tools)
  call it directly.
- `apps/desktop-ui/src/lib/ipc/ipc-model.ts` (`useIpcStore`): `call` and
  `callOrNotify` resolve to an `IpcResult` instead. They add the `activationId`
  of the window to the commands that act for an activation and wait for held
  keys before an insertion.
- `apps/desktop-ui/src/lib/ipc/desktop-state.ts`: snapshot ordering and settings
  writes, separate from command invocation.

A successful value-returning call contains its result; a failed call contains
its error and cannot also contain a result.

DTO serialization is covered by shared Rust/TypeScript fixtures under
`packages/shared/fixtures/`. Configuration JSON remains extensible on the Rust side
for migrations and plugin configuration, while UI callers use `UserConfig`.

## State synchronization

`get_desktop_state` and `app://state-changed` use one snapshot:

```text
DesktopSnapshot
  revision
  activation: activationId, target window, selection, mode, external request
  window: visibility, profile
  settings: userConfig, sessionState
```

The prompts and limits of the AI actions are not state: the webview takes them
from `APP_CONFIG` in `@tyco/shared`.

A screenshot activation carries its requested AI profile in
`screenshotProfileId`. The profile is published with the captured images only
when that activation succeeds.

The action menu can capture an area into the current chat with
`capture_screenshot_to_chat`. A successful capture opens the same chat as
the text action and passes the screenshot in `app://open-main-chat`. The
main window appends it to the draft and focuses the composer.
For a current-chat event without a profile or chat ID, the main window uses
the open profile chat when one is on screen and falls back to Ask AI.

The revision advances under the state mutex for every update. Initial reads,
events and settings write responses pass through the same revision gate. A delayed
response cannot replace a newer event. UI navigation also rejects older snapshots.
Window focus triggers a fresh read to recover from missed notifications.

`DesktopViewState` is a flat UI projection of these domains, not a wire payload.
Settings writes remain blocked until an authoritative snapshot arrives. Local state
patches are detached and serialized; configuration writes use a baseline for
conflict detection and merging.

After a mutation commits, notification failure is logged and does not change the
operation into a failed write. Actual storage and validation failures still reject.

## Windows and insertion

`hide_window`, `open_in_browser_and_hide` and `paste_into_target_and_hide` act on
the invoking webview and require `activationId`. Window operations verify the
requesting window and activation on the main thread. Text injection checks the
activation again after waiting for focus release. A stale request fails without
hiding the newly active window or pasting into its activation.

The insertion writes to the clipboard before hiding the window. If key
injection fails after that, the `pasteClipboardFallback` error means the text
is still on the clipboard. The favorites menu reports this through a desktop
notification so the user can paste manually.

The tray and a start without a mode show the main window with no mode
(`show_application`). The main window then opens its start page
(`mainWindow.startPage`, `lib/app/start-page.ts`): the page it was left on,
remembered in memory while the window is shown and saved in `localStorage`
for the next launch in `last` mode, or the page the settings name. An
unavailable page gives the editor. Closing the main window opens the
start page too. A cancelled exit shows the window as it is
(`show_application_as_is`), on the settings that kept it from quitting.

Dictations inserted one after another into the same tracked window within two
minutes are separated by a space where words need one
(`lib/stt/voice-insert-spacing.ts`); only the end of the last one is kept.

## What the webview may run, read or write

A script in the webview, e.g. one injected through a model answer, must not
run a command, read a file or write one the user never set up. `execute_script_action`
takes the id of a saved `script` command: the shell command and its working
directory are read from the saved config, and a disabled command is refused.
A run has no time limit of its own: the caller shows it and cancels it with
`cancel_script_action`; a library command run in the overlay is cancelled at
`commandRunTimeoutSec`, the limit shared by all command runs. A script is
always waited for until it exits, unless its command is `isDetached`: then it
starts on its own, without pipes, outside `ScriptRuns`, and the run ends at
once; Tyco neither cancels nor stops it on exit. The command editor saves
the draft before a test run and runs only what was saved. Notes are written
only by `write_plugin_note`, under a root the user approved for that plugin.
`read_dropped_file` reads only the paths of the last drop onto the window.
`install_plugin_package` installs the package the user picked in the dialog of
`pick_plugin_package`, by its `inspectionId`, never a path the webview names.
Network tasks are steered only by the window that started them.

## Chats and compatibility

`list_chats` returns `ChatSummary[]`, without messages. `get_chat` returns a full
`Chat | null`; `save_chat` accepts a full chat. The title field is `title`.
Attachments use objects containing `text` and optional source and file metadata.

Images live in session memory until a saved chat shows them; how the webview
holds them is described in `src-tauri/src/commands/chat_images.rs`.

Plugins use `openInBrowserAndHide`; removed SDK browser names are rejected.

## Data folder

`get_storage_info` lists the system folders (`device`, `state`, `cache`, `logs`)
and, apart from them, `userData`: where the user data folder is and whether it
can be used (`connected`, `notInitialized`, `notConnected`, `newerFormat`). The
snapshot carries the same `userData` in `settings`; it is fixed for the life of
the process.

`inspect_user_data_target({ path })` tells what a folder holds (`empty`,
`userData`, `unfinished`, `occupied`, `forbidden`, `current`) and whether it lies
on another disk (`isOtherDisk`); no path asks about the default folder.
`relocate_user_data({ mode, path })` changes the folder as the user said
(`move`, `create`, `connect`, `useDefault`), writes it into `device.json` and
restarts the app; the webview saves its drafts first. `restart_app` restarts
without changing anything, e.g. to look again for a folder that was missing. The
CLI and D-Bus have none of these.

A save that merged a change another device synced into the same fields emits
`app://settings-conflict` with their paths; the change of this device won.
A command that needs the user data folder while it is not connected, or read
only, fails with `userDataUnavailable`. A script run that refers to a variable
without a value on this device fails with `variableNotSet`, a workspace operation
while the workspace set on this device is not there with `workspaceUnavailable`, and a
file tool on an external project without its folder here with
`projectUnavailable`. The `http_request` tool goes in two calls:
`prepare_ai_http_request` (checks and resolves, sends nothing, returns a
single-use handle; an approval made for another address class fails with
`stale` and the message `addressClassChanged: …`), then
`run_ai_http_request` with that handle; `cancel_ai_http_request` stops a run.
`UserDataState` carries `deviceId` and `platform` of this
device: the built-in variable `TYCO_DEVICE_ID` and the platform a command's
`platforms` are checked against. `pick_file` lets the user choose a file and
returns its path, e.g. for the value of a variable.

`app://storage-changed` carries an array of changed relative paths, with `/`
separators. Paths of the active workspace use the `ai-vault/` prefix, including
when that workspace is external. It refreshes profile lists and saved idle chats;
settings still arrive through the existing desktop snapshot publication.
Editor history and plugin updates retain their dedicated events. Local workspace
writes also publish storage changes so other windows refresh immediately.

## Verification

Run `pnpm validate:all` after changing the cross-language API. Contract tests cover
serialization, removed command names, required arguments and list/detail separation.
State tests cover delayed reads and writes, concurrent revisions, queued patches,
focus recovery and event handler failures.

Linux desktop notifications retain their D-Bus sender in an application-owned
`NotificationService`; a short-lived connection can make the desktop remove a
notification immediately. The command resolves the service and delegates the native
call. The service bounds native waits, rejects queued work on shutdown and shares
the runtime shutdown deadline. A failed notification is never automatically resent.

The read-only `get_text_insertion_status` command is shared by `main` and `quick`.
UI insertion capability accepts tracked targets and the backend's untracked
`focusReturn` path; `windowId` alone is not a cross-platform capability check.
