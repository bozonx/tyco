# Architecture and verification

TyCo is a desktop application with two trusted windows: `main` owns settings,
plugin installation and key management; `quick` owns background jobs and
activation. External plugin code runs in a worker on a separate custom origin.

## Terms: AI workspace and profile files

Two different things carry the word "workspace"; keep them apart in code,
messages and docs.

| Term              | What it is                                                                   | UI (en / ru)             | Code                                                                  | Model and disk, kept for compatibility                                            |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **AI workspace**  | A folder of profiles, projects, their chats and memory; formerly the "vault" | Workspace / Пространство | `ai_workspace`, `workspaceId`, `workspace_root`, `AiWorkspacesConfig` | `ai-vault/`, `tyco-vault.json`, `tyco-vault-settings.json`, `aiVaults`, `vaultId` |
| **Profile files** | The profile's own folder, inside its profile folder                          | Files / Файлы профиля    | `profile_files_dir`, `PROFILE_FILES_ROOT`, `profileFiles`             | `profiles/<id>/workspace/`; the model's path `workspace/`                         |

- "Workspace" alone always means the AI workspace. The profile's folder is
  "the profile files"; `workspace/` appears only as the literal model path or
  folder name, in backticks.
- The `vault` names are the stored format (`config-storage.md`,
  "Workspaces") and the `workspace/` path is in saved chats; they stay as
  they are. Do not use "vault" for the AI workspace anywhere else; the
  secret store's "vault" (`services/secrets`) is unrelated.
- The model is told that `workspace/` is what the user sees as the Files of
  the profile (`formatFileRoots`).

## Frontend dependencies

- Views and components render UI and delegate operations to stores/composables.
- Pinia stores wire dependencies and expose reactive model state.
- `src/lib/` contains feature models and infrastructure adapters. Models must
  not import components, views, stores or composables; ESLint enforces this.
- Native APIs live behind `lib/desktop/` and `lib/net/tauri-net.ts`.
- `@tyco/shared` contains wire contracts and config types; `@tyco/plugin-sdk`
  contains the independently usable plugin contract.

Utilities, stores and composables use kebab-case filenames. Vue components
and their adjacent component tests retain PascalCase component names.
Components are grouped by feature (`chat`, `editor`, `history`, `quick`,
`settings`); shared presentation primitives live in `components/common`.

Optional modes stay out of the startup path. The dialog (`docs/dialog.md`) is
one: `dialog.isEnabled` hides its tab and route, and a running dialog stops
and is saved when it is turned off. `DialogView` is a lazy route that brings
`stores/dialog.ts` and `lib/dialog/*` with it; the nav tab reads only
`stores/dialog-status.ts`. The `lib/dialog/*` models take capture, STT,
translation and history injected, and `stores/dialog.ts` is the one place that
wires them to other features. The history keeps a typed `dialog` block rather
than an opaque feature payload: it acts on it (a recorded session is kept, its
file is listed and checked) and journals are read by older builds on other
devices, so a generic block would change the format for no new capability.

Settings tabs edit a draft owned by `createSettingsSession`, not persisted
state. The four tabs that deliberately mutate that draft have explicit local
ESLint exceptions. Config normalization and autosave are separate tested models.
Saves send the local edits applied to the stored baseline, and the baseline;
what only the webview fills in (plugin defaults) is not written unchanged.
Rust merges independently changed fields under the config lock and rejects
concurrent conflicting edits (including arrays). A rejected save preserves the
draft. A conflict pauses the autosave until the user keeps their values or takes
the other window's ones for the conflicting fields; other local edits stay
either way, and only "Reload" discards them. New edits during a save are rebased
onto its result. The session follows the stored config (`savedUserConfig`), not
the config an external run brings. On exit the webview flushes the config and
every draft registered with `registerDraft` (AI profiles and projects).

## Operations, commands and tools

Three terms that look alike name different layers; keep them apart in code,
docs and UI:

- An **operation** (`lib/operations/`, `OperationDefinition` in the SDK,
  `core.*` or `<plugin>.<id>`) is what the app or a plugin can do. It has a
  config schema and an input schema, and nothing runs it by itself. The UI calls
  it the type of a command.
- A **command** (`lib/commands/`, `CommandConfig`) is the user's configured
  instance of an operation: `operationId` + `operationConfig`, name,
  description, hotkey, voice phrases, platforms and output. A command is the
  only way to reach an action outside the chat: hotkeys, toolbar, action menu,
  voice, `tyco-ctl`/D-Bus and AI commands all run commands. A plugin toolbar
  button may reference an operation directly.
- A **tool** (`lib/chat-tools/`, `ChatToolDefinition`) is what an LLM sees and
  calls in a tool loop. Tools come only from `ChatToolProvider`s: built-in ones
  (files, web, memory, reply blocks), the `commands` provider (commands the
  profile selected, each with a description for the AI), plugin `chatTools`
  and, later, MCP servers. An operation never becomes a tool without a command
  or a `chatTools` contribution.

