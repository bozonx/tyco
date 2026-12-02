# Plugins

Plugins add editor transforms, toolbar buttons, menu actions and operations that
commands can run. TyCo ships several plugins (TextCase, WebFormatter,
Diacritics, FastNote, SearchInInternet); you can also install your own
packages. Internals of the runtime and the package format are in
`dev_docs/plugin-packages.md`.

## Installing a package

1. Open **Settings → Plugins → Install plugin package** and choose a
   `.tyco-plugin` file.
2. TyCo checks the package without running its code and shows its name,
   version and the capabilities it asks for.
3. Confirm only if you trust the author. A plugin runs isolated, without
   network access and without access to your files, but it can misuse the
   capabilities you grant it.

Installing a package with the same id again updates it; the previous version is
kept so a failed update can be rolled back. Removing a package keeps its
settings and the commands that use it, so reinstalling restores them; until
then those commands are unavailable. A package cannot replace a built-in
plugin. A package that is broken or no longer compatible stays in the list so
you can remove it.

## Capabilities

A plugin declares what it needs:

| Capability | Gives access to                                                       |
| ---------- | --------------------------------------------------------------------- |
| `editor`   | Reading and changing the text of the editor                           |
| `browser`  | Opening a link in the system browser                                  |
| `notes`    | Appending to note files, only in the folder you chose in its settings |

A notes folder belongs to the computer it was chosen on: it is not synchronized
with the user data folder, so on another computer you choose it again.

## Writing a plugin

A plugin is a package that depends on `@tyco/plugin-sdk` and default-exports a
factory returning a `PluginDefinition`:

```ts
import type { PluginDefinition } from '@tyco/plugin-sdk'

export default function plugin(): PluginDefinition {
  return {
    id: 'Example',
    version: '1.0.0',
    apiVersion: 2,
    capabilities: ['editor'],
    defaultLocale: 'en-US',
    locales: {
      'en-US': { label: 'Example', transform: 'Transform text' },
      'ru-RU': { label: 'Пример', transform: 'Преобразовать текст' },
      // …one dictionary for every supported locale
    },
    labelKey: 'local.label',
    init(ctx) {
      ctx.registerCaseItems([
        {
          id: 'transform',
          labelKey: 'local.transform',
          action: (text) => text.toUpperCase(),
        },
      ])
    },
  }
}
```

Rules to keep in mind:

- **Ids are permanent.** The plugin id and the ids of its operations identify the
  plugin and its saved settings; changing one makes a new plugin.
- **Every locale is required.** Supply a dictionary for each locale of
  `packages/plugin-sdk/src/locales.json`, with the same keys and placeholders.
  There is no fallback to another language; a package with a missing
  translation is refused. Messages use vue-i18n syntax (a literal brace is
  `{'{'}`).
- **What you can register:** case, format and edit items (they get the
  selection, or the whole text when nothing is selected; mark an item
  `selectionOnly` when the whole text would be a surprise), toolbar buttons,
  action-menu items and operations. An operation can be put on the toolbar by its id. One
  with `configFields` is a type of command in the command library, unless it
  sets `canCreateCommand: false`.
- **Voice without a command.** An operation that sets `voicePhrasesKey` (a
  `local.*` message with phrases separated by `;`) is called by voice with
  the plugin settings, without a command of the user: FastNote saves a note
  on "note <text>". The phrases of every locale are recognized. In the plugin
  settings the user turns the voice call off or replaces its phrases.
  Such an operation usually sets `canCreateCommand: false`, as FastNote does:
  a command of it would only repeat the voice call. Leave the key out when a
  voice call would surprise: SearchInInternet has none and is no type of
  command either.
- **Selection in voice calls.** A voice command of an operation ignores the
  selected text unless the operation sets `voiceSelectionRole`: `text` runs on
  the selection instead of the spoken text, `attach` puts the spoken words
  after it. The voice window shows the user which one applies.
- **Settings are declarative.** Describe fields in `defaultConfig`; TyCo draws
  the form, applies defaults and gives the plugin only its own validated
  settings. Fields can be shown conditionally (`visibleWhen`), filled by
  presets, renamed between versions (`migrations`), and previewed by an operation's
  `previewConfig`.
