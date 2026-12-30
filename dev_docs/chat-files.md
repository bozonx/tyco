# Conversation files

Who owns the files of a conversation, where they live and when they go, shared
by images and attachment originals. How the webview holds images is described
in `src-tauri/src/commands/chat_images.rs`.

## Entities

- **Conversation environment**: `general` ("Ask AI", no profile) or
  `profile(<id>)`. It decides the chat folder, the history policy and what the
  tools reach. Code that only needs to tell them apart keeps using
  `profileId: string | null`; the environment is explicit at the storage and
  tool boundaries (`ChatScope` in Rust).
- **Conversation files**: what the user attached to messages of one
  conversation: normalized images (`ChatMessage.images`) and the originals of
  attached documents (`ChatAttachment.file`). They follow the history of the
  conversation.
- **Profile materials**: the profile files, projects and `memory/` of a
  profile. They are permanent and never touched by chat history cleanup.
- **Profile files**: the profile's own folder. The UI calls it **Files**; the
  model and the disk name it `workspace/` (see the terms in `architecture.md`).
  It is not the AI workspace, the folder that holds the profile.

## Boundaries

| Place         | Holds                                                             | Lives                         | Written by                             |
| ------------- | ----------------------------------------------------------------- | ----------------------------- | -------------------------------------- |
| Chat          | Attachments and images of messages; answers are text, not files   | With the history of a chat    | The user (attach)                      |
| Profile files | What the user asks to save, keep, download or create; agent notes | Permanent, every chat sees it | The agent; "Copy to the profile files" |
| Project       | The user's own work                                               | Permanent                     | The user; the agent for its tasks      |

- A file that belongs to the user's work on a project goes in that project,
  also when the task only implies it ("add a test", "next to the README").
- Any other request to save or create a file without a place, and what the
  agent keeps for later chats, means the profile files (`workspace/`). Any text
  format may be written there, code included. When a file could go either way
  and it matters, the agent asks; otherwise it picks the profile files.
- The agent cannot write into a chat: `attachments/` is read-only, and a copy
  goes to the profile files.
- A project never gets notes, scratch or helper files of the agent, even
  during a task about it.
- There is no UI for the profile files: the user opens the folder in a file
  manager.

The model learns these rules from `formatFileRoots`
(`lib/chat-tools/file-tool-format.ts`). The chat marks every file tool call
with the place of its paths (`lib/chat-tools/file-location.ts`,
`ChatToolCall.vue`): chat file, profile files or the project's name.

## Paths

```
user-data/chats/                      general conversations
├── <chat-id>.json
├── images/<sha256>.webp
└── attachments/<sha256>

ai-vault/profiles/<profile-id>/
├── chats/                            same layout as above
├── workspace/                        the profile files
└── memory/
```

Conversation files are content-addressed: the name is the SHA-256 of the
bytes, the chat JSON keeps only references (`{ id, size }` plus the name and
media type of the attachment). Each history has its own folder, so files move
with the AI workspace, and clearing the general history cannot reach a profile.
Orphan records stay in `index/orphan-images.json` of the state folder, keyed by
the folder of each history.

## Ownership and lifetime

One session store in Rust (`services/chat_images.rs`) holds image and file
bytes under owners: imports, the chats shown by windows, the undo of a
deletion. The webview syncs the ids its conversation shows, images and files
alike (`sync_chat_images`).

| Event              | What happens                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Attach             | The original goes to session memory under an import owner, whatever the tools of the profile allow (`store_chat_file`).              |
| Draft, history off | Bytes stay in memory only, while a window holds them.                                                                                |
| Save               | Referenced files are written once to the folder of the history.                                                                      |
| Branch             | The branch copies references; the bytes are shared.                                                                                  |
| Delete chat        | The JSON goes, and so do the files no other chat of its history refers to. Undo holds the bytes in memory and writes them back.      |
| Edit               | A saved version that no longer refers to a file removes it, unless another chat of the history does.                                 |
| Retention, clear   | Expired chats go with their files, as on deletion; `clear` removes the whole history folder, images and attachments included.        |
| Orphan collection  | A safety net for files no deletion accounted for: removed after seven days without a reference (a sync tool may bring a file early). |
| Copy to profile    | A copy goes to the profile files and is permanent from then on (`save_chat_file_to_profile_files`).                                  |
| Export             | The user saves a copy wherever they choose.                                                                                          |

A profile chat can store a workspace-local `projectId`. While that project
exists and the profile is connected to it, the prompt names the project and
its `projects/<id>/` path. The file tools resolve bare paths against that
root before approval and execution. Explicit `workspace/`, `attachments/`
and `projects/<id>/` paths keep their meaning. When the project is deleted
or disconnected, the chat retains its link and shows it as unavailable.
Subsequent turns use ordinary profile chat paths and instructions.
Moving the profile to a different workspace clears the chat's project link and
project-scoped approvals. Project ids in the destination refer to its own projects.

