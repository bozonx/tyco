# Configuration and persistent files

`config.json` is a JSON object with camelCase keys, written in the order of its
fields. The supported schema version is `1` and comes from
`packages/shared/src/config-version.json`. Portable defaults come from
`user-config-defaults.json`; the Rust backend overrides only the platform
hotkeys. `user-config-schema.json` describes known fields, with `defaultPath`
pointing into those defaults. The two schema adapters support only the keywords
used by this checked-in schema (`propertyNames` included), not arbitrary JSON
Schema.

One set of rules normalizes the config: the schema, then the domain rules of
`normalizeUserConfig` (`@tyco/shared`) and `schema::normalize_user_config`
(Rust) — distinct entities, references that exist. The webview
uses them as they are (`normalizeUserConfig`, `normalizeCommands`,
`normalizeLlmConfig`, `normalizeConfigField`, `normalizeConfigValue`) and keeps
no rules of its own; the shared fixtures in `packages/shared/fixtures` check that
both runtimes give identical data. Only what the webview alone knows is added
there: the cached appearance and the plugin defaults.

The backend repairs malformed known settings on startup. Normalization fills
missing fields and stamps the current version. Only the current field names and
structure are supported: there are no migrations or aliases for earlier
development formats. Unknown fields are preserved as opaque data; their names
do not trigger conversion into current settings.

### Versions and compatibility

Format 1 ships with the first release. `configVersion` counts breaking changes
only, so that most releases leave it alone:

- **Compatible, the version stays**: a new field or section with a default, a
  new item type of a list or a grid, a wider range of a number. Both runtimes
  keep the fields they do not know as they are, through the repair, the merge
  and the save, so a config written by a newer build of the same version keeps
  its new settings when an older build opens and saves it. A new enum value is
  compatible too when an older build may fall back to the default of the field;
  the startup repair then keeps the file it read, see below.
- **Breaking, the version is raised**: a field renamed, moved or removed, a type
  or meaning changed, a constraint narrowed. Such a change comes with a migration
  from the previous version, run before the normalization.

A build never writes over a config of a newer version: it shows the settings
but saves nothing (`configIsNewer`).

The backend rejects invalid IPC saves before storing credentials or writing the config:
counts must be safe nonnegative integers, entity ids and translation languages
must be unique, and command, task, provider, model and action slot references must
exist. Opaque plugin settings and plugin operation config remain plugin-owned. A newer
schema version is rejected without modifying the file.

The config holds settings only, no state: nothing records what the app added
by itself, because it adds nothing. Operations (core and plugin) are registered at
runtime and are not stored; `commands` holds only the commands the user made
from them. The built-in translation voice command is managed via
`translation.isVoiceCommandEnabled` and synthesized for voice commands when enabled,
leaving `commands` purely user-defined.

## Structure

The normalized `UserConfig` type has every section present. Serialized input
is untrusted `UserConfigInput` and must pass through normalization before use.