## Tool sources and permissions

TyCo's profiles are assistants, not code agents, and the rule is
predictability: the agent can do exactly what the user set up and nothing more.
Out of the box a profile's tools see only the profile files (`workspace/`) and
the projects of its AI workspace; an outside folder is reached only as an
external project.
Plugins and commands may reach further, but only because the user installed or
wrote them. There is no computer use: no screen, clipboard, selection or window
tools. No tool changes settings, permissions, profiles, projects or commands
(`TOOL_COMMANDS` in `services/ai_tools/permissions.rs` and
`CHAT_TOOL_COMMANDS` in `desktop-chat-tools.ts` keep the list).

**Sources.** Every `ChatToolDefinition` names its `source` (`core`, `plugin`,
`mcp`, `commands` + id) and its `annotations`, the MCP tool annotations:
`readOnlyHint`, `destructiveHint`, `openWorldHint`. A hint left out takes the
cautious MCP default (it writes, deletes, reaches out); the usual sets are
`READ_ONLY_TOOL`, `WRITE_TOOL`, `DELETE_TOOL`, `WEB_READ_TOOL`,
`HTTP_REQUEST_TOOL` and `COMMAND_TOOL`. `lib/chat-tools/tool-catalog.ts` holds the keys (`<kind>:<id>` and
`<kind>:<id>:<tool>`, `:` escaped; Rust mirrors them), the defaults and
`toolStateIn(scope, tool)`, which decides a tool's state where it is offered:
`off` (the model does not see it), `ask` or `allow`. There is no `deny` for a
tool; it stays only in project permissions.

- Two axes, two mechanisms. What a tool does to the data (`readOnlyHint`,
  `destructiveHint`) sets its default policy: read-only → `allow`, the rest →
  `ask`. Whether it reaches outside the app (`openWorldHint`: the network, a
  script, another program) decides only the leak protection: once the chat
  holds personal data, an open-world call asks about its leak target, even
  when allowed. The web tools are read-only and open-world, so they run freely
  and their leak targets ask. The settings show one badge per axis
  (`toolHintBadges`).
- Commands ask (`COMMAND_TOOL`: Tyco cannot know what they do; the profile may
  allow them). A command called from the chat is always open-world, an AI
  command too, whatever its whitelist: it sends the chat's text to a model of
  its own. Its runs themselves never ask: an AI command is granted its whitelist
  and a profile command what its profile allows, see `toolStateIn`; the
  annotations play no part there beyond the profile's defaults.
- As in MCP, the annotations of an untrusted party decide nothing: a
  third-party plugin's tools take the cautious defaults wherever they are
  shown or decided on (`trustedAnnotations`, applied by
  `plugin-chat-tools.ts`), so they ask and count as open-world whatever they
  declare. The SDK still checks a built-in plugin's annotations against its
  capabilities. MCP hints will count only for a trusted server.
- The system source (`core:system`, `lib/chat-tools/system-tools.ts`) has one
  read-only tool, `get_system_info`: profiles get it by default, AI commands by
  their whitelist, "Ask AI" never. The date, time zone and system name it
  builds on go into every system prompt of Ask AI, profiles and AI commands
  (`lib/system-context/system-context.ts`), without the time of day, so the
  prompt stays cacheable for the day; Rust gives the system through
  `get_system_info` (`services/platform/system_info.rs`).
- Memory, the reply blocks and the attachments are always on and never ask;
  `memoryMode` (`auto`, `read-only`, `off`) decides only whether the memory is
  there and writable. The file tools take their policy from the project
  permissions; changes to existing profile files (`workspace/`) ask. New files can use the create-only option, which refuses to overwrite an existing file. `move_path`
  needs deleting where the file comes from and writing where it goes.
  Changing the memory asks once the chat took in untrusted content (a web
  page, what `read_file` or `search_files` gave of a file, a command's or a
  plugin's output; `givesUntrustedContent`,
  `asksAfterUntrustedContent`): the memory steers every chat to come.

**Profile AI commands.** `core.profileTask` uses the shared AI command
loop with the selected profile’s live instructions, files, project rights,
tools and HTTP secret grants. The model follows `llm.tasks.aiTask` unless
`modelId` is set on the command. Memory is capped at read-only, with no
automatic compaction. Runs have no conversation, use empty attachments
and pass no chat id.

