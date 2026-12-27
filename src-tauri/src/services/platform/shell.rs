//! The shell that runs user commands: `/bin/sh` on Linux, zsh on macOS and
//! PowerShell on Windows, with quoting rules to match.

pub use super::process::kill_tree;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The environment variable that carries the text into a command, see
/// [`substitute`].
pub const TEXT_ENV: &str = "TYCO_TEXT";

/// The environment variable that carries the selection context into a command.
pub const SELECTION_ENV: &str = "TYCO_SELECTION";

/// A command that runs `script` in the platform shell, in a process group of
/// its own, so that [`kill_tree`] stops whatever the script started.
pub fn command(script: &str) -> Command {
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
        crate::services::platform::process::hide_console_window(&mut command);
        command
    }

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::process::CommandExt;
        let mut command = Command::new("/bin/zsh");
        command.args(["-c", script]).process_group(0);
        command
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        use std::os::unix::process::CommandExt;
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]).process_group(0);
        command
    }
}

/// Lets a [`command`] outlive Tyco and be no part of it, e.g. a GUI app a
/// launcher starts. On Unix its own process group, which [`command`] gives it
/// already, keeps it out of Tyco's signals; on Windows it also gets a process
/// group of its own, so that console control events of Tyco do not reach it.
pub fn detach(command: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = command;
    }
}

/// A command that runs `script` with every `placeholder` standing for `text`,
/// see [`substitute`].
#[cfg(test)]
pub fn command_with_text(script: &str, placeholder: &str, text: &str) -> Command {
    let mut command = command(&substitute(script, placeholder, text));
    command.env(TEXT_ENV, text);
    command
}

/// `text` as a single literal argument of the platform shell.
pub fn quote(text: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("'{}'", escape_powershell_single(text))
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

/// A shell expression that runs the script file at `path`.
pub fn script_invocation(path: &str) -> String {
    if cfg!(target_os = "windows") {
        // a quoted string alone is a value in PowerShell, `&` runs it
        format!("& {}", quote(path))
    } else {
        quote(path)
    }
}

/// `path` with a leading `~` standing for `home`: `~`, `~/…`, and `~\…` on
/// Windows. `None` when it starts with one but the home directory is not
/// known; any other path is returned as it is.
pub fn expand_home(path: &str, home: Option<&Path>) -> Option<PathBuf> {
    let rest = if path == "~" {
        Some("")
    } else {
        path.strip_prefix("~/")
            .or_else(|| path.strip_prefix("~\\").filter(|_| cfg!(windows)))
    };
    match rest {
        None => Some(PathBuf::from(path)),
        Some("") => home.map(Path::to_path_buf),
        Some(rest) => home.map(|home| home.join(rest)),
    }
}

pub fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(target_os = "windows") {
        "USERPROFILE"
    } else {
        "HOME"
    };
    std::env::var_os(var)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum QuoteContext {
    Bare,
    SingleQuoted,
    DoubleQuoted,
}

/// Replaces every `placeholder` in `script` with a reference to [`TEXT_ENV`],
/// written for the quotes the placeholder stands in: `{{TEXT}}`, `"{{TEXT}}"`
/// and `'{{TEXT}}'` all give the text as it is. The text itself never becomes
/// part of the script, so nothing the parser here does not follow (a here
/// document, a comment, a command substitution) can make the shell run it.
/// Only a PowerShell single-quoted string, which expands nothing, gets the
/// text escaped in place. The command must have `TEXT_ENV` set, see
/// [`command_with_text`].
#[cfg(test)]
pub fn substitute(script: &str, placeholder: &str, text: &str) -> String {
    substitute_all(
        script,
        &[Placeholder {
            token: placeholder,
            env: TEXT_ENV,
            value: text,
        }],
    )
}

/// A placeholder of a script and the environment variable that carries its
/// value into the command, see [`substitute_all`].
pub struct Placeholder<'a> {
    pub token: &'a str,
    pub env: &'a str,
    pub value: &'a str,
}

/// Replaces every placeholder in `script` with a reference to its
/// environment variable, as [`substitute`] does for the text. The script is
/// read once, so a value never becomes a placeholder of its own. The command
/// must have each variable set.
pub fn substitute_all(script: &str, placeholders: &[Placeholder]) -> String {
    substitute_for(script, placeholders, cfg!(target_os = "windows"))
}

/// Whether PowerShell takes `c` for a single quote: it treats the typographic
/// ones as the ASCII one, so a string opened by one is closed by any other.
fn is_powershell_single_quote(c: char) -> bool {
    matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}')
}

