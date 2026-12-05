# Dialog: a call transcript with live translation

The **Dialog** tab of the main window listens to a call in any application
(Zoom, Google Meet, Microsoft Teams and others) and shows it as a feed of
turns: the other side on the left, you on the right. What the other side says
is translated as it comes.

If you only use TyCo for typing, turn **Dialog mode** off in
**Settings → Dialog**: the tab goes away, and a running dialog stops with its
transcript saved.

## Starting and stopping

Press **Listen** during the call. The dialog keeps going when you switch tabs,
hide or minimize the window, until you press **Stop** or quit TyCo.

When stopped, pressing **Resume** continues the conversation in the same feed,
preserving previous turns. To start with a clean slate, click **New dialog**: the
previous conversation stays in the history.

While the dialog runs it holds the sound: voice input, voice commands and
listening do not record and say that the sound is busy with the dialog.

## Microphone and sound source

Use the **Microphone** button in the toolbar to turn it on or off before
starting or during a running dialog.
TyCo remembers your choice.

- **Microphone on**: your speech and the other side are recorded separately and
  transcribed as bubbles on both sides. Use it for Zoom, Meet, Teams and other calls.
- **Microphone off**: only computer audio is transcribed (e.g. video, webinar,
  podcast, or listening to a call without transcribing yourself). When turned off during
  an active dialog, TyCo releases the microphone and closes its speech recognition
  connection after collecting the final words. Computer audio continues
  recording and transcribing. If the microphone disconnects, the dialog
  continues with computer audio and turns the microphone back on by itself
  once it is available again, unless you turn it off or on yourself meanwhile.
  If the microphone hears nothing but silence, TyCo warns you: it is likely
  muted on the device or blocked in the system's privacy settings.

Computer audio includes sound sent to non-default outputs, such as a call
routed to a headset while other apps use speakers. On Linux, sound passing
through a virtual output, such as an equalizer, is taken once, from the
device it ends up on. On Windows, when process
loopback is unavailable, endpoint capture can also pick up TyCo's own sounds.

Hover over a bubble to see who spoke and when.

With speakers, TyCo lowers likely call echo in the microphone. Headphones give
the cleanest result, especially when both sides speak at once.

## Translation

The languages button in the toolbar shows the route, such as
**English → Russian**, and opens the language settings:

- **The other side speaks**: needed only with Deepgram, which is told the
  language; **Auto** lets it detect the language. The translation is told
  the language too. When it is the language you translate into, the languages
  button shows a warning and nothing is translated.
- **Translate into**: without a language only the original is shown.
- **You speak**: the language your own speech is recognized in; by default
  your primary spoken language from **Settings → Voice**.

A translated phrase shows the translation large and the original small under
it. **Translation only** inside the languages menu hides the original;
TyCo remembers the choice. While a phrase is being translated, its original
words stay dimmed in place of the translation. Your own speech is not translated, but it
helps to translate what the other side answers to. A phrase that could not be translated keeps its original text and offers
**Try again** when a translation model is available. TyCo translates two phrases at
once, so one slow answer does not hold back the next. If translations still
fall behind, TyCo prioritizes newer speech and marks skipped phrases so you
can retry them.
When you switch to another dialog or quit, TyCo gives the current translations
up to 15 more seconds to finish. Unfinished phrases keep their original text
and can be retried from the saved transcript. The last words heard before the
connection of speech recognition broke or the dialog stopped are kept and
translated too, marked as unfinished. When the other side speaks the language
you translate into, the phrase is shown as it was said.

If the network goes away, speech recognition reconnects by itself however long
it takes; when it keeps failing for a while, TyCo says so and goes on trying.
Only an error no retry fixes, such as a rejected key, ends a side of the dialog.
A notice above the dialog can be closed with its **×** button.

Stop listening or recording before changing the languages. If you select a
different translation language and start listening again, TyCo starts a new
dialog. The previous conversation stays in history with its original language.

An AI model translates the dialog: it sees the phrases said before, so short
pieces of speech come out right, and it follows the glossary of the translation
settings. Pick the model under **Settings → LLM → Dialog translation** or
**Settings → Dialog**, where you can also add your own instructions, such as
a conversational tone. A fast model keeps up better. Without a model the
languages button shows a warning and nothing is translated.

## Subtitles

The compact mode button (picture in picture) becomes available once recording
or listening has started. It shows the latest words of the other side in a narrow strip over
all windows and minimizes the main window. **Expand** closes the strip and
brings the main window back.

On Linux desktops that support it (KDE Plasma, Sway, Hyprland and others on
Wayland), the strip stays at the bottom of the screen and clicks pass through
it to the call, except on its buttons. Elsewhere, drag it to move it and drag
its lower right corner to resize it; TyCo remembers where it was.

## Selecting turns and exporting

You can select individual turns at any time — including while a call is running — without interrupting speech recognition or recording:

- **Marquee selection**: drag from the empty space outside the bubbles to draw a selection rectangle. Dragging along one side selects only that speaker's turns; dragging across both sides selects both. Hold **Shift** while dragging to add to the current selection, or **Ctrl** / **Cmd** to toggle turns. Dragging inside a bubble still selects text normally.
- **Clicks and context menu**: **Ctrl/Cmd + click** toggles a single turn, **Shift + click** selects a range from the anchor turn, and **right-click** opens a menu to select, extend a range, or copy a turn (or its translation).
- **Selection toolbar**: once turns are selected, a toolbar lets you copy them (**Ctrl/Cmd + C** also copies when no text is highlighted), attach them to the current chat, or send them to the action menu. You can filter out your own turns (**Include me**) or prefer translations (**Use translation**). Any untranslated part of a selected
  turn is included in its original language. Press **Escape** or click empty space to clear the selection.