`toolStateIn` resolves the `profileCommand` scope. A tool must be enabled in
the global catalog and either resolve to `allow` in the profile or be covered
by the command’s `extraTools`. File access is decided by the individual
operation (see [Conversation files](chat-files.md#tools)). Files, memory and
attachments cannot be granted through `extraTools`. `isGrantedByCommand`
distinguishes an explicit grant from an inherited tool when the leak policy
would ask for confirmation and nobody can answer. From chat, a profile
command is a `COMMAND_TOOL`, with the usual approval and leak policy.

Rust resolves `ToolCallContext::ProfileCommand { profileId, commandId }` back
to the saved command and profile for native tool permission checks. The
TypeScript and Rust checks share
`packages/shared/fixtures/profile-command-access.json`. Memory writes reject
this context; a run Rust started is bound to its job (see "Binding to the
run" below). A moved or deleted profile leaves the saved command reference
in place so it cannot silently switch profiles.

**The http_request tool** (`core:http`, `lib/chat-tools/http-tools.ts`,
`services/ai_tools/http.rs`, `http_policy.rs`, `net/address.rs`). An API call
as the model gives it, the response as it comes; never offered in "Ask AI".

- Destinations are classified in Rust (`AddressClass`: `public`, `loopback`,
  `private`, `blocked`; IPv4-mapped, NAT64, 6to4 and Teredo addresses as
  their IPv4). A resolution mixing classes is refused. The client has no
  ambient proxy, pins the checked addresses (`resolve_to_addrs`), follows
  same-origin redirects that keep the method and body (at most five) and
  returns the rest; it reads at most 5 MB.
- Network access (`access`: `internetHttps`, `internetHttp`, `localNetwork`,
  `loopback`, each `off`, `ask` or `allow`). Defaults: a profile `ask`
  everywhere; an AI command `allow` for internet HTTPS and `off` for the rest,
  and `ask` counts as `off` there (its editor offers "Off / Allow" only).
  Local network and loopback live in `tools.httpLocal.{profiles,commands}.<id>`
  of the device, the internet rows in `AiProfile.http` or
  `operationConfig.http` of the command (`validate_settings` splits them by
  access key only).
- Secret variables: a profile gives a secret variable out by id
  (`HttpSettings.secretVariableIds`); an AI command, where nobody is asked,
  gives it out for one origin (`HttpCommandSettings.secretVariables:
[{ variableId, origin }]`) and Rust sends it there only. The model writes
  `{{var:NAME}}` in a header value, e.g. `Authorization: Bearer
{{var:NAME}}`, and is told the names (with the origins in a command). A
  variable in the URL, the body or a header name is refused
  (`misplaced_variable`); one not granted or not secret is refused by
  `secret_for`. A secret is never sent over plain HTTP to the internet, and a
  profile's only over HTTPS. In a profile chat every call with a secret asks,
  "allow once" only, whatever its row, and the card says which value goes to
  which origin; Rust checks the grant, HTTPS and the header but not the
  origin, which the user decides on the card. A profile command gets none of
  its profile's secrets (`SecretGrants::None`). Once allowed chat calls are
  remembered in the profile, Rust will check the origin of a profile's secret
  again.
- Profile approvals: the profile shows the tool in a section of its own,
  `SettingsProfileHttpSection`, with an "Off / Ask / Allow" header like a
  tool source: a choice sets all four rows, rows that differ leave it unset
  (`sharedHttpAccess`), and "Off" switches the tool off and keeps the rows.
  The tool's own policy only switches it (`defaultPolicy: 'allow'`), and
  `accessFor` decides each call (`off` → `deny`, `ask` → `ask`, `allow` →
  `allow`, a secret variable → `ask` via `asksEveryCall`). The key is
  `http_request:read|write:<method>:<origin>:<variables|none>[:class]` (the
  sorted names of the secret variables, comma-separated); a host name is
  assumed `public`. Rust refuses a call whose resolution differs (`Stale`
  `addressClassChanged`); the chat drops the chat approval of the key and
  keys the host by the reported class from then on. Writes offer no
  chat-wide answer and no "allow all" (`approvalChoices`), and no call offers
  "always allow" until the list of what was allowed from the chat exists.
  Writes and calls with a secret variable `asksAfterUntrustedContent`, except
  when the only untrusted content came from that origin (`untrustedSource`).
- Commands: an AI command runs a call whose row is `allow`. A profile command
  has the tool while the profile has it on (not `off`) or its `extraTools`
  grant it, and runs a call only where the profile's row is `allow`; `ask`
  and `off` are refused without a question (`Inherited::WhenEnabled`, shared
  cases in `profile-command-access.json`).
- Leak target `origin:<origin>`, as for any open-world tool.
  Only a sensitive result (a secret variable, loopback or private) marks the chat
  as holding personal data (`notePersonalData` of the call); a stored result
  without `"isSensitive": false` counts as personal on restore
  (`isPersonalResult`).
- Enforcement: `prepare_ai_http_request` validates, resolves, classifies and
  checks the policy of the `ToolCallContext` without reading a secret or
  connecting, and keeps the immutable request behind a single-use handle
  bound to the context (15 minutes); the approval card shows it.
  `run_ai_http_request` takes the handle, checks the policy and the grants
  again, then reads the secrets (`var.<id>`, which may unlock the
  vault; preparing only reads the stored ids) and puts them into the header
  values. The card shows the `{{var:NAME}}` and the names. Every value is
  redacted from headers, body and errors before truncation, at the size
  boundary too; a value shorter than 4 characters is refused, since it could
  not be hidden. A run is stopped through its abort handle. A grant never binds the variable for the proxy
  (`NetworkPolicy::bind_variable_secrets`).

**Two levels.** Globally (`tools.sources` and `tools.tools` in the user
config, Settings → Tools) any source or single tool of the catalog, core ones
included, can be switched off for every profile and AI command
(`isToolAvailable`; Rust `is_tool_available`). "Ask AI" is not bound by it: its
web search has its own switch. Everything is on by
default; the always-on helpers are not switched there. A profile (`AiProfile.tools`: `sources`, `tools`, `pickedCommandIds`)
keeps only its differences from the defaults: `core`, `plugin` and `commands`
sources are on, MCP servers are picked. Every command is offered, new ones
too, unless the profile picks some (`pickedCommandIds`); a command asks before
it runs. The settings set a whole source at once (`withSourceState`, shown by
`sourceState`, `mixed` when its tools differ) or one tool. The file source has
no profile switch: the project permissions decide.

Project permissions (`AiProfile.projectPermissions`) hold `read`, `write` and
`delete` per project (deleting never freer than writing;
`normalizedProjectPermission`, `ProjectPermission::effective_delete`). A
project the profile stores nothing for has the default access, reading
without asking and changes with confirmation (`DEFAULT_PROJECT_ACCESS_LEVEL`,
`ProjectPermission::project_default`), so a new project is reached at once;
no access is stored as `deny` for all three (`NO_PROJECT_ACCESS`). Only the
projects of the AI workspace that holds the profile count.

**Where the call comes from** (`ToolScope` in the webview, `ToolCallContext`
over IPC):

- `askAi`: the web by `llm.tasks.chat.isWebSearchEnabled` (on when unset), the
  reply blocks and the attachments, all `allow`. No files, memory, commands,
  plugin tools or MCP: that is a boundary, not a setting.
- `profile`: the profile's settings as above; `ask` reaches the user in the
  chat window.
- `aiCommand`: its whitelist `AiCommandOperationConfig.tools: ToolRef[]`, all
  `allow`, in a visible run and a quiet one alike: an AI command runs on its
  own, and the whitelist is the user's grant. There is no per-tool `ask` and
  nothing to confirm; the runner's policy cannot ask (`canAsk: false`), so a
  call the whitelist does not grant is denied. No files or memory. An AI command never runs itself or a command that led to it, and
  nests at most `AI_COMMAND_MAX_DEPTH` deep. Called from a profile chat it runs
  in its own context; the chat asks about the call as about any command.

Rust checks every call of the tools it runs (`ensure_web_tool_allowed`,
`ensure_file_tool_allowed`, the project permissions, `memoryMode`), reading the
profile or the config anew each time. It does not know whether the user was
asked; it checks that the source and the tool are not switched off everywhere
nor `off` in the profile, and that the project permission is not `deny`. Plugin tools run in the webview, which checks them.
This is deliberate: the approval card is the webview's, so an approval token
from Rust would only take the webview's word again. What keeps `ask` honest is
that nothing untrusted runs in the webview: the CSP forbids inline and remote
scripts, and plugins run in their sandbox without IPC.

**Binding to the run** (`services/ai_tools/run_binding.rs`, wired by
`ensure_run_context` in `commands/ai_web.rs`). The context of a call is the
webview's word, except where Rust started the run: a hotkey, the action
menu, a visible external call and a quiet run are jobs of `ExternalJobs`,
claimed by the quick window or the background executor. While that window
runs a job (`running_command`), every file, web, HTTP and memory-write call
from it must carry an `aiCommand` or `profileCommand` context of the job's
command or of a command its chain may call (`reachable_commands`: the
whitelist of an AI command, the `extraTools` and the commands of the profile
of a profile command; the whole commands source reaches all); `askAi` and
`profile` are refused, so such a run never gets a chat's permissions, nor
one command another's. The background executor calls nothing without a
claimed job. A command run from a chat or by voice has no job: there, as in
the chat itself, the webview names the context, and the trust boundary is
the webview.

**Approvals** (`ChatToolApproval.vue`): allow once, allow in this chat (kept
with the chat as `Chat.toolPermissions`, given back when it is reopened),
always allow (writes `allow` into the profile for a tool that asks, raises the
project permission when applicable, and saves before the call runs), and deny.
The chat header can clear chat-level grants. Calls of one model step can be
allowed or denied together. A reviewed file write checks its preview again
before applying the change.

**Leak protection.** Once a chat holds personal data, network calls can
require approval even when the tool is enabled. A one-time approval covers the
current invocation. Chat-level approval can remember a destination. Search
results register structured result URLs while the chat is open. History
restores data and content sensitivity from earlier tool results, conservatively
treating results from unavailable tools as personal and untrusted.

Where nobody can answer (`aiCommand`, `profileCommand`), a call that would ask
about its leak target is refused, with a reason for the model
(`LEAK_DENIED_REASON`), unless the run was given the tool by name
(`isGrantedByCommand`): on an AI command's whitelist, which is the user's
grant, or among a profile command's `extraTools`. A tool a profile command only
inherits from its profile does not cover it, so files or memory read in such a
run cannot reach `web_fetch` on their own. The profile's memory is in a profile
command's instructions, so, as in a profile chat, the run holds personal data
from the start unless the memory is off. An AI command has no files or memory;
its whitelist covers its calls.

## Backend and trust boundaries

`commands/` adapts IPC to services and holds no workflow of its own.
`models/` holds the wire types and typed views of the config
(`models/user_config.rs`); it depends on no service. `services/` is grouped by
domain: `activation/` (coordinator, metrics, local socket), `settings/`
(schema, three-way merge, version, defaults, session state), `external/`
(the API shared by `tyco-ctl` and D-Bus, the command run slots, their jobs,
commands and access step),
`secrets/` (store, values of secret variables, history redaction) and `voice/`.
`services/platform/` owns OS/session APIs, the D-Bus server and the status
overlay among them. `services/storage/` separates config loading, file paths,
JSON files, editor history and chat history; existing callers use its public
facade.

`AppState` holds the desktop snapshot, the settings lock, the history
coordinator and the lifecycle phase (running, quitting, shutting down). Other
domains manage their own state (`NetState`, `SecretStore`, `ChatImages`,
`VoiceSessionState`, `OperationCatalogState`, ...): state that needs nothing is
managed on the builder, state built from the config or a window in `setup`,
after the config is read and before the windows exist.

Errors cross IPC as `AppError` with a stable `code`. Calls from outside use
the `ErrorCode` of `tyco-activation-protocol`, which also maps each code to
the exit status of `tyco-ctl`.

Settings orchestration lives in `services/settings.rs`, with supplied secret,
hotkey, config-storage, history and publication effects. History policies and
network origin authorization use typed views parsed at the config boundary.
An editor storage-mode transition prepares its destination before the config
write while retaining its source. Failed writes restore the previous config and
prepared editor file. A successful write updates the desktop snapshot once,
under the history repository locks, before irreversible retention cleanup.
Cleanup failures keep the committed policy and are retried by maintenance,
later saves and startup; a partially applied chat journal is replayed forward.

`services/background.rs` owns admission, cancellation and a lease-based
completion barrier for application services. Blocking work keeps its lease even
if its async caller is cancelled. Local control, D-Bus, window trackers, portal
streams, selection workers and warmup participate in shutdown. After both
webviews flush settings, the coordinator runs off the UI thread and shares a
three-second deadline across voice, network, scripts, platform cleanup and
background services, each a `StoppableService`: all are cancelled before the
first wait. Stalled native workers are reported rather than joined
indefinitely. Each application owns its script registry, including unnamed runs;
intentionally detached applications remain independent of Tyco's lifetime.

The network gateway owns request startup and uses one limit of 32 active HTTP
and WebSocket operations, including request preparation. Cancellation releases
capacity only when the operation lease is dropped. Shutdown closes admission,
rejects late socket registration and waits for outstanding leases.

Library command jobs reserve one of two independent slots in `ExternalJobs`.
Hotkeys, the action menu, and visible external runs share the overlay slot.
The backend reserves it before selection capture and keeps it through any
replacement. A conflicting visible run emits `CommandRunRejected`. The
`CommandRun` activation carries the request and the overlay claims the job,
collects missing input when needed, and handles normal result actions.

Quiet external runs use the command’s external grant and reserve the quiet
slot if its operation and tools support running without a window.
A dedicated hidden webview subscribes to job events and registers
readiness through `get_quiet_run_status`. It claims the job, applies its
execution config in its own store, and loads plugins for that snapshot. The
quick overlay and main window keep their own stores. The executor does not
subscribe to visible activation events. The native backend owns job expiry,
and the Windows executor uses a separate WebView2 data directory for its
background timer flags.

The tray and main window chip show progress and offer cancellation. Linux uses
one desktop notification per run, with completion replacing the start notice.
Windows sends shell notices through TyCo’s existing tray icon. A focused
main or quick window suppresses completion notices. The terminal event links
the chip to the saved quiet history entry.

The backend starts `commandRunTimeoutSec` (0: unbounded) on claim for both
slots. An unclaimed quiet job expires after ten seconds. Reloading a webview
fails only the job it owns. Cancellation aborts the operation signal, and the
backend rejects late completion. Other contexts,
such as voice commands and tools invoked from chat, use
`runWithinCommandLimit` in the webview.

An external visible run or `open` asks both webviews to end visible work.
`visible_work.rs` waits up to three seconds for `visible_work_ended` off
the main thread. Quiet jobs neither request nor subscribe to this barrier
and can overlap dictation and dialog recording. They require explicit input
when needed and refuse confirmation requests. The backend checks the command
chain against the operation catalog at submission and at claim. The invocation
runner checks the live operation before invoking it. Plugin operations opt in
through the SDK, and plugins with browser or editor capabilities are excluded.
A terminal event is published even when a later run has reserved the slot.
Linux completion notices take precedence over the running notice, and their
display duration starts when TyCo can show them outside its focused windows.

Finalizing either slot records a single editor history entry with input,
command name, and outcome according to the user's history policy. External
runs have their own history origin, shown under the Commands filter, and
failures, timeouts, and cancellations also appear under Problems. The visible executor shares manually entered
input with the job before invoking the command so cancellation can preserve it.

Activation policy lives in `services/activation/coordinator.rs`, with a supplied
window host and generation checks that discard late context captures. Generation
allocation and window mutation run together on the main-thread executor; no
coordinator lock is held while another thread waits for that executor.
`SelectionRuns` coordinates capture, cancellation, publication and completion
through a supplied backend; clipboard and focused-window effects live in
`platform/selection.rs`. Paste and hotkey policies accept substitutable input
and registration adapters, including rollback after a shortcut conflict.
Voice capture accepts an audio source, level output and polling runtime;
`platform/audio.rs` opens the microphone and the sound the computer plays
natively: PipeWire on Linux (`audio/pipewire.rs`: a source node, the default
sink's monitor, or every output stream of one application, mixed by
`voice/mixer.rs`) and WASAPI on Windows (`audio/wasapi.rs`: a capture
endpoint, default-output or process loopback). The microphone list is what
the system sound settings show: PipeWire source nodes (`Audio/Source`,
`Audio/Source/Virtual`, `Audio/Duplex`) by `node.name` and description, or
active WASAPI capture endpoints by endpoint id and friendly name; the saved
`stt.microphoneId` is that id, `stt.microphoneLabel` its name for when it is
disconnected. The system default is followed as it changes. A chosen
microphone is that one alone: missing, the capture does not start, and
removed, it ends with an error instead of moving to the default, which may be
the Bluetooth headset the user chose against. CPAL records only the default
microphone where the native path is missing (Linux without PipeWire, then no
list is offered and a stale choice records the default; a failed WASAPI
default microphone; macOS).
`microphoneAndSystemMix` opens the microphone and the system sound together;
`voice/microphone_mix.rs` brings each to a common loudness (a slow gated gain,
`LoudnessProfile`: the microphone holds below -40 dBFS and gains at most
+12 dB; playback, which is digital and may be turned down in the calling app,
holds below -65 dBFS and gains up to +30 dB) and sums them through the same
mixer. The microphone keeps time and owns
the callback watchdog, so the mixed stream fills no gaps; a playback error
ends it like a microphone error.
The dialog (`CaptureSource::Dialog`) records the same two sources but keeps
them apart: `MixLayout::Separate` aligns them in two lanes of the mixer and
sends stereo PCM16, the microphone in the first channel; `VoiceCaptureInfo`
names the channel count and level events carry a level per channel. Before
normalization `voice/echo_gate.rs` mutes microphone blocks that are clearly
quieter than playback and follow its envelope: the speakers' echo without
headphones (real AEC is a later step). After the gate each channel is
levelled on its own with the same profiles. Without the microphone the dialog is
the system sound in one channel. A dialog capture is never superseded:
another capture fails with `AppError::CaptureBusy` (`captureBusy`), which
voice input, voice commands and listening show as "the sound is busy with the
dialog"; a dialog itself supersedes dictation. It has no duration limit.
A dialog started with `isRecorded` is also written to a new file under its own
folder in dialog history (`storage/recordings.rs`, see `config-storage.md`):
named `YYYY-MM-DD HH-MM-SS <6 hex>.opus` by local time, written in
`recordings/<dialog id>/` of the state folder and moved into
`dialogs/recordings/<dialog id>/` of the data folder once closed;
`VoiceCaptureInfo::recording_file` returns the file name.
A recording needs dialog history on disk (`dialog.history.storage == "disk"`,
`AppError::InvalidInput` otherwise; the toolbar disables it) and a writable data
folder. The file is
created before the capture reports started, so a folder that cannot be
written fails the start. `voice/recording.rs` encodes
Ogg/Opus while capturing (libopus via the `opus` crate, built from source
and linked statically; `ogg` for the pages): 16 kHz input, 20 ms frames,
VoIP mode, stereo at 32 kbit/s (microphone, computer) or mono at 24 kbit/s,
RFC 7845 granules at 48 kHz, a page at least every second.
The final page accounts for encoder delay and trims padding. Ogg pages stand
alone, so a crash leaves a file playable to its last complete page. By default (`dialog.isRecordingProcessed`) the file holds the very samples
sent to the webview, after the echo gate, the levelling and the limiter: listening to it is
listening to what the speech provider got, short of Opus losses and of the
audio a channel drops when its provider stalls past 30 s (logged by the
webview). Unprocessed, it takes the two channels as the mix aligned them,
before the gate, the levelling and the limiters: the mix keeps a copy of them in
`StreamContext::unprocessed_pcm_samples`, which `flush_pending` drains with
every flush; a capture without the microphone has none and records what it
sends. `dialog.isRecordingMixedDown`, off by default, writes the two channels
as one, their saturating sum (`RecordingSink::push`). Both are read from the
config when the recording starts (`models::user_config::dialog_recording`). For a
lossless copy set `TYCO_DUMP_STT_AUDIO=<folder>` before starting the app:
every capture, dictation included, also writes a WAV of the bytes it sends
(`voice/debug_dump.rs`). The encoder runs
on a thread of its own behind a bounded queue (`RecordingSink`). Chunks that
do not fit a full queue are owed and sent as silence when it frees or when
the recording closes. A gap over one minute or a failed write stops the
recording only and sends `recordingFailed` on the audio channel, and the
webview names the file in `incompleteRecordingFiles` of its history entry. A file whose
headers fail, or that received no audio, is removed. The capture's end, a stop or quit
closes the file and moves it into the data folder. The webview's history
names a recording by its file name (a `Dialog` entry with a `recordingFile`
is stored even without text, so the file stays reachable);
`check_dialog_recordings`, `show_dialog_recording` and
`discard_dialog_recording` accept only names of that pattern.
The history plays a recording inline with `<audio>`: on Windows from the
`tyco-media://` scheme (`services/media_protocol.rs`, allowed by `media-src`,
`http://tyco-media.localhost/recording/<file name>`), and on Linux from a
`data:` URL built over `read_dialog_recording` (`lib/history/recording-media-url.ts`),
because WebKitGTK's GStreamer pipeline rejects custom URI schemes in
`isProtocolAllowed`. Not `blob:`: WebKitGTK 2.54 serves an Ogg blob to
`oggdemux` in pull mode with wrong data after its seek to the end for the
duration, so a long recording jumps ahead by minutes at 1×; `data:` plays and
seeks like a file.
The webview names the file, never a path; the backend accepts only names of the
pattern, serves no recording still being written, and `tyco-media://` answers byte ranges in
chunks of at most 2 MiB, so the element can seek a long call. A request
without a byte range receives the whole file in memory. Ogg/Opus
plays in WebView2 and in WebKitGTK with the base GStreamer plugins; the
AppImage bundles them (`bundle.linux.appimage.bundleMediaFramework`). The
history offers no playback while any capture runs: every capture publishes
`app://voice-audio-level` to all windows, which
`lib/voice/sound-capture-activity.ts` reads as a capture running. A dialog
stopped while its capture starts never names its recording in an entry: the
webview discards the file (`onCaptureAbandoned`).
The dialog's subtitles are a window of their own, `subtitles`
(`runtime/subtitles_window.rs`, behind a `SubtitlesHost`), created the first
time they are shown; the main window is minimized meanwhile. With
layer-shell it is a bottom-anchored overlay that never takes the keyboard and
lets clicks through but on its buttons (`set_subtitles_input_region`); else
a regular always-on-top window whose geometry is kept in
`dialog.compactGeometry` (device). The dialog runs in the main window, which
publishes a ready-to-render `SubtitlesView` (`publish_subtitles`; with
`recordingStartedAt` while a recording runs),
`app://subtitles-changed`); the strip loads only `subtitles.html` without the
stores and hands its buttons back (`app://subtitles-action-requested`).
A playback source delivers nothing while nothing plays, so the capture loop
fills the gap with silence (`voice/source.rs`), switches the source in place
(`switch_capture_source`) and waits for the same application when it quits.
Recording other applications requires an explicit source selection. The new
stream's overlapping setup audio is discarded at handover, so that it cannot
repeat the old stream's tail. An application is identified by its binary (Flatpak app
id on Linux, the full executable path of its process tree's root on Windows), never by
a process id. Lifecycle tests use fake streams and outputs to check setup
failure, timeout, final audio ordering, stale stops, source switches and gap
filling; `integration_records_the_system_sound_and_one_application` runs
against a real PipeWire server.
Listening capabilities are probed off the UI thread, initially and every five
seconds, under the background-service shutdown barrier. Linux probes a completed
PipeWire round trip with a one-second deadline rather than caching login-time
availability. Capture stream errors are reported, including asynchronous
PipeWire stream failures. Windows probes process-loopback activation and stream
initialization instead of guessing from an OS build number; system capture uses default-device WASAPI loopback, following endpoint
changes, matching Linux default-sink capture. It includes Tyco playback. Application capture mixes all matching independent process trees.
Session meters enumerate all active render endpoints on each poll, including
applications routed away from the default device. Opening and dropping source
watches runs on the blocking pool, not the async executor.

Live STT connection policy is separate from capture lifetime. Gemini rotates
connections gracefully after eight minutes of wall time or audio, and earlier
on `goAway`. The capture and its bounded in-memory queue remain alive while the
old connection drains and the next one opens. No audio or settled transcript is
replayed; timestamps gain the preceding audio duration, and an outstanding
recognized draft is retained at a rotation boundary. Rotation applies to voice
input too. Cancellation or a genuine provider failure ends the workflow rather
than retrying indefinitely. Tests use short limits and controlled queues to
exercise multiple connections, final draining, cancellation and exact audio
ownership without waiting eight minutes.

The policy was checked against the [Gemini session-management guide](https://ai.google.dev/gemini-api/docs/live-api/session-management)
(approximately ten minutes per connection and fifteen minutes of audio without
compression), [Deepgram streaming timeout guidance](https://developers.deepgram.com/docs/stt-troubleshooting-websocket-data-and-net-errors)
and the [sherpa streaming-server protocol](https://k2-fsa.github.io/sherpa/onnx/websocket/online-websocket.html).
Deepgram continues receiving PCM silence through playback gaps; no shorter fixed
session limit is assumed. Sherpa session limits depend on the configured server.
A custom server or proxy that closes early produces an explicit error and keeps
recognized text. No claim is made that arbitrary server policies can be bypassed.

Listening asks for continuous endpointing: Gemini receives quiet chunks and soft
speech too, without the dictation-only 1.5-second silence cutoff. Provider turns
are bounded to thirty seconds while capture continues. A voice reply passes the
heard message to correction and, when an AI request is chosen in the result menu
or through a buffered shortcut, uses it as context and the dictated text as the
request. This context belongs to one activation only.

Retention and polling tests supply timestamps or virtual time instead of sleeping.
The remaining device and compositor behavior belongs to desktop smoke tests.

The screenshot area selector temporarily reuses the quick window. On Wayland,
its layer-shell surface anchors to all output edges with exclusive zone `-1`,
so desktop panels do not offset or shrink the frozen image. Ordinary panel and
sheet profiles restore zone `0` when selection ends. Native verification should
check selection and cancellation with a visible desktop panel: the frozen image
must align with the screen, and the restored quick window must respect panels.

`build.rs` declares every app command in `AppManifest`. Capability files grant
explicit command permissions to `main`, `quick`, or both, without remote or
wildcard window access. `ai-chat.json` holds what a chat of a profile needs in
both windows, since the quick request runs profile chats too: the profiles, their
`SOUL.md`, the memory commands and the chat tools. The core event listener permissions are shared; native
focus/visibility/resize permissions belong to `quick`. Plugins receive neither
these capabilities nor direct network access. Plugin host operations enforce
the SDK capability list separately. Sandbox messages use serializable snapshots
so Vue proxies never cross a MessagePort. Resource URLs preserve path separators
and the Wry protocol prefix used by Windows; all three URL forms have unit tests.

Every installed plugin must supply every locale listed in
`packages/plugin-sdk/src/locales.json` with identical dictionary structure and
interpolation arguments. Both Rust and the
SDK validate this before activation. Dictionaries are never merged with another
locale. Incompatible installed packages remain visible so they can be removed.

## Checks and desktop smoke tests

`pnpm check:architecture` checks command registration against AppManifest,
frontend command names and explicit capabilities. Shared wire fixtures are
validated in TypeScript and checked against Rust serialization.

`pnpm validate:all` checks source quality, unit tests, frontend build and Rust.
CI additionally runs:

- `pnpm test:plugin-runtime` in Chromium for isolated worker behavior.
- Actual Linux AppImage/deb packaging and artifact upload.
- Required compilation and unit tests on Windows, and on macOS only to keep
  its unsupported backend compiling.
- `pnpm test:desktop` against a built debug app in WebKitGTK using Tauri WebDriver,
  Xvfb and a dedicated temporary `TYCO_DEV_HOME`.

The desktop smoke requires `tauri-driver` and `WebKitWebDriver` in PATH, plus a
running display and D-Bus session. Build with
`pnpm tauri:build --debug --no-bundle`, then run:

```sh
xvfb-run -a dbus-run-session -- sh -c 'openbox >/tmp/tyco-openbox.log 2>&1 & pnpm test:desktop'
```

It checks real IPC permissions, stale config saves, plugin custom-protocol/CSP
isolation and lazy route loading. It does not substitute for platform tests of
microphone capture, global hotkeys, clipboard restoration or injection into
foreign applications. These remain the platform-specific scenarios described
in `vm-testing.md`. Failed smoke tests produce a screenshot for CI artifacts.

Routes are loaded dynamically. Heavy optional renderers also use dynamic
imports. Track startup and memory measurements in the actual system webview;
chunk size alone is not an estimate of total memory or startup latency.

Windows application identity uses full executable paths; inaccessible processes
are omitted instead of grouped under ambiguous basenames. Helpers in the same
installation directory belong to their parent application (except System32).
Helpers installed in separate directories remain separate sources. System sound
means the default output device on both platforms, including Tyco playback;
applications routed to other outputs require application capture.