/// Whether PowerShell takes `c` for a double quote, see
/// [`is_powershell_single_quote`].
fn is_powershell_double_quote(c: char) -> bool {
    matches!(c, '"' | '\u{201C}' | '\u{201D}' | '\u{201E}')
}

/// A command substitution the scan is inside of.
struct SubstitutionLevel {
    /// The quoting it started in, back in force once it closes
    outer: QuoteContext,
    /// Parentheses opened inside it and not closed yet
    depth: usize,
    is_backtick: bool,
}

fn substitute_for(script: &str, placeholders: &[Placeholder], windows: bool) -> String {
    let is_single = |c: char| {
        if windows {
            is_powershell_single_quote(c)
        } else {
            c == '\''
        }
    };
    let is_double = |c: char| {
        if windows {
            is_powershell_double_quote(c)
        } else {
            c == '"'
        }
    };
    let escape = if windows { '`' } else { '\\' };
    let mut result = String::with_capacity(script.len() + 16);
    let mut context = QuoteContext::Bare;
    // the command substitutions `$(...)` and `` `...` `` open, each with its
    // own quoting, inside the context they started in
    let mut levels: Vec<SubstitutionLevel> = Vec::new();
    let mut rest = script;
    let mut prev_char: Option<char> = None;

    while !rest.is_empty() {
        if context == QuoteContext::Bare {
            // PowerShell block comments `<# ... #>`
            if windows && rest.starts_with("<#") {
                if let Some(end) = rest[2..].find("#>") {
                    let take = 2 + end + 2;
                    result.push_str(&rest[..take]);
                    rest = &rest[take..];
                    prev_char = Some('>');
                    continue;
                }
                result.push_str(rest);
                break;
            }
            // Line comments `# ...` at token start (start of script, after whitespace or shell separator)
            let is_comment_start = rest.starts_with('#')
                && prev_char.is_none_or(|p| {
                    p.is_whitespace() || matches!(p, ';' | '&' | '|' | '(' | ')' | '\n' | '\r')
                });
            if is_comment_start {
                if let Some(newline) = rest.find('\n') {
                    let take = newline + 1;
                    result.push_str(&rest[..take]);
                    rest = &rest[take..];
                    prev_char = Some('\n');
                    continue;
                }
                result.push_str(rest);
                break;
            }
        }

        if let Some(placeholder) = placeholders.iter().find(|placeholder| {
            !placeholder.token.is_empty() && rest.starts_with(placeholder.token)
        }) {
            result.push_str(&reference(
                context,
                placeholder.env,
                placeholder.value,
                windows,
            ));
            prev_char = placeholder.token.chars().last();
            rest = &rest[placeholder.token.len()..];
            continue;
        }

        let mut chars = rest.chars();
        let Some(c) = chars.next() else { break };
        result.push(c);
        prev_char = Some(c);
        rest = chars.as_str();
        let next = rest.chars().next();

        if matches!(context, QuoteContext::Bare | QuoteContext::DoubleQuoted) {
            if c == '$' && next == Some('(') {
                result.push('(');
                rest = &rest[1..];
                levels.push(SubstitutionLevel {
                    outer: context,
                    depth: 0,
                    is_backtick: false,
                });
                context = QuoteContext::Bare;
                continue;
            }
            if !windows && c == '`' {
                if context == QuoteContext::Bare
                    && levels.last().is_some_and(|level| level.is_backtick)
                {
                    context = levels.pop().map_or(QuoteContext::Bare, |level| level.outer);
                } else {
                    levels.push(SubstitutionLevel {
                        outer: context,
                        depth: 0,
                        is_backtick: true,
                    });
                    context = QuoteContext::Bare;
                }
                continue;
            }
            if context == QuoteContext::Bare {
                if let Some(level) = levels.last_mut().filter(|level| !level.is_backtick) {
                    if c == '(' {
                        level.depth += 1;
                        continue;
                    }
                    if c == ')' {
                        if level.depth > 0 {
                            level.depth -= 1;
                        } else {
                            context = levels.pop().map_or(QuoteContext::Bare, |level| level.outer);
                        }
                        continue;
                    }
                }
            }
        }

        match context {
            QuoteContext::Bare | QuoteContext::DoubleQuoted if c == escape => {
                // the escaped character is taken as it is
                if let Some(next) = next {
                    result.push(next);
                    rest = &rest[next.len_utf8()..];
                }
            }
            QuoteContext::Bare if is_single(c) => context = QuoteContext::SingleQuoted,
            QuoteContext::Bare if is_double(c) => context = QuoteContext::DoubleQuoted,
            // PowerShell takes two quotes in a row inside a string for one
            QuoteContext::SingleQuoted
                if windows && is_single(c) && next.is_some_and(is_single) =>
            {
                let next = next.unwrap_or_default();
                result.push(next);
                rest = &rest[next.len_utf8()..];
            }
            QuoteContext::DoubleQuoted
                if windows && is_double(c) && next.is_some_and(is_double) =>
            {
                let next = next.unwrap_or_default();
                result.push(next);
                rest = &rest[next.len_utf8()..];
            }
            QuoteContext::SingleQuoted if is_single(c) => context = QuoteContext::Bare,
            QuoteContext::DoubleQuoted if is_double(c) => context = QuoteContext::Bare,
            _ => {}
        }
    }

    result
}