| Section             | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `appearance`        | `theme`, `contrast`, `motion`, `uiScalePercent` (50–300; the settings offer presets)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `language`          | `ui` (interface locale or `auto`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `editor`            | `submitKey`, `diffViewMode`, `history` (`storage`, `retentionDays`, `isSecretSanitizingEnabled`; at most 1000 entries, not a setting), `shortcuts` (editor key bindings, see `editor.md`)                                                                                                                                                                                                                                                                                                                                                                                                             |
| `quickWindow`       | `isHiddenOnBlur`, `isCorrectionPrefetchEnabled`, `correctionMode` (`live`, `onSubmit`, `off`), `screenshotCaptureMode` (`screen`, `area`)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `mainWindow`        | `startPage` (`last`, `editor`, `chat`, `dialog`: the page the main window opens on from the tray or a start without a mode), `startProfileId` (the profile of `chat`; empty: Ask AI)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `hotkeys`           | one shortcut per activation mode a hotkey opens, named as the mode, `selectionCorrection`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `externalAccess`    | `canAccessSelection`; each command allows external calls with `isAvailableExternally`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `windowInsertion`   | `linux.pasteShortcut`: `auto` (Ctrl+V, Ctrl+Shift+V in terminals) or one combination pressed in every window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `translation`       | `provider`, `providers.deepl.endpoint`, `qualityGate`, `glossary`, `targetLanguages` (a shortcut grid), `viewMode`, `isVoiceCommandEnabled`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `actionPages`       | pages of the action menu: each has `inputMode` (`selection` or `none`) and `slots` (a shortcut grid)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `customActionSlots` | the five actions of the `customAction1`..`customAction5` hotkeys: `action` (a slot item or `null`), `takesSelection`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `favorites`         | `items`, the favorites list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `commands`          | the commands of the user: `operationId`, `operationConfig`, `outputAction`, `isEnabled`, `isOutputLogged`, `platforms`, …; `commandRunTimeoutSec` (timeout in seconds, 300 when absent), `commandAiMaxSteps` (step limit of AI commands, 1–50; `llm.maxToolSteps` when absent)                                                                                                                                                                                                                                                                                                                        |
| `variables`         | the variables commands refer to as `{{var:NAME}}`: `id`, `name`, `isSecret`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `variableValues`    | the value of each variable on this device, by variable id (device)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `llm`               | `imageQuality`, `providers` (by `type`), `models`, `tasks`: per task its `modelId` and `rule` (see below), `maxToolSteps` (model steps per answer with tools in every chat and quick request, and default for AI commands without `commandAiMaxSteps`; 8 when absent); `quickRequestModelId` remembers the model picked in the quick request; `tasks.chat.isWebSearchEnabled` lets "Ask AI" use the web (on when absent)                                                                                                                                                                              |
| `transformations`   | `items`, the transformation library; `slots`, the transformation menu (a shortcut grid of transformation ids)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `styling`           | `items`, the styling library; `slots`, the styling menu (a shortcut grid of styling ids)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `chatPrompts`       | `items`, the prompt library: each prompt has `profileId`, empty for a prompt of every profile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `aiVaults`          | `attached`: `[{ path, vaultId }]`, the workspaces this device attached                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `markdown`          | `format` (how the editor writes Markdown), `strip` (what is left of it in plain text)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `plugins`           | per plugin id: `isEnabled`, the plugin-owned `settings` and `voice` (voice calls of its operations)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chat`              | `history` (`storage`: `session` or `disk`, `retentionDays`, `isQuickRequestSavingEnabled`): "Ask AI"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `stt`               | `provider`, `correctionMode`, `isVoiceInputHoldEnabled`, `isVoiceCommandsHoldEnabled`, `microphoneId` (device), `microphoneLabel` (device), `listenAppId` (device), `listenAppLabel` (device), `listenLanguage` (the computer sound; set in the listening window only), `isStylingBarEnabled`, `isStylingBarDirectInsertEnabled`, `providers.billing`, `providers.sherpaOnnx`                                                                                                                                                                                                                         |
| `dialog`            | `isEnabled` (the Dialog tab and view; off: hidden, a running dialog stops and is saved), `source` (`microphoneAndSystem`, `system`), `translationTargetLanguage` (empty: no translation), `remoteLanguage` (Deepgram only; `auto`: detected), `ownLanguage` (empty: the primary spoken language), `isTranslationOnly` (a translated turn without its original; no effect without a translation), `isHistoryOpen` (history drawer state in dialog view), `compactGeometry` (device), `isRecordingNoticeAcknowledged` (no setting of its own), `isHeadphonesNoticeAcknowledged` (no setting of its own) |

The hotkeys of `hotkeys` are named as the activation modes they open
(`quickInput`, `selectionActions`, `selectionActionsPage2`..`selectionActionsPage5`,
`translation`, …); the name is also the hotkey id the UI and the system portal use.
`selectionCorrection` corrects the selection in place. The seven primary entry
points are `voice`, `quickInput`, `history`, `dialog`, `selectionActions`,
`selectionCorrection` and `voiceCommands`. Their defaults are Ctrl+Alt+Shift
with V, W, H, D, S, F and X respectively. The portal advertises these even
when unassigned, plus the five initially unassigned `customAction1`..`customAction5`
slots. Secondary targets are advertised and shown in hotkey settings only while
assigned, preserving saved custom bindings without filling the system dialog
with unused entries. New assignments use the five custom slots instead.
Portable and Rust defaults must agree on supported platforms.

Custom slots and action pages share the action picker. Disabled or unavailable
commands cannot be assigned. A saved assignment remains visible in the settings
when its action is unavailable. A configured command with its own output
behavior remains assignable alongside a direct action for the same rule. Translation
is assigned through a target language or the translation menu. The command
library omits `core.translate` entries, and the voice catalog supplies its
own translation command. The optional Dialog is available for new assignments
when enabled. Development-only plugin actions follow the device's development
setting and the plugin's enabled state.

The standard `openEditor`
action opens the existing editor without capturing or importing the selection;
it uses the localized `nav.editor` label. `voiceQuickAiRequest` is the quick
voice AI composer. The removed development-only `voiceChat` mode is no longer
accepted by activation or registered as a shortcut. Any old config key remains
opaque under the normal unknown-field policy; it has no runtime effect.

The prompts are one list, like the favorites: the prompt menu (`chatPrompts`)
searches it, and its first fifteen prompts get the shortcut keys. A prompt
with a `profileId` belongs to that profile: it opens the quick AI request with
it, and the chat composer offers it only in the chats of that profile. A prompt
without one, or whose profile is gone, opens the plain quick AI request and is
offered in every chat after a profile lookup confirms it is missing. Listing
profiles can skip unreadable entries, so TyCo checks an absent reference
directly. While the profile list is unavailable, prompts with a profile
reference are hidden. A slot of `actionPages` or `customActionSlots` runs a
single prompt as `{ "type": "chatPrompt", "promptId" }`. A picked prompt is
always only inserted into the request input, never sent at once: prompts start
a conversation, while processing text in one step is the job of AI commands.

The glossary is one for every target language: `{ "term", "translation" }`,
where a term kept as it is has itself as its translation. ai-kit's
`use`/`doNotTranslate` spelling is made only at the SDK boundary.

An LLM provider has the fields of its `type`: the built-in `google`,
`openrouter` and `deepseek` (each once, the id equal to the type) have `id`,
`type` and `name`; an `openaiCompatible` one has a `baseUrl` too. A model states
its capabilities explicitly with `canUseImages` and `canUseTools`; a new model
of a custom endpoint starts without tools.

A shortcut grid is an object keyed by the keys of `SHORTCUT_SLOT_KEYS`
(`q`…`b`, row by row); an empty slot is absent. A grid lays out entities kept
elsewhere and refers to them by id; `actionPages` and `targetLanguages`
hold the items themselves. Action pages are addressed by 1-based index
(`selectionActions` or `selectionActions:1` for page 1, `selectionActions:2` for page 2, etc.).

`llm.tasks` holds what each LLM task needs: `chat` (`rule` shared by chat and quick requests without a profile; the chat runs on
the model picked in it), `correction` (`modelId`, `rule`; the one
model of live correction, correction from the action menu and speech
correction), `voiceCorrection` (`rule` only; runs on the `correction` model,
on when `stt.correctionMode !== 'off'`), `translation` (`modelId`, `rule`, `qualityGateRule` for the review
pass), `dialogTranslation` (`modelId`, `rule`; the dialog always translates
with this model, without the review pass and with the translation glossary), `aiTask` (`modelId`; the default for ordinary and profile AI commands),
`rewrite` (`modelId`; shared by transformations and styling presets,
each with its own prompt). `modelId` is
the one model that answers the task, empty when none is picked; a call that
fails is not retried on another model.

The standard items of the action menu (`type: "standard"`) are not the core
operations under another name: they are menu behaviors (the correction opens its
review, the insertion knows the target window, `transformationMenu`,
`stylingMenu` and `translationMenu` open a submenu). The core operations (`core.*`) serve commands,
which run headless.

Conventions:

- Key combinations are written as the hotkeys are: `Ctrl+Alt+V`, `Ctrl+Enter`,
  `Shift+Insert`. `Ctrl` is the Control key on every platform; `Super` is Cmd
  on macOS and the Windows key on Windows.
- Text that is not set is an empty string (a hotkey, an operation
  path); a number that is not set is absent (model limits,
  `retentionDays`, which keeps everything without it). Zero is never a
  sentinel: a feature is turned off by its own field (`isEnabled: false`).
- Ids of the user's entities (commands, models, transformations, styles,
  action pages) match `^[a-z0-9][a-z0-9._-]{0,63}$`; provider ids are at most 60 characters,
  as they go into secret ids. An entity with a malformed id is dropped.
- Locales are BCP 47 tags, with a region where the language needs one:
  `en-US`, `ru-RU`, `es` (`packages/plugin-sdk/src/locales.json`).
- Booleans read as predicates: `is*`, `has*`, `can*`. A boolean that is not
  set is `false`; there is no hidden third state.
- Enum values are camelCase; SDK-specific spellings (e.g. ai-kit's
  `openai-compatible` and `sherpa-onnx`) are converted only at the SDK
  boundary.
- An id is stable and independent of the display name. New prompts, transformations,
  styles and favorites use random ids so additions from different windows and
  devices can merge as separate entries.

Script operations use `workingDirectory` and `isDetached`; a webhook header
value is a template that may hold variables, a secret variable for a token
(`Authorization: Bearer {{var:TOKEN}}`); commands use
`isLlmArgumentParsingEnabled`. The standard
menu actions `transformationMenu`, `stylingMenu` and `translationMenu` open a
menu to pick from; one transformation, style or language is an item of the
`transformation`, `styling` or `translation` type.

An AI command is a command of the `core.aiTask` operation. Its `operationConfig` holds
`prompt`, `tools` (the whitelist of its agent: `{ sourceKind, sourceId,
toolName? }` references to commands, the web, plugin and MCP tools; the command
itself never runs), and an optional `modelId`. Both `core.aiTask` and
`core.profileTask` inherit `llm.tasks.aiTask.modelId` when the command has no
`modelId`. An unavailable explicit model blocks the run. The step limit of AI
commands is configured globally via
`commandAiMaxSteps` (1–50; `llm.maxToolSteps` when absent). A root run and
its nested commands share this tool-call limit. A run with a limit of `N`
can use up to `2N + 1` model steps across the tree, allowing for a separate
answer from each child. The top-level
`tools.sources` switches plugin and MCP tool sources off everywhere, by
`<kind>:<id>`; `tools.sensitiveFiles` (`access`, `patterns`, both optional with
defaults in code) sets what the file tools do with files that may hold secrets,
see `chat-files.md`. See `architecture.md`, "Tool sources and permissions".

A command may name the `platforms` it runs on (`linux`, `windows`; absent or
empty for every one). On another platform it stays in the config and in the
grids, shown unavailable, and does not run; normalization keeps the references
to it.

### Variables

A variable gives a command, or the base URL of an `openaiCompatible` provider,
a value that differs between devices: a folder, a local server. Its declaration
is the user's (`variables: [{ id, name, isSecret }]`), its value the
device's (`variableValues: { "<variable id>": "<value>" }`, `x-scope: device`):
a device refers to the shared entity, and the value of a variable that is gone
is dropped. A name matches `^[A-Z][A-Z0-9_]*$`, is unique without case and
never starts with `TYCO_`, the prefix of the built-in `TYCO_USER_DIR` (the user
data folder) and `TYCO_DEVICE_ID`. Values are plain text and may go into a
prompt or a URL; keys stay in the secret store.

A secret variable (`isSecret: true`) keeps its value in the secret store of
the device under `var.<variable id>`, never in `variableValues`; the webview
never sees it. It goes only into the URL, the headers and the body of a
webhook and the command of a script, its value is literal, and no other
variable may refer to it; anywhere else the run stops and names the variable
(`canTakeSecretVariables`, `Place::Script`). The `http_request` tool of an AI
sends it in a header only where a profile or an AI command gives it out; a
command names the one origin it goes to (`architecture.md`, "The
http_request tool"). In the webview it stands for its
reference `tyco-secret:var.<id>`:

- in a header the reference stays as it is, and the proxy fills it in;
- in the URL and the body the webview writes a random marker of the request
  in its place and sends `urlSecrets` and `bodySecrets` (marker, secret id,
  whether it stands in a JSON string), honored only for a request of the
  `webhook` purpose (`request::fill_url_secrets`, `fill_body_secrets`). The
  text of a run cannot guess a marker, so a reference it holds is never
  filled. A value goes into the URL as it is, so it may hold the whole address
  (a Slack or Discord webhook) or a part of the path (a Telegram bot token);
  the origin is checked on the filled URL;
- the value has no origins of its own: for a webhook request the proxy binds it
  to the origins of the webhooks whose URL, headers or body refer to the
  variable, with their URLs as they are on this device (`NetworkPolicy::
bind_variable_secrets`), so changing a URL needs no new key; a URL that holds
  a secret gets its origin from the values of the secrets. No other request
  can send it. Messages and the action log show the origin of a URL only;
- plain HTTP (`http://`) with a secret variable is allowed when explicitly
  configured in the webhook, while the webhook editor shows a warning about
  sending a secret over an unencrypted connection;
- a reference in the query string of a webhook is never filled
  (`request::prepare_webhook`): the text of the run goes there, so only a
  marker fills a secret into its URL;
- the response of a webhook comes back with the values of the secrets that
  may go to its origin hidden, in the head, the body and errors, also as a
  URL or JSON would encode them (`net::response_redaction`); the body is held
  until it ends for that;
- a script gets it in `TYCO_VAR_<NAME>` only when its command refers to it,
  read from the store only then; the action log cuts its value out of the
  command output and errors.

A template refers to a variable as `{{var:NAME}}`. User variable values may
reference other variables with the same syntax, including built-in variables;
dependencies are resolved before escaping for the destination. Built-in values
and `{{TEXT}}` / `{{SELECTION}}` inside values remain literal. Missing nested
dependencies and cycles stop the run. Unused invalid variables do not block
unrelated commands; only successfully resolved values enter a script's
environment. Renaming a variable updates references in local variable values,
commands and provider URLs. The synced declaration keeps its previous names
so device values that still use one can resolve it to the same declaration.
Previous names are reserved while the declaration exists. Deletion also
counts dependent variables. A
variable without a value on this device (or not declared) stops the run, and the
error names it; an empty value is never put in quietly. The escaping follows the
place, as for `{{TEXT}}`:

- a script's `command`: the value goes by the environment, quoted for the shell
  (`shell::substitute_all`); every variable with a value is in the environment
  of the script as `TYCO_VAR_<NAME>`, the built-in ones under their own names,
  so a variable never stands in for one of the system;
- a script's `workingDirectory`: as it is, then `~` is expanded;
- a webhook's URL and plain header values: as they are (no line break in a
  header); its body by the rules of `{{TEXT}}`: escaped inside a JSON string, a
  JSON string of its own when bare;