## Tools

The file tools get their roots from the conversation, resolved in Rust
(`ConversationFiles`). The webview names where the call comes from
(`ToolCallContext`), ids and model paths, never absolute paths.

- general: `attachments/` of the conversation, read-only;
- profile: `attachments/`, plus the profile files (`workspace/`: controlled by
  `AiProfile.profileFilesAccess` — `readAndCreate` by default, where reading
  and creating new files with `createOnly` run freely and overwriting,
  editing, moving and deleting ask; `write` allows overwriting and editing
  without asking while moving and deleting still ask; `full` allows all
  operations without asking, with deletions still going to the OS trash; in
  chat, "Always allow" can raise `profileFilesAccess`) and projects explicitly
  connected to that profile by its `read`, `write` and `delete` permissions.
  A profile
  has no switch for the file tools: only the catalog switches one off
  everywhere;
- AI command: no files at all;
- profile AI command (`profileCommand`): empty attachments and no chat id.
  File access is configured explicitly on the command rather than inherited
  from the profile's chat permissions: `profileFilesAccess` (`none`, `read`,
  `write`, `full`) controls `workspace/`. The default is `read`. The legacy
  `readAndCreate` setting still allows reading and `createOnly` writes for
  existing commands. `write` allows reading, creating, overwriting and
  editing. `full` also allows moving and deleting to the OS trash.
  The command's
  `projectPermissions` (`Record<projectId, 'read' | 'write' | 'full'>`)
  explicitly grants access to projects that are still connected to the
  profile. The grant is capped by the profile's current project permissions.
  The Rust boundary (`ConversationFiles::for_profile_command`)
  enforces these rules and turns sensitive-file `ask` into `deny`. Command
  `tools` never change file permissions;
- memory stays a separate capability of a profile.

A root is resolved to its canonical folder, so the folder of an external
project may itself be a link. Inside a root, a link that leads elsewhere in
the same root is followed: reading and writing go to what it leads to,
`list_dir` shows it as that file or folder, and a search reads a linked file
but does not enter a linked folder, which it walks where it lies. A link that
leads out of the root or nowhere is refused by every tool and left out of
lists and searches. Deleting or moving a link acts on the link itself; a move
across filesystems copies a file or a whole folder (links as they are) and
removes the source only once the copy is in place. A folder that holds a
`.git` anywhere below it (a nested repository, a submodule) is neither
deleted nor moved (`scoped_io::ensure_no_repository`).

An existing name is checked as the disk keeps it (`resolve` canonicalizes
it), so another case or a Windows short name such as `GIT~1` cannot hide
`.git`, `project.json` or a file with secrets. On Windows a name ending with a
dot or a space, or holding a colon, is refused (`is_ambiguous_name`): Win32
would open `.git` for `.git.` and a stream for `a:b`.

What the tools do with a file:

- **Formats.** `read_file` reads text, and PDF and DOCX, whose text the
  webview extracts from the bytes of `read_ai_file_bytes` (PDF and DOCX
  only, behind the switch of `read_file`). A known binary format (images, media, archives, programs,
  other office files, fonts, databases: `UNSUPPORTED_EXTENSIONS` in
  `files/reader.rs`) is refused by its extension before its bytes are read;
  any other file whose first 8 KiB hold a NUL byte is refused as binary. A
  write or an edit changes text files only, and an edit needs UTF-8 (a BOM is
  kept). A content search skips the formats it cannot read.
- **Read before a change.** `ReadFile` gives the `version` of the whole file
  (SHA-256 of its bytes), and a write or an edit gives the version it wrote.
  Replacing or editing an existing file needs the `readVersion` of the
  conversation, which must still match the file: Rust refuses a change to a
  file the conversation has not read, or that changed since. The webview keeps
  the versions per chat in memory (`lib/chat-tools/file-read-versions.ts`),
  forgets those of what a call moved or deleted, and names them itself: the
  model never sees them. After a restart the model reads a file again. A page
  of a file gives the version of the whole file, so a write may replace what
  the model did not read; a write that asks shows it in the diff.
- **Edits.** `edit_file` takes a list of `{ oldText, newText, replaceAll }`,
  applied in turn to the result of the one before, all or none; the model may
  give a single change as `oldText` and `newText`.
- **Lists and searches** walk hidden files like any other and leave out what
  `.gitignore` ignores; `.git` and a project's `project.json` stay out of
  every tool, and the clutter of systems and editors (`.DS_Store`,
  `Thumbs.db`, Office lock files, swap files: `CLUTTER_FILES` in
  `file_search.rs`) is never shown. A listing gives each file its size and
  date, names the folders it does not go into — those `.gitignore` leaves out
  and the folders of dependencies and caches (`GENERATED_FOLDERS`, e.g.
  `node_modules`, left out of searches too) — with their item count, counts
  the ignored files, and still names the ignored files that may hold secrets,
  so the model does not take `.env` for missing. `includeIgnored` lists past
  `.gitignore`; listing a skipped folder by its path opens it.
