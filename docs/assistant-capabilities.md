# What TyCo can and cannot do

TyCo helps you work with text and other kinds of input. Its profiles are
personal assistants, each with its own field — a marketer, a DevOps helper, a
business advisor, a therapist — its own memory, its own folder and the projects
you connect to it. A profile can work with code, but TyCo is not a coding
agent.

The rule behind every tool is **predictability**: an assistant can do exactly
what you set up, and nothing more. It never decides on its own to reach
something new.

Profile chats, commands from the library, and web access in Ask AI are
available in development mode. In that mode, the Ask AI web switch controls
whether Ask AI can search and open web pages.

## What an assistant sees out of the box

- Its own files (**Files** of the profile; the assistant sees them as
  `workspace/`) and its memory. By default, reading the profile files and
  creating new files there are automatic, while overwriting, editing, moving
  and deleting existing files ask first. In the profile settings (or via
  **Always allow** in chat), you can also set **Profile files** to allow
  editing without asking or full access (deletions still go to the OS trash).
  What it changes in memory is shown in the steps of the answer. Once the chat
  has read a web page, a file or the output of a command or plugin, a change to
  the memory asks first: the memory shapes every chat to come, and the text it
  read could try to plant instructions there ("Allow in this chat" covers
  further memory updates in that chat).
  Every change of the memory also goes to its change journal, kept for a
  year. Rest the pointer on a profile tab to see its last five changes; each
  names its memory file, which opens from there in the profile's memory
  settings (the tab's right-click menu opens them too). The memory settings
  show the last twenty changes, filtered by a file when you pick one, and open
  the journal itself in your text editor: one file per device and month. A memory file has a size limit (5,000 characters for
  `core.md`, 16,000 for a topic); a file that grows close to it is compacted
  after the answer.
  Ask the assistant to forget something and it leaves no trace: the journal
  records only that something was forgotten, and the text is erased from it.
  Deleting a memory file in the settings erases its text from the journal as
  well, and the chat keeps no copy of the forgotten text in the assistant's
  steps. Only your own message where you asked still holds your words, until
  you delete that chat.
  The journal belongs to the memory and holds nothing the memory did not
  hold, so it has no switch of its own. For privacy, ask the assistant to
  forget, delete the memory file, or turn the memory off in the profile: the
  profile keeps its instructions, files and projects but remembers nothing.
- The projects explicitly connected to the profile. In the profile settings
  you can connect or disconnect a project and choose its access level. In a
  project chat, relative file paths start inside that project. If the project
  is removed or disconnected, the chat continues with the profile's usual
  file access. When you ask in a profile chat, the assistant can create an
  internal project in the profile's workspace. The profile can immediately
  read and write its files and asks before deleting files. By default, the
  chat asks for each creation. This tool is available only in profile chats.
  You connect external folders yourself.

  | Level                       | Read | Write | Delete |
  | --------------------------- | ---- | ----- | ------ |
  | Read only                   | yes  | no    | no     |
  | Ask before changes          | yes  | asks  | asks   |
  | Change, ask before deleting | yes  | yes   | asks   |
  | Full access                 | yes  | yes   | yes    |

  Moving a file out of a folder counts as deleting it there.

- What the file tools do with those files: they read text files, PDF and
  DOCX and write text files only; images, archives and other binary files are
  not opened. The assistant changes only a file it has read in the chat, and
  only while it has not changed since. Deleted files and folders go to the
  system trash, where you restore them; on a drive without a trash nothing is
  deleted. Hidden files are listed; `.git` folders stay out of reach, and a
  folder that holds one (a nested repository) is neither deleted nor moved.
  Folders `.gitignore` leaves out, and folders of dependencies and caches such
  as `node_modules`, are named in a listing without their content; the
  assistant opens one when it lists that folder itself.
- Files with secrets: files whose names say they may hold passwords or keys
  (`.env`, private keys, credentials and the like) are listed, but a search
  never looks inside them, and by default the assistant asks you before it
  opens or changes one, every time — "Allow in this chat" covers that one
  file only. In **Settings → Tools → Files with secrets** you can let the
  assistant treat them like other files, or keep it out of them altogether,
  and change the list of names. A link to such a file counts as the file
  itself. Files you attach to a chat are not covered: you share those
  yourself.
- Project instructions: a project, or a folder in it, may have an `AGENTS.md`
  file (or `CLAUDE.md`) of instructions for AI agents, as other agents use.
  The assistant is given it with its first file call in that folder and
  follows it there.
- The files and screenshots you attach to the conversation.
- The web (search and reading pages), unless you turn it off in the profile.
- **HTTP requests** to APIs (`http_request`): read data from a service, or
  create, change and delete something there. Not in Ask AI. The **HTTP
  requests** section of the profile settings has the usual **Off / Ask /
  Allow** switch in its header and one row for each kind of destination: the
  internet over HTTPS, the internet over plain HTTP, the local network and
  this computer. By default every row asks. **Off** turns the tool off and
  keeps the rows; a row set to **Allow** runs requests there without asking.
  When a request asks, both reads (`GET`, `HEAD`) and writes (`POST`, `PUT`,
  `PATCH`, `DELETE`) can be allowed once, for this chat, or always for that
  origin (`scheme://host[:port]`) in this profile — writes are grouped as one
  write level per origin rather than per HTTP method. You can review and
  revoke remembered origins in the profile's HTTP settings. The local network,
  this computer, and remembered local origins are stored per device.
  Link-local and cloud metadata addresses are never reached. Nothing is sent
  before you allow a request, not even a lookup of its address. Stopping the
  answer stops a request that has not been sent yet.
- Keys and tokens for those requests: create a **secret variable** in
  Settings → Variables, then tick it in the profile's HTTP settings. A
  profile gets no secret variable until you tick it, and sees only the names
  of the ticked ones; they are not bound to addresses ahead of time. The assistant
  writes a variable into a header (e.g. `Authorization: Bearer
{{var:API_KEY}}`) and TyCo puts the value in; the assistant never sees the
  value. The first time a secret is sent to an origin, TyCo always asks on an
  approval card showing the origin and variable name — even if that network
  row is set to **Allow**. Choosing **Allow in this chat** or **Always allow**
  binds that secret to that specific origin (including its `https://` or
  `http://` scheme), while sending the same secret to any other origin asks
  again. Plain HTTP (`http://`) with a secret is controlled by the network
  rows and shows an unencrypted-connection warning on the approval card. A
  value is sent only in a header, and values shorter than 4 characters are
  never sent. The value is hidden in what comes back, but a service could echo
  it in another form, so allow such requests only to services you trust.
- Today's date with the day of the week, your time zone and the name of your
  system (for example `Linux (Fedora Linux 44)` or `Windows 11`). Every
  assistant gets these — Ask AI, profiles and AI commands — with no setting.
  The time of day is not included.
- The **System** tool: the exact time, the processor architecture and, on
  Linux, the window system and the desktop. A profile has it unless you switch
  it off or make it ask; an AI command gets it only when you add it to its
  list; Ask AI does not have it. It never tells your user name, the name of
  the computer, your folders or your network.

Nothing else. To give an assistant a folder on your computer, add it to the
workspace as an external project; there is no other way. The file tools cannot
reach or search the rest of the computer. For a task on other files, make a
command that does that specific thing with those files or folders, and let
the assistant run it.

## What plugins and commands add

A plugin or a command you wrote can do more than the built-in tools — a script
may touch any file you can. That is your choice: you install the plugin, grant
its capabilities and write the command. TyCo shows where each tool comes from
and what the plugin may do, and by default asks before such a tool runs. In the
profile settings you choose for each group of tools whether it is off, asks
first or runs without asking. Every command with a description for the AI is
available to a profile, new ones too — except profile AI commands belonging to
other profiles, which are excluded by default — unless you switch the profile
to the commands you select (where you can also explicitly pick another
profile's command to delegate to it). Operations that paste, copy to the
clipboard, or open a chat are unavailable as model tools in every run.

Turning a plugin source off in Tools also hides commands that use its
operations. Updating a plugin or changing its effective configuration requires
fresh approval for its direct tools and wrapped operations.

## What TyCo never does

- No computer use: no screenshots taken by the assistant, no reading of your
  clipboard or selection, no control of windows, mouse or keyboard. Data gets
  to the assistant only when you give it: by pasting, attaching, taking a
  screenshot yourself or with a hotkey.
- Tools cannot change settings, the list of tools, profiles, commands, or
  permissions for existing projects. Nothing an assistant reads can grant
  access to existing data.
- Profile chats follow the profile’s confirmation settings. Both types of AI
  command run without asking.

## Where tools are available

| Where              | Tools                                                                    | Asks?                                                 |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| Ask AI             | the web (switch in Settings → Ask AI), your attachments                  | asks about new destinations after reading attachments |
| AI command         | only what you put on its list: commands, web, HTTP, system, plugin tools | never: everything on its list runs with full access   |
| Profile AI command | profile files, projects, read-only memory and permitted tools            | never: calls that require approval are refused        |
| A profile chat     | as set in the profile                                                    | by each tool's setting                                |

"Ask AI" is meant for quick answers and checking facts: pick a fast model for
it. It never sees your files, memory or commands.

An AI command runs on its own, often with no window and nobody to ask. Its list
of tools is your decision: every tool you add runs with full access and never
asks for confirmation, whether the command runs with a window or as a
[quiet external run](external-control.md#quiet-runs-and-scheduling). The text
the command works on — a selection from a web page or an email — can steer the
model, so add only tools you trust with that text. An AI command has no files
or memory. With HTTP on its list it still reaches nothing until you allow the
internet over HTTPS, plain HTTP, the local network or this computer in the
command's HTTP settings: a command asks nobody, so text that steers the model
could otherwise send what it reads anywhere it is allowed to. A secret variable ticked there needs the one
address its value may be sent to, and TyCo sends it nowhere else. A call
outside these settings is refused without connecting.

When one command can call another, permission applies to the settings you
approved. If a webhook moves to a new address or the command sends text to a
different model or gains access to a local network destination, add the command again in the tool picker. A profile chat
asks again for the changed command. The same step and tool-call limits apply
across an AI command and all the commands it calls.

Ordinary and profile AI commands use the default model under **Settings → LLM**
unless you choose a different one under **Advanced** in the command editor.
A command with tools needs a model that supports calling them. If the selected
model becomes unavailable, choose another model or explicitly switch back to
the default in the command editor.

A **profile AI command** runs a saved prompt with the selected profile’s
instructions (`SOUL.md`), read-only memory (when enabled on the profile and
the command), and its own explicit permissions configured in the command
editor — independent of the profile’s chat settings: a later change to the
profile never widens what the command may do. You can create one from the
profile’s settings page or the command library. It runs
from the same places as other commands, including hotkeys, voice and the CLI.

In the command editor you configure:

- **Profile files** (`workspace/`): off, read only (default), read & create,
  edit, or full access (deletions go to the OS trash). Read only is the
  default because the text a command works on can steer the model, and the
  profile's chats later read what it writes there.
- **Long-term memory**: read only, or off. Off keeps the memory out of the
  prompt, so the command can neither see nor pass it on, and makes the prompt
  shorter. A profile with its memory off gives none either way.
- **Projects**: explicit per-project access (`read`, `read & write`, or
  `full`) for projects connected to the profile.
- **Tools** and **HTTP requests**: an explicit whitelist of web, HTTP, system,
  plugin tools or other commands, plus the command's own HTTP network rows and
  origin-bound secret variables (the same model as a regular AI command).
  **From profile** adds the tools the profile runs without asking, once: it
  is a copy, not a link. HTTP requests are always set up on the command.

Choosing another profile for a command resets its access to profile files and
projects, since those were granted for the other profile's folders. The prompt,
model, tools, HTTP settings and the memory choice stay.

Because a profile AI command sees the profile's memory and the files/projects
you grant it, anyone allowed to run the command can use those permissions
through it. Calls to sensitive files set to ask are refused. A chat treats the
command itself as a tool that can send data outside TyCo.

Deleting or moving the profile leaves its commands in the library. To run an
affected command again, select an available profile in its editor.

## When an assistant asks

When a call needs your approval, the message shows where the tool comes from,
what it may do, and for a plugin its capabilities. You can allow it once, allow
it in this chat (kept when you open the chat from the history again; a new chat
starts without), always allow it in this profile, or deny it. When the model
asks for several calls at once, you can allow or deny them together. The chat header lets you revoke permissions remembered for the chat.

**Protection from leaks.** Once a profile chat has read your data — files,
memory or attachments — an assistant asks before reading a web page nobody
named in the conversation, in the profile's instructions (`SOUL.md`), or in
search results, before sending a web search to Jina, and before any tool that
acts outside TyCo, even if it is allowed. You can allow a call once, allow it
in this chat, or **Always allow** that specific destination or tool in this
profile (an explicit **Allow** for a simple tool in the profile settings
covers its leak check automatically; remembered destinations can be reviewed
and removed in the profile settings).

Accepted limits:

- The text of a web search query is not checked.
- An AI command can access its whitelisted tools, including the web. A chat
  that calls an AI command with the web on its list asks as for a tool that
  acts outside.

Settings → **Tools** lists every source of tools, what each tool may do and its
default; there you can turn a plugin off for every profile and AI command.