- an AI command's `prompt` and a provider's `baseUrl`: as they are.

Plugin command fields have templates of their own and are not filled. The rules
live in `@tyco/shared` (`variables.ts`) and `services::variables`, checked by
`packages/shared/fixtures/variable-substitution.json`. Scripts are filled by the
backend; webhooks, AI commands and provider URLs by the webview, which gets the
values in the joined config. The backend fills the URLs too where it decides by
them: the origins the network policy allows and those a secret variable goes
to, which come from the URLs as they are on this device. A save checks the
template, not the value: a reference to an undeclared variable is accepted and
shown. Renaming a variable renames `{{var:…}}` in the fields that are filled and
in provider base URLs.

In the settings a name is edited only after its pencil (or on creation), with
the count of references the rename rewrites; the usage badge and the removal
confirmation name what refers to the variable. A missing value is flagged only
for a variable something refers to (`unsetUsedVariables`): an unused variable
without a value is no problem.

Voice invocation is opt-in per command: `isVoiceEnabled` defaults to `false`.
Whether a recognized command runs at once is a choice of the voice overlay, not
of the command. `phrases` are literal strings, one synonym per entry.
`hotkeys.voiceCommands` opens the separate voice command overlay. The voice
catalog is independent of `actionPages` and `isAvailableExternally`. It offers
commands with voice enabled, the built-in translation command when
`translation.isVoiceCommandEnabled` is on, and the voice calls of plugin
operations that declare `voicePhrasesKey`. Those are synthesized like the
translation command and never stored in `commands`
(`lib/voice-commands/plugin-voice-commands.ts`): they run the operation with the
plugin settings. `plugins.<id>.voice.<operation id>` holds `isEnabled` (an
absent entry is on) and `phrases`; empty phrases take those of the operation in
every locale.

An operation may leave a setting to the caller of its command (`commandParameters`
of the operation definition): a command without a value for it, such as the
voice translation command without `language`, gets it from the call. A voice
phrase names it: `{language}` in a phrase marks where, otherwise it follows the
phrase, and a command without phrases uses those of its operation
(`voiceGrammar.translate` of every locale). An AI command, a chat and an
external caller give it in the input, whose schema then requires it. The
action menu and custom hotkeys require those parameters to be set in the
command. The translation menu lets the user choose a target language at launch.

The voice resolver knows nothing of languages: the parameter describes itself.
`voiceVariants` adds spoken variants beyond those of the locale (a language is
also named in English and in itself, see `lib/translation/voice-languages.ts`),
`preferVoiceValue` settles a phrase that names several values at once (`es`
over `es-ES` and `es-AR`), and `voiceErrorKey` is the message when the value is
not recognized. A phrase names only the first open parameter, and only one
whose values are known in advance: a plugin parameter with `getOptions` or
`resolveValue` is not spoken, and the command settings warn about it. An
operation may also send voice runs elsewhere than the output action of the
command (`voiceOutputAction`): a voice translation opens the result menu.