- **Delayed edits.** For work that finishes later, take
  `getEditorInputSnapshot()` and apply the result with `applyEditorInputEdit`;
  it returns `false` if the user changed the text meanwhile. Do not overwrite
  the text unconditionally.
- **History.** `ctx.addToHistory(text)` keeps a text the plugin produced or
  sent somewhere in the TyCo history, labeled with the plugin's name, so the
  user can find it again under **Plugins**. It needs no capability, keeps
  nothing while the history is off, and refuses texts over
  `PLUGIN_HISTORY_TEXT_MAX_CHARS`. Text a plugin action takes from the action
  menu is recorded this way automatically.
- **Clean up.** Use `ctx.onDispose` for timers and subscriptions and watch
  `ctx.signal`: a plugin is stopped when it is disabled, updated or removed.
- **Icons** are `mdi:*` names; they are bundled into the package, nothing is
  loaded from the network.

Build with `tsc` followed by `tyco-plugin-build` (from `@tyco/plugin-build`).
The build writes `dist/plugin.tyco-plugin`, the file to install. Everything
must be bundled into one module: extra chunks, external imports and separate
CSS files are refused. The plugins in `packages/plugin-*` are working examples.

An operation can opt in to quiet external runs with `canRunQuietly: true`.
Its `run` callback receives `isQuiet: true` for these calls. Keep quiet
operations free of UI changes, focus changes, and clipboard writes. TyCo
excludes plugins that declare editor or browser capabilities from quiet runs.

An operation may also declare optional `annotations` (`ChatToolAnnotations`:
`readOnlyHint`, `destructiveHint`, `openWorldHint`, `title`, `idempotentHint`)
used when commands built on that operation are offered as chat tools. They are
checked against the plugin's capabilities just like chat tools (a plugin with
`notes` or `browser` cannot declare `openWorldHint: false`; one with `editor`
cannot declare `readOnlyHint: true`). For third-party plugins TyCo applies
cautious defaults so their annotations never relax approval prompts,
open-world leak checks, or untrusted-content handling (see
`dev_docs/architecture.md`).

## Tools for the chat

A plugin can offer tools to the model of a profile chat with
`ctx.registerChatTools`:

```ts
ctx.registerChatTools([
  {
    id: 'word_count',
    labelKey: 'wordCount',
    description:
      'Counts the words of a text. Use it when asked how long a text is.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (input, { signal }) => ({
      ok: true,
      content: String(
        String(input.text ?? '')
          .split(/\s+/)
          .filter(Boolean).length
      ),
    }),
  },
])
```

- `description` is for the model, in English: what the tool does and when to
  use it.
- `annotations` say what the tool may do, as the tool annotations of the Model
  Context Protocol: `readOnlyHint` (it changes nothing), `destructiveHint` (a
  change it makes deletes or cannot be undone) and `openWorldHint` (it reaches
  outside TyCo's data: the network, your notes, another program). A hint you
  leave out takes the cautious default: the tool changes data, may delete and
  reaches out. A plugin with the `notes` or `browser` capability cannot declare
  `openWorldHint: false`; one with `editor` cannot declare `readOnlyHint: true`,
  since it reads and changes the text in your editor. `title` and
  `idempotentHint` are accepted as in MCP and not used yet.
- TyCo goes by the annotations only for the plugins that come with it. As MCP
  advises, those of any other plugin are not trusted: its tools are shown and
  treated with the cautious defaults, whatever they declare.
- `run` gets the input the model gave and an `AbortSignal`. It has no access to
  the profile's files: if the tool needs a file, the model passes its text in
  the input. It runs with the plugin's capabilities.

The user sees the plugin's tools, what they may do and the plugin's capabilities in
**Settings → Tools** and in each profile, and turns them on and off there. The
tools of a plugin that does not come with TyCo ask before each call unless the
user allows them.

Keep any access outside TyCo explicit: write only to the folders the user chose
in the plugin's settings, never to a path the model makes up.