- **Files with secrets.** `tools.sensitiveFiles` of the user config names
  them by name patterns (`*`, `?`, case ignored, `!` for an exception; a
  folder's name covers what it holds) and sets `ask` (the default), `allow` or
  `deny`; the defaults and the matching live in
  `packages/shared/src/sensitive-files.{json,ts}`, the Rust twin in
  `services/ai_tools/sensitive_files.rs`, and both run the cases of
  `packages/shared/fixtures/sensitive-files.json`. Attachments are never
  covered. Lists mark such entries; a content search never reads them unless
  `allow`, and with `ask` names them as not searched. `ask` is the webview's:
  a call naming such a path asks whatever the project allows, with a notice,
  is allowed in a session for that path only and offers no "always allow".
  `deny` is Rust's: `resolve` refuses the path, a link to it too. A link
  counts as what it leads to: lists mark it, a search does not read it, and
  with `ask` Rust refuses a link whose own name is not sensitive, naming the
  file it leads to, so that the model calls that path and the webview asks.
- **Project instructions.** A root names the `AGENTS.md` (else `CLAUDE.md`)
  at the top of its project (`AiFileRoot.instructionFile`). File tools read
  instructions from the top down to the folders they reach, capped at 12,000
  characters and sized to the result budget
  (`lib/chat-tools/project-instructions.ts`). A read includes them with its
  output. A mutation that finds new instructions returns them and waits for
  the model to make a new call. Parallel mutations from the same model step
  cannot use instructions the model has yet to receive.
- **Untrusted content.** What files hold may be written by somebody else (a
  downloaded document, a cloned repository), so `read_file` and
  `search_files` are `givesUntrustedContent`, and a call that brings project
  instructions notes them through `noteUntrustedContent`: from then on a
  change of the memory asks (`architecture.md`, "Tool sources and
  permissions"). A restored chat counts the earlier results of the first two;
  instructions come again with the first call after a restart.
- **Deleting** moves to the system trash (`trash` crate: the freedesktop
  trash on Linux, the Shell on Windows), which only takes a path. Right before
  it, the path's parent is checked to be still the folder validated through
  the pinned root handle (`Resolved::ensure_ambient_path`), so a folder
  replaced by a link meanwhile is refused. Where a drive has no trash the call
  fails; nothing is ever deleted for good.

`attachments/<name>` names an attachment by its file name; equal names get
` (2)`, ` (3)` in the order they were attached. The webview sends the list of
`{ name, id }` of its conversation, Rust validates the names and reads the
bytes from the session store or the history folder of that environment.

A chat kept "While TyCo is running" writes its images and originals into the
folder of the run instead (`storage::session_files`), which every read falls
back to; see `config-storage.md`.

## Quick request

Ordinary chats checkpoint the question when a turn starts, then checkpoint a
streaming answer every five seconds while new content arrives. A checkpoint
carries `interrupted` on the answer, or on the question while no answer has
arrived. The final save records the stopped or failed status on whichever
message holds the turn's outcome.

The quick request owns one conversation session: its chat id, files and tool
permissions. Opening it in the full chat hands over the same chat id with its
messages and file references.

A quick request is a chat with another face: `quick-ai-request-model.ts` runs
its turns on the parts of the main chat (`createChatState`,
`createChatGenerationModel`, `createChatPersistenceQueue`,
`createChatTitleController`), so the context budget, errors, stopping, saving
and titles behave the same. `quick-ai-request-runtime.ts` wires it to the
desktop; a turn of a profile takes its tools, temperature and output limit from
`profileTurnOptions`, as the main chat does. Only the feed of turns is its own:
a view of the chat messages that shows each answer with the steps of the main
chat (markdown, tool calls with their approvals, reply blocks). It is stored
with `isQuickRequest` once answered, unless `isQuickRequestSavingEnabled` of its
scope is off; with it off, no title is generated (the request moves to the main
chat with its draft title) and the recent questions of stored quick requests
are not offered either; a question
that got no answer is not stored and gives way to the next one. Moving it to
the main chat goes through `open_transferred_chat` for text and screenshots
alike: the main chat starts it with the same id and saves it without the flag,
as an ordinary chat. The answers inserted or copied from it are kept in the
editor history with the `quickAiRequest` origin.

## Conversation instructions

Chat, quick requests and AI commands share the assistant role and guidance for
source material and tool results. Each adds its own task contract. Commands
process input and return the requested result. Chat and quick requests identify
their environment so user rules can distinguish them. Tool-specific instructions
come from the providers of the tools offered for that turn.
Without a profile, both environments use the user instructions stored in
`llm.tasks.chat.rule`. With a profile, both use its SOUL.md and memory instead;
the general user instructions do not apply. Users can put environment-specific
requirements in either instruction source. The request recalls the model picked
in its window and falls back to the active “Ask AI” chat model.