Every save writes the whole config atomically. Concurrent window edits use a
three-way merge: objects merge field by field, entity lists (items with an
`id`) merge item by item and keep the order one side changed; editing the same
field, or reordering differently in both windows, is rejected explicitly.

## User and device parts

The webview sees one `UserConfig`; only the backend splits it. A field or
section marked `"x-scope": "device"` in the schema belongs to this machine and
lives in the `config` of `device.json`; everything else is the user's and
lives in `config.json` of the user data folder, which may be synced. Both
adapters (`splitUserConfig`/`joinUserConfig` of `@tyco/shared`,
`schema::split_by_scope`/`join_scopes`) give the same parts; the fixtures of
`packages/shared/fixtures/config-scope.json` check it. `x-scope` never marks a
field inside a list item or a map entry: a device field may live in a user
section (`appearance.uiScalePercent`), never in a user entity.

The device fields are `hotkeys`, `windowInsertion`, `externalAccess`,
`appearance.uiScalePercent`, `aiVaults.attached`, `aiVaults.profileTabOrder`, `stt.microphoneId`,
`stt.microphoneLabel`, `stt.listenAppId`, `stt.listenAppLabel`, `stt.providers.sherpaOnnx`,
`tools.httpLocal` (the local network and loopback access of `http_request`, by
profile reference and command id, plus device-local `chatApprovals` for
`private`/`loopback` origins under `tools.httpLocal.profiles.<id>`; synced
profile settings — `http.pickedSecretVariableIds`, `profileFilesAccess`, and
`chatApprovals` for `public` HTTP origins and `leakTargets` — live in
`profile.json`; see `architecture.md`, "The http_request tool"),
`isInDevelopment` and
`variableValues`. An unknown field goes back
to the file it was read from, so a device field of a newer build never reaches
`config.json` through an older one. Both parts carry `configVersion`; when
either is newer than the build knows, the whole config is shown and never
saved (`configIsNewer`).