/// What stands for the text in `context`. The braces keep a character right
/// after the placeholder out of the variable name.
fn reference(context: QuoteContext, env: &str, text: &str, windows: bool) -> String {
    match (context, windows) {
        (QuoteContext::Bare, false) => format!("\"${{{env}}}\""),
        // close the quotes, add the variable quoted on its own, reopen them
        (QuoteContext::SingleQuoted, false) => format!("'\"${{{env}}}\"'"),
        (QuoteContext::DoubleQuoted, false) => format!("${{{env}}}"),
        (QuoteContext::Bare | QuoteContext::DoubleQuoted, true) => format!("${{env:{env}}}"),
        // a single-quoted string cannot hold a variable, and expands nothing
        (QuoteContext::SingleQuoted, true) => escape_powershell_single(text),
    }
}

fn escape_powershell_single(text: &str) -> String {
    // PowerShell also treats typographic single quotes as quotes
    text.chars()
        .flat_map(|c| {
            if is_powershell_single_quote(c) {
                vec![c, c]
            } else {
                vec![c]
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leading_tilde_stands_for_the_home_directory() {
        let home = Path::new("/home/user");
        assert_eq!(expand_home("~", Some(home)), Some(home.to_path_buf()));
        assert_eq!(expand_home("~/notes", Some(home)), Some(home.join("notes")));
        assert_eq!(
            expand_home("/srv/~/x", Some(home)),
            Some(PathBuf::from("/srv/~/x"))
        );
        assert_eq!(expand_home("~user/x", None), Some(PathBuf::from("~user/x")));
        assert_eq!(expand_home("~/notes", None), None);
        assert_eq!(
            expand_home("~\\notes", Some(home)).is_some_and(|path| path.starts_with(home)),
            cfg!(windows)
        );
    }

    const PLACEHOLDER: &str = "{{TEXT}}";

    /// `substitute_for` with the text as the one placeholder.
    fn substitute_text(script: &str, placeholder: &str, text: &str, windows: bool) -> String {
        substitute_for(
            script,
            &[Placeholder {
                token: placeholder,
                env: TEXT_ENV,
                value: text,
            }],
            windows,
        )
    }
    #[test]
    fn a_command_substitution_has_quoting_of_its_own() {
        assert_eq!(
            substitute_text("echo \"$(echo '{{TEXT}}')\"", PLACEHOLDER, "x", false),
            "echo \"$(echo ''\"${TYCO_TEXT}\"'')\""
        );
        assert_eq!(
            substitute_text(
                "echo \"`echo '{{TEXT}}'`\" {{TEXT}}",
                PLACEHOLDER,
                "x",
                false
            ),
            "echo \"`echo ''\"${TYCO_TEXT}\"''`\" \"${TYCO_TEXT}\""
        );
        assert_eq!(
            substitute_text("echo $((1 + (2))) '{{TEXT}}'", PLACEHOLDER, "x", false),
            "echo $((1 + (2))) ''\"${TYCO_TEXT}\"''"
        );
    }

    const NASTY: &str = "it's \"quoted\" $HOME `id` \\ ; exit 3 ‘’“”";

    /// Runs `template` with `text` in place of the placeholders.
    fn run(template: &str, text: &str) -> String {
        let script = substitute(template, PLACEHOLDER, text);
        let output = command_with_text(template, PLACEHOLDER, text)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{script}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    #[cfg(not(target_os = "windows"))]
    fn print(argument: &str) -> String {
        format!("printf %s {argument}")
    }

    #[cfg(target_os = "windows")]
    fn print(argument: &str) -> String {
        format!("[Console]::Out.Write({argument})")
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn quotes_for_posix_shells() {
        assert_eq!(quote("don't"), r"'don'\''t'");
        assert_eq!(script_invocation("/a b/x.sh"), "'/a b/x.sh'");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn quotes_for_powershell() {
        assert_eq!(quote("don't"), "'don''t'");
        assert_eq!(script_invocation(r"C:\a b\x.ps1"), r"& 'C:\a b\x.ps1'");
    }

    #[test]
    fn integration_substitutes_a_bare_placeholder() {
        assert_eq!(run(&print(PLACEHOLDER), NASTY), NASTY);
    }

    #[test]
    fn integration_substitutes_a_placeholder_in_double_quotes() {
        assert_eq!(run(&print("\"<{{TEXT}}>\""), NASTY), format!("<{NASTY}>"));
    }

    #[test]
    fn integration_substitutes_a_placeholder_in_single_quotes() {
        assert_eq!(run(&print("'<{{TEXT}}>'"), NASTY), format!("<{NASTY}>"));
    }

    #[test]
    fn integration_substitutes_every_placeholder_once() {
        assert_eq!(
            run(&print("{{TEXT}}-{{TEXT}}"), PLACEHOLDER),
            "{{TEXT}}-{{TEXT}}"
        );
    }

    /// The parser follows quotes only: in a here document or a comment the
    /// placeholder stands outside of them, where an inlined text would run.
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn integration_a_placeholder_in_a_here_document_or_a_comment_runs_nothing() {
        let directory = crate::services::test_support::TestDir::new("shell");
        let marker = directory.join("marker");
        let text = format!("$(touch {0})`touch {0}`\ntouch {0} #", marker.display());

        run(&format!("cat <<EOF\n{PLACEHOLDER}\nEOF"), &text);
        run(&format!("true # {PLACEHOLDER}"), &text);

        assert!(!marker.exists(), "the text ran as a command");
    }

    /// PowerShell closes a string at any of its quotes: a script that mixes
    /// typographic and ASCII ones must not get the text inlined outside of a
    /// single-quoted string, where `$(...)` would run.
    #[test]
    fn powershell_typographic_quotes_keep_the_text_out_of_the_script() {
        let text = "$(calc)";
        let windows = |script: &str| substitute_text(script, PLACEHOLDER, text, true);
        // a double-quoted string around single quotes expands, so the text
        // goes by the variable
        assert_eq!(
            windows("Write-Output \u{201C}'{{TEXT}}'\u{201D}"),
            "Write-Output \u{201C}'${env:TYCO_TEXT}'\u{201D}"
        );
        // a single-quoted string closed by a typographic quote
        assert_eq!(
            windows("Write-Output 'a\u{2019} {{TEXT}}"),
            "Write-Output 'a\u{2019} ${env:TYCO_TEXT}"
        );
        // inside a typographic single-quoted string the text is escaped
        assert_eq!(
            windows("Write-Output \u{2018}{{TEXT}}\u{2019}"),
            "Write-Output \u{2018}$(calc)\u{2019}"
        );
        assert_eq!(
            substitute_text("echo \u{2018}x\u{2019}''", PLACEHOLDER, "\u{2019}", true),
            "echo \u{2018}x\u{2019}''"
        );
        assert_eq!(
            substitute_text("'a''{{TEXT}}'", PLACEHOLDER, "\u{2019}", true),
            "'a''\u{2019}\u{2019}'"
        );
    }

    #[test]
    fn posix_ignores_typographic_quotes() {
        assert_eq!(
            substitute_text("echo \u{2018}{{TEXT}}\u{2019}", PLACEHOLDER, "x", false),
            "echo \u{2018}\"${TYCO_TEXT}\"\u{2019}"
        );
    }

    #[test]
    fn keeps_a_script_without_placeholders() {
        assert_eq!(
            substitute("echo 'a' \"b\"", PLACEHOLDER, "x"),
            "echo 'a' \"b\""
        );
    }

    #[test]
    fn apostrophe_in_comment_does_not_desync_quoting() {
        let ps = "# don't touch this\nWrite-Output {{TEXT}}";
        assert_eq!(
            substitute_text(ps, PLACEHOLDER, "$(calc)", true),
            "# don't touch this\nWrite-Output ${env:TYCO_TEXT}"
        );
        let ps_block = "<# don't #>\nWrite-Output {{TEXT}}";
        assert_eq!(
            substitute_text(ps_block, PLACEHOLDER, "$(calc)", true),
            "<# don't #>\nWrite-Output ${env:TYCO_TEXT}"
        );
        let sh = "# don't touch this\necho {{TEXT}}";
        assert_eq!(
            substitute_text(sh, PLACEHOLDER, "hi", false),
            "# don't touch this\necho \"${TYCO_TEXT}\""
        );
    }
}