The **⋯** menu of each entry in the **History** panel holds the full transcript. **Copy the transcript**
puts it on the clipboard with who said what and when; **Send to the action
menu** opens the action menu with the transcript as the selected text, e.g.
to summarize it with a transformation:

```
[14:03:12] Other side: Can we move the release to next week?
           Translation: Мы можем сдвинуть релиз на следующую неделю?
[14:03:18] Me: Да, если успеем с тестами
```

## History

Dialog has its own history, independent of the editor history. Click **History**
in the toolbar to browse, search, rename, delete (with **Undo**), or reopen past
conversations right inside the **Dialog** tab, with their original bubbles,
translations, session breaks, and inline audio players.

With dialog history kept on disk (**Settings → History → Dialog history**), each
conversation is saved as its own file in `dialogs/<dialog-id>.json` of the data
folder. It is saved every few seconds while the conversation goes on, and when
you stop, resume, hide the window or quit TyCo, so a crash loses little. Words
still being recognized are not saved. A conversation in which nothing was
recognized leaves no entry, unless it was recorded: then the entry is there from
the start, so the recording can always be found. Dialogs are kept according to
the dialog retention period in **Settings → History** and are deleted together
with their recordings.

With **While TyCo is running**, new conversations are kept until you quit TyCo,
however it quits: their text in memory, their recordings in a temporary folder
that is removed at quit (in memory on Linux, on the disk on Windows). Conversations saved before stay on disk and are listed as well.
Changing the setting never deletes a saved dialog. If you resume a saved dialog
in this mode, the new speech stays in memory and its previous transcript stays
on disk. **Delete all** in the settings clears the history after confirmation.
Deleting the current dialog or clearing the history stops the session first.

## Recording the call

Next to **Listen** (or **Resume**), the **Record** toggle button turns audio recording on or off:
the conversation is transcribed as usual and its sound is also saved to an audio file.
**Listen** starts listening with or without recording, depending on whether the **Record**
toggle is enabled. While a session is paused, the toggle remains in the state it was in, so
**Resume** continues with that setting (and you can toggle recording before resuming).
The first time you turn on recording, TyCo shows a prompt reminding you to tell the other person
before you record a conversation with them; **Got it** dismisses the reminder. Recording follows the dialog history
on (**Settings → History**): a recording belongs to its dialog and is kept as long
as it is. Changing that setting stops a recording that runs; the dialog goes
on listening without it.

While recording, the toolbar shows a red dot with the time
recorded, and the system tray icon displays a recording indicator badge. The file is an Opus audio file (`.opus`) that any modern player
opens. The microphone channel contains silence while the microphone is off.
Two settings in **Settings → Dialog** decide how it sounds:

- **Mix down to mono** (off by default): your voice and the other
  side are in one channel, so both are heard in both ears. Off, your voice
  is the left channel and the other side the right one.
- **Record processed audio** (on by default): the echo of
  the speakers in your microphone is lowered, each side is brought to a
  similar loudness, so a call played quietly is not lost next to your voice,
  and loud peaks are limited.
  When TyCo takes your voice for that echo, it is quiet in the recording
  too. Off, the sound is kept as captured, echo included: with speakers
  instead of headphones the other side is then heard twice, a little apart.

Either way the sound is recorded at the quality speech recognition uses,
which is enough for voices but not for music. The settings apply to the
next recording. The file is written as the call
goes, so after a crash it plays up to the last second or so.

Recordings are kept with the dialog history, each dialog in its own folder under
`dialogs/recordings/<dialog-id>/` of the TyCo data folder.
A file is named by the time it started and a short code, e.g.
`2026-11-20 14-03-05 a1b2c3.opus`; do not rename it, or its dialog loses it.
When you view a conversation in **Dialog**, each recorded segment shows an
inline player with a seek bar and a speed selector (1×, 1.5×, 2×) (or "file not found" when the file is not
there, e.g. not synchronized yet); the **⋯** menu in **History** has a button to open that dialog's recordings folder. One recording plays at a time, and none while
TyCo records sound (a dialog, listening or voice input), so that it does not go
into what is recorded. A recording still being written plays once the
conversation stops. A recording folder goes with its dialog: when you delete the
dialog (after the few seconds in which **Undo** brings it back), clear dialog
history, or when dialog retention drops it. If the disk falls behind for a
moment, the missed sound is replaced by silence of the same length, so the file
keeps the time of the call. If the disk stays behind for more than a minute or
the file cannot be written, the recording stops, the transcript goes on, and the
dialog marks the recording as incomplete. If speech recognition stops, the
audio file keeps recording until you stop the dialog. A conversation stopped before it
started leaves no file.

If dialog history cannot keep the entry (it could not be saved, or dialog
history is no longer saved to disk), TyCo says so: a recording folder no dialog
names is deleted after 7 days, so move the files out of `dialogs/recordings` to
keep them. The data folder cannot be moved while a dialog runs; moving it from
the settings stops the dialog first.

Recordings move and synchronize with the data folder. To keep them on another
disk, or out of a synchronization, see `docs/data-folder.md`. Calls started
from the command line or D-Bus are never recorded.

Speech recognition uses the provider of the transcription settings; see
`dev_docs/architecture.md` for how the sound is captured and recorded.