The settings tell a device field by a line in its info, not by a badge:
`device-scoped` of `FieldRow` (or of `SettingsSection` when every field of the
section is the device's) adds `settings.deviceScopedHint`; a custom `info` slot
gets it as `deviceScopeNote`. A section mixing both parts names what stays on
the device instead, e.g. `settings.hotkeysDeviceScopedHint`. The device folders
of plugins and external projects are marked the same way. `config-scope.test.ts`
lists where each device field of the schema is marked and fails on a new one.

References go from the device to the user data only: a device value of an
entity is kept by the entity id (the values of variables, the notes folders of plugins, the folders of external projects), and
one whose entity is gone is dropped on that device. A config that was not read
(the folder is not connected, the file is broken or missing) says nothing about
which entities are gone: the device keeps its values then.

The notes folders of plugins are taken out of the plugin settings and the
commands and kept on the device (`pluginPaths`, `pluginCommandPaths` of
`device.json`), leaving empty strings in `config.json`; see
`plugin-packages.md`. Only a `config.json` that was read changes them: while
the user data folder is not connected, or its config is broken or missing, the
folders of the device stay as they are. The folder of a command a read config
no longer holds is dropped; that of a plugin without saved settings is kept.

`config.json` is the one file every device rewrites, so each save merges it
three ways with `config.base.json` of the state folder, the version this device
last read or wrote (`settings::persist`). A change another device synced
meanwhile survives; where both changed one field, the change just made here
wins, the version of the disk is kept in the recovery folder, and the windows
get `app://settings-conflict`. The merge comes first in a save, before the
hotkeys, the history settings and the keys are committed, so that they follow
the merged config; the write compares with the disk once more. A changed disk revision aborts
that attempt before committing; runtime reconciliation is retried at most three
times. Failure to preserve a losing conflict revision aborts the save. A startup
repair also leaves the original file untouched if its recovery copy cannot be
written. Without a base, e.g. after connecting another
folder, the disk is taken as it is. The storage watcher applies external revisions without rewriting the shared
file. It updates the base only after the runtime accepts the merged settings,
so local edits stay pending and a failed application can be retried. Invalid
or newer files leave the current settings and base intact. A startup repair writes a file only when the
repair changed a value, not when it only filled missing fields, so that two
builds of different versions do not rewrite the shared file in turns.

## Lifetime and locations

`SessionState` is shared across windows and lives only in backend memory. Last
chat and recent menu inputs reset on restart. The model picked in a chat or a
quick request is kept: "Ask AI" in `llm.tasks.chat.modelId` and
`llm.quickRequestModelId`, a profile in `modelId` and
`quickRequestModelId` of its `profile.json`. The quick request uses the
“Ask AI” chat model when no applicable quick request model has been picked.
`editor.diffViewMode` and `translation.viewMode` are persistent user preferences
in the config. The browser's `localStorage.appearance` is a bootstrap cache to
avoid a flash before the authoritative config arrives. The last main page in
`last` mode and the audio playback rate are also kept in `localStorage`. The
settings tab and its selected workspace are remembered in memory.

Linux paths below honor XDG overrides. macOS and Windows use the platform paths
in `services/storage/app_paths.rs`; `TYCO_DEV_HOME` isolates development storage.

| Root                                                                             | Files                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User data (`~/.local/share/com.tyco.app` by default, or a folder the user chose) | `tyco-user.json`; `config.json`; `history/editor/<device id>.jsonl`; `dialogs/<id>.json`, `dialogs/recordings/<id>/`; `chats/<id>.json`, `images/`; `plugins/<key>.json` and `<key>.previous`; `ai-vault/` |
| Device (`~/.config/com.tyco.app`; `%LOCALAPPDATA%\com.tyco.app\device`)          | `device.json`, `secrets.json`, `project-activity.json`, `.window-state.json`                                                                                                                               |
| State (`~/.local/state/com.tyco.app`)                                            | `logs/`; `webview/`; `config.base.json`; `index/` (chat and dialog indexes, `orphan-images.json`, `orphan-recordings.json`); `recordings/`; `recovery/`                                                    |
| Cache (`~/.cache/com.tyco.app`)                                                  | Platform cache directory, created when opened; no application-owned model downloads                                                                                                                        |
| User-selected paths                                                              | Plugin note files; attached workspaces                                                                                                                                                                     |

The user data folder holds everything the user made and set up, and nothing
else: it may be synced to other machines (Syncthing, Nextcloud, Dropbox,
OneDrive). Everything that belongs to one machine stays in the device, state
and cache folders. The device folder is never the user data folder nor inside
it; on Windows it is a subfolder of the local folder, never in the roaming one.
`device.json` holds the device part of the config and the fields of the device
itself: `deviceId` (a UUID made on the first start), `machineId`, through which
a copy of the device folder on another machine gets a new `deviceId`,
`userDataPath`, and the notes folders of plugins.

`tyco-user.json` (`{ "formatVersion": 1, "dataId": "<uuid>" }`) marks the
user data folder; its version counts layouts of the folder, apart from
`configVersion`, and `dataId` is made once with the marker. On first start,
when no folder is configured and the default folder has no marker and no Tyco
files yet, the status is `notInitialized` and the main window shows the startup
choice: connect an existing folder or start fresh in the default folder.
Start fresh explicitly creates that folder and its marker. Cached paths
remain guarded until the application restarts. An existing installation in the default folder gets the marker when it has none,
and what it holds already is used as it is. A chosen folder that is missing,
empty or has no marker is not connected: nothing is created or written there,
every write fails with `userDataUnavailable`, and the main window offers to
retry, to connect another folder or to use the default one, since an empty set
of data a sync tool spread would wipe out the real one. A folder of a newer
layout is read and never written, including quarantine and directory creation.
Cached paths are guarded before mutations too. Losing the folder or its marker
during a session blocks further writes and requires a restart after the data
returns. The watcher publishes the disconnected state. Reading chats, journals
and the default workspace needs no write access. The settings warn when other users
may write into the chosen folder (Linux): its commands run on this machine.

The folder is changed by `relocate_user_data` only (`desktop-api.md`), never by
a settings save, and the app restarts. `move` moves the known entries into an
empty folder (asking for confirmation in the UI when the destination is on
another disk); `create` initializes a new data folder in an empty folder and
leaves the current data where it is; `connect` uses a folder with a marker of a
known version and leaves the current data where it is; a folder with Tyco files
but no marker is refused as a sync that has not finished; a folder with files
of its own, or a folder of the app, is refused. `useDefault` uses the default
folder with what it holds (initializing it when empty), moving nothing. The
main workspace, `ai-vault/`, moves with the data folder
(`storage::data_root_relocation`). The new folder may not lie inside an
attached workspace or hold one (`storage::sync_roots::check_sync_roots`: symlinks
resolved, on Windows without case and the `\\?\` prefix).

Copies kept aside (broken files, files before a repair or a salvage, the disk's
version that lost a merge) go to `recovery/` of the state folder at the path of
their file, never next to it in the user data folder. Temporary files of atomic
writes stay next to their file, named `.tyco-tmp-*`, so that a sync tool can
skip them. Every reader of the user data folder takes only names of its own
format and skips the conflicting copies and temporary files of sync tools
(`storage::user_files`); resolving the copies is left to a later version.
Three-way merging preserves already delivered independent edits; atomic rename
alone cannot prevent two machines writing the same base revision concurrently.
Keep synchronizer conflict copies for manual recovery until conflict resolution
is implemented. See `docs/data-folder.md` for setup and recovery.

Some folders of the user data folder may be links to a folder elsewhere, a
symbolic link or a Windows junction (Rust counts a junction as a symbolic
link): `history`, `dialogs`, `dialogs/recordings`, `chats`, `chats/images`,
`chats/attachments`, `ai-vault` and `plugins` (`user_files::is_linkable_dir`),
besides the data folder and the attached workspaces themselves. Paths stay those
inside the root, as the app writes them; the watcher follows these links and
no other (profiles, projects and the files inside them are never followed).
Nothing replaces or removes such a link: `clear_chats` empties a linked
`images/` or `attachments/` instead of removing it, and a dangling link makes
`create_dir_all` fail instead of creating a folder in its place. Relocation
moves a link as a link (`platform::filesystem::copy_link` across disks; on
Windows a folder link that cannot be a symbolic link without the privilege
becomes a junction through `mklink /J`) and removes only the link.

The editor history is a journal per device: a device writes
`history/editor/<device id>.jsonl` only, reads the journals of every device and
merges them by time. A change to an entry of another device is a record of its
own journal (`delete`, `result`, `clear`, and `device` with the host name,
written when it changes; the latest one names the journal); no journal of another device is
rewritten. The limits apply to the merged history when it is read; a device
compacts its own journal, keeping the records that still name an entry and its
latest `clear`. Text comparison for merging includes whitespace. Input
checkpoints keep the draft available for retry if promoting it to an operation
source or output fails. A source without a result or a reported failure is
shown as unfinished. Times are the clocks of the devices: a clock that is off moves
entries in the order, nothing more.

Changing a history setting never deletes the history and never asks to:
deleting is a separate action of the settings; entries expire only by the
retention period chosen. A history is never off: `storage` is `session`
(while TyCo runs) or `disk`. In `session`, what is new lives in the memory of
the process and the stored history is shown along with it, untouched; no
retention applies then. Chats and dialogs of a `session` history live in
`storage::session_history`: listing, reading, searching and renaming see
both, a session copy hides a stored one of the same id, a removal or clearing
takes both. Their files live in a folder of the run (`storage::session_files`, root from
`platform::session_files`: `$XDG_RUNTIME_DIR` on Linux, in memory; the
temporary folder elsewhere), removed at quit (`runtime::shutdown`) and at
start: images and attachments by hash, unreferenced ones pruned after each
change, and the recordings of session dialogs (`RecordingDirs::of_dialog`).
When a scope goes back to `disk`, its session chats and dialogs are written
there with their files; a dialog still being recorded waits for the retry.
The dialog view stops a recording when the dialog history setting changes.
The memory-only editor history shows the entries
of the journals along with the new ones it keeps in memory. A change to a
stored entry goes to the own journal as a record without text (`delete`,
`result`); a stored entry rewritten in memory is hidden by the memory copy.
The journal is left as it is, also at startup, and switching back to the
disk adds what the memory holds to it.

A `transcript` is input finished without leaving the app: a listening that
was stopped, a dictation without an AI pass. It takes the place of its
`draft` under the same id, is no longer rewritten, and an `output` of the same
text takes its place. Unlike a draft it is not shown as interrupted.

A `draft` outside the editor is shown as interrupted; one the user dropped on
purpose (Esc in the quick input or the dictation, cancelling a command's
input) carries the `cancelled` failure instead, and a later checkpoint of the
same input clears it. A draft is one stretch of input
(`lib/history/input-history-session.ts`): emptying the input ends it, and
clearing it char by char keeps the text from before the deletions. A text that
is kept elsewhere and stays in the input (sent, fed to the AI, or put in from
outside) is the baseline of the next draft: it is not saved again, edits
that only delete from it are saved when the input ends rather than on the
timer, and clearing it saves nothing.

A dialog has its own history (`storage::dialog_history`), independent of editor
history: one structured JSON file per session in `dialogs/<id>.json` (id format
`YYYY-MM-DD_HH-MM-SS_<6 hex>`), with a derived index in `index/dialogs-v1.json`
of the state folder. `lib/dialog/dialog-history.ts` checkpoints the transcript
including current speech hypotheses, with `isIncomplete` on hypotheses and
`interrupted` on translations that had no outcome yet. It saves segments,
session breaks, and recording file names every 15 s while it changed, on Stop,
when the window hides, and on quit (`registerInputFlush` stops capture and drains
the speech providers first). A timeline divider can carry an `audioGap` with
the channel and the end of the gap on the capture timeline. Its timestamp
marks the start. A gap can identify dropped PCM or audio whose transcription
could not be confirmed. Dialogs containing only gap dividers are saved too.

Session-mode saves may overlay an existing disk
snapshot with the same ID. That snapshot stays on disk as it was before the
session-mode save, even if the running dialog references its recordings.
Undo restores the disk and in-memory copies to their original stores. Call
recordings live per dialog in `dialogs/recordings/<dialog id>/` (`storage::recordings`), written
in `recordings/<dialog id>/` of the state folder while running and moved into
the data folder once closed; leftovers move at the next start. Deleting a dialog
keeps its recording folder during the undo window and removes it on
`release_dialog_recordings`; retention cleanup and `clear_dialogs` remove
recording folders immediately; orphaned recording folders without a matching
`<id>.json` are collected after seven days via `index/orphan-recordings.json`.
In session mode new audio goes in the run's temporary recording folder.
Deleting the current dialog or clearing the list first stops that dialog and
drains its checkpoints so a late save cannot recreate the deleted entry.

A chat is its file, `chats/<id>.json`. The list is an index of the state folder
(`index/chats.json`, and `index/ai-vault/<workspace id>/<profile>/` for the chats
of profiles, so a workspace that moves keeps its indexes; removing a workspace from
the device removes them), rebuilt from the files when their names, sizes or
modification times change; an earlier `chats/index.json` is not read.

A profile of an AI workspace keeps `profile.json`, `SOUL.md`, its chats in `chats/`
(laid out as the app's own `chats/`) and its files in `workspace/`. `profile.json`
may hold `profileFilesAccess`, `chatApprovals` (remembered public HTTP origin
approvals and leak targets), and `http`, the shared part of the `http_request`
settings (internet access and the optional `pickedSecretVariableIds` filter);
the local part (device network access and `private`/`loopback` `chatApprovals`)
stays in `tools.httpLocal` of each device. Profile and
project folders are named by ids made once, `profile-<8 hex>` and
`project-<8 hex>`, never from the name and never changed: two devices that
create a profile of one name before a sync never share a folder. A creation
never writes into a folder that is there already (`alreadyExists`; the webview
takes another id). Ids of any other form, made earlier, are read as they are;
the backend checks only their characters. Chats, project permissions and the
`projects/<id>/` paths the model sees refer to the ids. Its `memory/`
structure is created with the profile; reading a profile does not recreate
missing memory.

`get_ai_profile`, `list_ai_profiles`, `read_ai_profile_soul` and
`list_ai_projects` return `revision`, the SHA-256 of the file (empty for a
missing `SOUL.md`); it is never stored. A save with `expectedRevision` checks
it under a lock and fails with `staleRevision`, writing nothing, when the file
changed since, e.g. on another device; it returns the new revision, which the
form keeps for its next save. Creation commands return the revision of the bytes
written, so the first edit is checked too. A form retains the revision of its
displayed fields while it has pending edits; refreshing a store cannot advance
that baseline. Clean forms refresh their fields and revision together. Immediate
profile picks are serialized with typed profile saves. `SOUL.md` content and its
hash come from one read, and its storage events refresh the instruction even
when `profile.json` is unchanged. Internal callers may omit a revision. The settings
offer to reload the file or to save theirs over it; a page without unsaved
changes takes the change silently.

Memory has two kinds of writers. The model of a chat reads with
`read_ai_profile_memory` (with its `chatId`) and changes memory with
`add_`/`replace_`/`rewrite_ai_profile_memory`; Rust refuses those when the
profile's `memoryMode` is `read-only` or `off` (and a read or search by the
model when it is `off`), and refuses with
`staleRevision` a change over a file that changed since that chat read it, and
a rewrite of a file the chat never read. Read versions are keyed by workspace root,
profile id, chat and file, so two chats, or equal legacy ids in different
workspaces, never vouch for each other. Instructions, previews and the settings
read with `peek_ai_profile_memory`, which records nothing. The settings store
the user's edits with `save_ai_profile_memory`, whatever the mode, and only
over the text they opened; that forgets the reads of every chat. Each chat
keeps under `memory/.snapshots/<chat>/` the file before its first change, for
undo, and the hash its last change left: an undo is refused once another chat
or the user changed the file since. Snapshots of chats untouched for 30 days
are dropped.

The memory files hold what is true now; when each change came is in the change
journal (`ai_workspace::memory_journal`), which the model never reads. Every
write of a memory file (`add`, `replace`, `rewrite`, `compact`, the user's
`edit`, `undo`, `delete`) appends an entry with its time, the file, the chat
and the lines it removed and added, as in a diff. A device writes only
`memory/journal/<YYYY-MM>_<host>.log`, so synced devices never share a file;
readers merge the files of every device by time. Files of months more than
twelve back are removed when a change is written or the journal is listed;
the retention is not a setting. The webview reads the latest entries with
`list_ai_profile_memory_changes`: the Info tab of a profile chat sidebar shows five,
and memory settings read fifty and show twenty, filtered by memory file on
the webview side (`lib/ai-profiles/memory-journal-model.ts`). A file of an entry
opens the settings on it through `appNavigation.goToProfileMemory`, which puts
`section=memory&file=<name>` in the address; the settings read it once and drop
it, so the same link opens the file again.

Forgetting leaves no trace. A fact the user asked to forget is removed with
`replace_ai_profile_memory` and `forget` (the model sets it only on the
user's request): its entry, `forget`, names the file but holds no text, and
the removed lines are erased from the journals of every device and from the
undo snapshots of every chat, so an undo never brings them back. Deleting a
file in the settings is forgetting it: its `delete` entry holds no text, the
text of all its earlier entries is erased, and its undo state is dropped from
every chat. The chat keeps the call without the forgotten text
(`storedInput` of the tool), so later turns do not send it back to the model.

Forgetting rewrites the journal files of other devices at once, and a device
that wrote at the same time may sync its old text back, or a sync tool may keep
a conflicting copy. So a forgetting also leaves a tombstone in
`journal/forgotten_<host>.txt`: the SHA-256 of each forgotten line, or the
memory file and the time until which its entries are erased, never the text.
Readers drop what a tombstone covers; each device erases it from its own files
and from the copies of sync tools (names that start like a journal file) when
it writes or lists the journal. A tombstone covers only entries written before
it, so a fact saved again later shows again. Tombstones of months past the
retention are dropped. Deleting the journal is its own action of the settings
(`delete_ai_profile_memory_journal`) and leaves the memory untouched. The
webview names a journal file only by its name; Rust checks the name and opens
the file (`open_ai_profile_memory_journal`).

Memory files have limits in characters, not bytes (`MAX_MEMORY_CORE_CHARS`
5,000, the size of a core memory block in Letta; `MAX_MEMORY_TOPIC_CHARS`
16,000, what the memory tool of the Claude API shows of a file at once). A
write over the limit is refused unless it does not make the file longer, so a
file that arrived oversized can still be shortened. A file is never split: a
chat, or a quick request, compacts a file past 80% of its limit after the
answer (`lib/ai-profiles/memory-auto-compaction.ts`) on its own model, stored
with `save_compacted_ai_profile_memory` only over the text it was made from.
A file is due when a change of the model grew it, or when the list of files
read before a turn shows it over the threshold, so a file that came in too
long to take any change is compacted too. A file compaction could not bring
under the threshold, or that failed, is tried again only once it grew by a
tenth of its limit. A compaction keeps the undo of the chats: a chat whose
change it compacted counts the compacted text as its own, and its undo still
restores the file as it was before the chat.

A new profile is laid out in a hidden `profiles/.creating-<id>-<uuid>` folder
and renamed into place, so a failure never leaves a folder that takes the id.
Deleting a project removes the profiles' permissions first, then its folder.

These checks serialize TyCo's own operations, not external filesystem writers.
An external process can still replace a file between the hash check and rename;
plain files provide no cross-device CAS. Truly simultaneous external writes still
need conflict-copy recovery. Cloud revision CAS remains a separate future feature.

Profile and project listings accept only real directories with valid entity ids,
and the embedded JSON id must equal the folder name. Conflict folders, symlink
folders and mismatched copies are ignored without modifying them. Creation
reserves the entity directory with an exclusive `mkdir` before writing its files;
a concurrently arriving folder returns `alreadyExists`.

### Workspaces

A workspace contains profiles, projects, chats and memory. Each profile also
has the profile files, its own folder `profiles/<id>/workspace/` (**Files** in
the UI); that folder is not a workspace. For compatibility with older builds on
synced devices, the data format uses `ai-vault/`, `tyco-vault.json`,
`tyco-vault-settings.json`, `aiVaults` and `vaultId`. Existing chats also keep
their tool paths under `workspace/`. These names stay in the format only; see
the terms in `architecture.md`.

A workspace is known by its marker `tyco-vault.json` (`formatVersion`, a
`vaultId` made once, and the `name` of an attached workspace, the same on every
device). The main workspace is always `ai-vault/` of the user data folder and moves
only with it; it is made with its marker when it is not there, and that
marker's `vaultId` is `data-<dataId>` (`default` for a data folder marker
without `dataId`), so a device that finds the workspace before a sync has brought
its marker writes the same file and no conflicting copy comes up.

Other workspaces are attached per device (`aiVaults.attached: [{ path, vaultId }]`,
`x-scope: device`; the `vaultId` is kept to name a workspace that is away).
`attach_ai_workspace` uses a folder with a marker as it is, makes a new workspace with
a random id in a missing or empty one, and refuses a folder of other files (the
settings offer its `TyCo Workspace` subfolder), a workspace whose id is attached
already or is that of the main workspace (a copy), and a folder nested with the
data folder or another workspace (`check_sync_roots`). An attached workspace is used
only when it is there with its marker of that id; otherwise it is "not
connected on this device": nothing is made in its place, its operations fail
with `workspaceUnavailable`, and the settings offer `relink_ai_workspace` (a folder
that holds that very workspace) or `detach_ai_workspace`, which removes it from the
list and its chat indexes and leaves its files. `rename_ai_workspace` writes the
name into the marker. A marker of a newer layout is shown as such and not used:
update TyCo before opening it. This is deliberately stricter than the data
folder's read-only compatibility path; an unknown workspace layout is not interpreted.
There is no separate read-only workspace mode.

The main workspace is away while the data folder is: `list_ai_workspaces` lists it as
`notConnected` with an empty path, and the attached workspaces stay listed and
used. One workspace that cannot be read hides the profiles and projects of no
other. Resolving and listing are pure over the main workspace as it opened and
the attached list (`resolve_workspace_in`, `list_workspaces_in`,
`connected_workspaces_in`); the `AppHandle` functions only gather those.

The webview names a profile or a project by a reference `[workspaceId:]id`
(`ai_workspace::split_ref`): the workspace part is left out for the main workspace.
Commands take references; listing returns the entities of every workspace that is
there. Profile permissions name projects by reference too, and the backend
refuses a permission for a project of another workspace: a profile reaches only
the projects, files and tools root of its own workspace. This is logical
isolation: commands, scripts and plugins are shared by all profiles. In
`config.json` a profile reference is `profileId` with an optional `vaultId`
(grid items `profileChat` and `profile`, `chatPrompts.items[]`); the webview
writes no workspace for the main one. Both config normalizers canonicalize an explicit
main marker id to an omitted `vaultId`, using the main workspace identity published
in `UserDataState.mainWorkspaceId`. Persistence canonicalizes all three merge sides;
opaque plugin settings and unknown nested fields remain untouched. The removed
`aiVault.path` section is discarded during normalization. A reference to a workspace that is not
connected is kept and hidden: its grid slot takes no place and its prompts are
not offered until the workspace is back.

The description of a project (`projects/<id>/project.json`: `id`, `name`,
`description`, `isExternal`) is synced with the workspace; the folder of an
external project is set on each device, in `aiProjectPaths` of `device.json`
by workspace id (of the marker), then project id. The webview gets it as
`targetPath` of the project. The folder may neither lie inside the data
folder or a workspace of the device nor hold one (`check_project_folder`): the
file tools would reach other profiles, their memory and the commands of the
device. Saving or converting refuses it, and the file tools treat a folder set
by hand there as `projectUnavailable`; `isInsideSyncedFolder` only marks such a
folder left by an earlier version. A save without a folder keeps the one the device has. A
folder is forgotten only when the project is deleted on this device: a
description a sync has not brought yet, or one that cannot be read, does not
drop it. A project without a folder on this device is listed as such, and its
file tools fail with `projectUnavailable`, which the model gets as the result
of the tool. The model sees `projects/<id>/` whatever the folder is.

Each profile's `projectPermissions` map holds its explicit project
connections. A missing entry gives no access. On read, older all-deny entries
are omitted and disappear from the profile file the next time it is saved.
Creating a project in settings connects only the selected profiles. Creating
one from a profile's chat connects that profile with the write level.

Project activity is stored separately in the device directory as
`project-activity.json`, keyed by workspace marker ID and project ID.
The timestamp is updated in memory after a successful agent file mutation,
when opening a project folder, when opening a new project chat, and when a
message in a project chat is sent. The app batches disk writes and flushes on shutdown. Deleting a project
also removes its activity timestamp on this device. A successful project listing
prunes activity for project directories that have disappeared from a connected
workspace. The project listing reads these timestamps without walking project
files. The project's chat stores its workspace-local project ID with the
conversation. The project list sort order lives in the device-scoped config.

The type of a project is chosen when it is created; `save_ai_project` refuses
to change `isExternal`. `convert_ai_project` changes it on purpose, from a
dialog of the settings that first shows `inspect_ai_project_transfer`: the
files to transfer (`TreeSummary`: count, bytes, a `.git` folder, links that
lead out of the files), the names taken in the destination, whether it is
another disk, and how many other project folders of this device overlap the
source, including ancestors and descendants. The settings dialog previews the
destination and always requests a move when a source folder is available. An overlapping folder blocks the
move. Once confirmed, the dialog displays indeterminate progress and stays
open until the operation settles. An internal project always moves its files (all but `project.json`)
to the new folder. An external one copies the files of its folder on this
device into the workspace with `transferFiles`, and with `trashSource` then moves
that folder to the trash if no other project folder overlaps it. Without
`trashSource` the folder of the user is never touched. A
name taken in the destination or a link leading out of the files refuses the
conversion before anything is copied; the files are copied (never renamed, so
another disk is the same path) before the description is written, and a
failed copy removes what it copied. When converting to external, TyCo saves
the device path before committing the new type. A failed device write rolls
back the copied files while the source and its revision stay intact. Files of the old place that cannot be
removed afterwards are left there: the result (`ProjectConversion`) says so
with `isSourceLeft`, and the settings show a warning. Without `transferFiles`
only the type changes. Other devices see the new type with the next sync: an
internal project turned external is not connected there until its folder is
set. Changing the folder of an external project only relinks it: its files
are not moved. `open_ai_project_location` shows the folder of a project on
this device; the path is resolved in Rust.

Links inside a profile or a project (`ai_workspace::entity_files`): one that leads
elsewhere in the same entity is copied as a link, made relative so that it
leads to the same file of the copy (on Windows a folder link that cannot be a
symbolic link becomes a junction); one that leads out of the entity or
nowhere refuses a conversion or a move to another workspace. The file tools
follow the same rule (`chat-files.md`).

The settings of a workspace live in `tyco-vault-settings.json` next to its marker
(`ai_workspace::settings`), synced with it and kept apart from the marker so that
editing them never conflicts with it. Today it holds `chatHistory`
(`storage`: `session` or `disk`, `retentionDays`, `isQuickRequestSavingEnabled`); each field is optional and a
missing one takes its default: chats saved forever with their quick requests
(`ChatHistoryPolicy::for_workspace`; the chat settings of the app govern "Ask AI"
only). Unknown fields are kept on write; a newer `formatVersion` or
an unreadable file is refused on write and read as no settings, so a broken
file never stops the chats. `set_ai_workspace_chat_history` writes it and marks the
chat cleanup pending; `list_ai_workspaces` returns it as `chatHistory`. The watcher
follows the file too: a change a sync brings refreshes the settings and marks
the cleanup pending as well. The settings page applies these values at once.
Whether quick requests to its profiles are saved is the workspace's
`isQuickRequestSavingEnabled`, applied within its own saving choice.

`move_ai_profile` and `move_ai_project` (`ai_workspace::transfer`) move an entity
to another connected workspace, locking both workspaces in the order of their roots.
The entity is copied into a hidden folder of the destination, its description
rewritten (unknown fields kept), moved into place whole, and only then is the
source removed; a failure removes the partial copy. The id is kept unless it
is taken there, then a fresh one is made. A profile drops all its project
permissions, its memory read versions and its chat index. The profile's saved
and session chats lose their active project links and project-scoped approvals,
since those ids belong to the source workspace. Once the workspace locks are
released, the backend updates the settings references that follow the profile and
rekeys its device-local HTTP settings. Profile AI commands keep their original
references and grants, and plugin sections stay opaque (`ai_workspace::config_refs`). A
project is removed from the source as `delete_project` does, so profiles left
behind drop their permissions; an external project's folder on this device
moves to the destination key of `aiProjectPaths`, other devices set it again.

Workspace operations acquire the shared relocation gate before resolving a workspace,
then hold a mutex for that workspace's canonical root for the complete operation,
including profile permission cleanup on project deletion. Different workspaces have
independent mutexes; list-all operations lock each workspace individually. The
path-based service primitives expect the caller to hold that I/O lock when used
concurrently. File tools that change files hold the workspace mutex through
the mutation. Read and search tools release it after resolving their roots.
Conversion holds the relocation gate exclusively because external folders
can overlap across workspaces. The lock order is relocation gate, workspace
I/O, settings/history, then file writes. Attaching and
removing workspaces, and relocating the data folder, hold exclusive access through
settings publication. Settings saves and history maintenance acquire workspace
access before the settings and history locks. Timestamps in the stored files
are Unix milliseconds (`createdAt`, `updatedAt`, `lastMessageAt`). A plugin
file is named by the hex of its id, because ids that differ only in case
collide on a case-insensitive file system.

The config file belongs to the app; edits made by hand are unsupported, and a
malformed known value is repaired. Unknown fields are kept (see the versions
above). A startup repair that drops or replaces a value keeps the file it read
as `config.json.repaired-<digest>` and rewrites it; one that only fills missing
fields or stamps the version keeps none and leaves the file alone. Unreadable files are retained as
private `.broken-*` copies; up to 3 copies of a file are kept. Before JSONL
salvage, an exact copy named by its content digest is saved once, including
invalid UTF-8 bytes. Explicit editor-history clearing removes its damage copies
too. Temporary atomic write files may remain after a crash; successful writes
clean up their own files.

## Credentials and undo

A secret id names what the key is for: `llm.<provider id>`,
`translation.deepl`, `translation.google` and
`var.<variable id>` (see `packages/shared/src/secret-ids.ts`). Ids of
earlier versions, digests included, stay valid as they are.

The values and `secrets.json` belong to the device and are never synced: each
machine has its own keys under the ids the shared config refers to. The value
of a secret variable goes under the id of its variable, at once and on this
device only; the config does not change, and a settings undo does not bring
the old value back. A key a device has no value for is a state, not an error:
the request or the script is not run, and the settings say that the value is
not set on this device. Whether a variable is secret is chosen when it is
declared and never changes: a secret value is not shown back, so it could not
become a plain one.

After a successful save, the values of the variables the save removed are
deleted (`secrets::references`). The backend refuses deleting a
key still referenced by the saved config; the value of a secret variable may
always be deleted. Startup deletes the values no secret variable of the config
has, and removes nothing from the config for a missing key; it does not run
while the user data folder is not connected or read only, when the config is
newer, was set aside as broken, or has a conflicting copy of a sync tool next
to it, as uncertain references keep the keys. A failed workspace-only deletion
keeps its metadata for a later retry.
The system vault holds the key values; `secrets.json` holds only their ids and
origins.

## Live storage updates

`storage::watcher` uses `notify` with a 250 ms debounce, plus a content scan
every 30 seconds on every filesystem (including network mounts). Window focus
requests another scan. The polling deadline is independent of debounce, and a
bounded signal queue coalesces busy event streams. SHA-256 revisions of mutable
entities detect equal-size edits even when a synchronizer preserves timestamps.
Scans cover TyCo data areas and skip unrelated root directories, `.git`, symlinks,
workspace trees, temporary files and conflict copies. Unreadable files retain
their previous revision without blocking changes to other files. Immutable,
content-addressed images use metadata fingerprints; polling does not open or
hydrate their content. Conflict resolution is a separate feature.

Atomic writes and entity removals publish `StorageEvent` revisions through an
internal broadcast bus. Only registered user/workspace roots enter it; device
files and secrets do not. Matching disk echoes are suppressed, and consumed
local revisions are retired so a later external restoration is detected.
Local workspace changes reach other windows without waiting for disk debounce.

The watcher invalidates chat indexes and cached search text, publishes editor history and plugin
updates, and sends `app://storage-changed`: `paths` relative to the data folder
and `workspaceChanges` of `{ workspaceId, path }`, a path relative to the root of its
workspace (empty `workspaceId` for the main one). Idle, saved open
chats reload with a guard against changes made during I/O. Missing image previews
retry when their image file arrives, including profile images. Every attached workspace
that is there is watched as a root of its own; a workspace that comes or goes is
picked up by the next poll, without being created. A reappearing user-folder marker offers a restart on the missing
folder screen; it never connects the folder in the running process.

## Later, and out of scope

Later, if needed: showing the conflicting copies of sync tools and merging a
copy of `config.json`; variables in transformation and styling prompts, LLM
task rules and the DeepL endpoint; providers, commands, operations and plugins kept
inside a workspace.

A native sync (TyCo Cloud) would keep a server journal of revisions per entity
path, write with an expected revision (CAS), keep deletions as server
tombstones and take a root (the data folder or a workspace) as its unit; it plugs
into the `StorageEvent` bus. It needs a design of its own.

Decided against: integrating with sync programs or Git; syncing keys; approving
plugins, scripts and commands per device; an external path of the main workspace
(attached workspaces instead); links between workspaces; a read-only workspace mode; a
device field of plugins in the SDK; `--user-data-dir`, an environment variable
for the data folder, a second instance, a portable mode on Windows; copying
hotkeys from another device; merging Markdown; tombstone files on disk (a chat
deleted on one machine and edited on another comes back).
