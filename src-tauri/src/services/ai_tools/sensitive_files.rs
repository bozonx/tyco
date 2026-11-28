//! Files that may hold passwords or keys, by their names: `tools.sensitiveFiles`
//! of the user config, with the defaults of `sensitive-files.json`. `deny`
//! keeps the file tools out of them, here; `ask`, the default, is asked about
//! by the webview, and either way a content search leaves them out. The same
//! rules as `packages/shared/src/sensitive-files.ts`, checked by the cases of
//! `packages/shared/fixtures/sensitive-files.json`.

use std::path::Path;
use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::Value;

/// What the file tools may do with a sensitive file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SensitiveFileAccess {
    /// The webview asks the user before every call.
    #[default]
    Ask,
    Allow,
    Deny,
}

/// The rules of the user config, with the defaults for what it leaves out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SensitiveFiles {
    pub access: SensitiveFileAccess,
    patterns: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Defaults {
    default_patterns: Vec<String>,
}

fn default_patterns() -> &'static [String] {
    static PATTERNS: OnceLock<Vec<String>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        serde_json::from_str::<Defaults>(include_str!(
            "../../../../packages/shared/src/sensitive-files.json"
        ))
        .map(|defaults| defaults.default_patterns)
        .unwrap_or_default()
    })
}

impl Default for SensitiveFiles {
    fn default() -> Self {
        Self::new(SensitiveFileAccess::default(), default_patterns())
    }
}

impl SensitiveFiles {
    pub fn new(access: SensitiveFileAccess, patterns: &[String]) -> Self {
        Self {
            access,
            patterns: patterns
                .iter()
                .map(|pattern| normalize_pattern(pattern))
                .filter(|pattern| !pattern.is_empty())
                .collect(),
        }
    }

    /// The rules of `tools.sensitiveFiles` in the user config.
    pub fn from_config(config: &Value) -> Self {
        let settings = config
            .get("tools")
            .and_then(|tools| tools.get("sensitiveFiles"));
        let access = settings
            .and_then(|settings| settings.get("access"))
            .and_then(|access| SensitiveFileAccess::deserialize(access).ok())
            .unwrap_or_default();
        let patterns: Option<Vec<String>> = settings
            .and_then(|settings| settings.get("patterns"))
            .and_then(|patterns| Vec::deserialize(patterns).ok());
        Self::new(access, patterns.as_deref().unwrap_or(default_patterns()))
    }

    /// Whether a file or folder name is one the patterns name.
    pub fn is_sensitive_name(&self, name: &str) -> bool {
        let mut is_sensitive = false;
        for pattern in &self.patterns {
            if let Some(exception) = pattern.strip_prefix('!') {
                if matches_name_glob(exception, name) {
                    return false;
                }
            } else if !is_sensitive && matches_name_glob(pattern, name) {
                is_sensitive = true;
            }
        }
        is_sensitive
    }

    /// Whether a path inside a root is a sensitive file or in a sensitive
    /// folder.
    pub fn is_sensitive(&self, relative: &Path) -> bool {
        relative
            .components()
            .any(|component| self.is_sensitive_name(&component.as_os_str().to_string_lossy()))
    }

    /// Whether a model path is sensitive, its first `skip` names left out.
    #[cfg(test)]
    fn is_sensitive_path(&self, path: &str, skip: usize) -> bool {
        path.split(['/', '\\'])
            .filter(|part| !part.is_empty() && *part != ".")
            .skip(skip)
            .any(|name| self.is_sensitive_name(name))
    }

    /// Whether the content of a sensitive file stays out of a search.
    pub fn hides_content(&self) -> bool {
        self.access != SensitiveFileAccess::Allow
    }
}

/// A pattern as it is matched: trimmed, without slashes around it; empty for
/// one that cannot match a name.
fn normalize_pattern(pattern: &str) -> String {
    let trimmed = pattern.trim();
    let (is_exception, body) = match trimmed.strip_prefix('!') {
        Some(body) => (true, body.trim()),
        None => (false, trimmed),
    };
    let body = body.trim_matches(['/', '\\']);
    if body.is_empty() || body.contains(['/', '\\']) {
        return String::new();
    }
    if is_exception {
        format!("!{body}")
    } else {
        body.to_string()
    }
}

/// Whether a name matches a glob of `*` and `?`, ignoring case.
pub fn matches_name_glob(glob: &str, name: &str) -> bool {
    let pattern: Vec<char> = glob.to_lowercase().chars().collect();
    let text: Vec<char> = name.to_lowercase().chars().collect();
    let (mut p, mut t) = (0, 0);
    let mut star: Option<usize> = None;
    let mut resume = 0;
    while t < text.len() {
        if pattern.get(p) == Some(&'*') {
            star = Some(p);
            p += 1;
            resume = t;
        } else if pattern
            .get(p)
            .is_some_and(|&char| char == '?' || char == text[t])
        {
            p += 1;
            t += 1;
        } else if let Some(star) = star {
            p = star + 1;
            resume += 1;
            t = resume;
        } else {
            return false;
        }
    }
    while pattern.get(p) == Some(&'*') {
        p += 1;
    }
    p == pattern.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/shared/fixtures/sensitive-files.json"
        ))
        .unwrap()
    }

    #[test]
    fn globs_match_as_the_webview_matches_them() {
        for case in fixture()["globs"].as_array().unwrap() {
            let (glob, name) = (
                case["glob"].as_str().unwrap(),
                case["name"].as_str().unwrap(),
            );
            assert_eq!(
                matches_name_glob(glob, name),
                case["matches"].as_bool().unwrap(),
                "{glob} on {name}"
            );
        }
    }

    #[test]
    fn default_patterns_tell_sensitive_paths() {
        let rules = SensitiveFiles::default();
        for case in fixture()["paths"].as_array().unwrap() {
            let path = case["path"].as_str().unwrap();
            assert_eq!(
                rules.is_sensitive_path(path, case["skip"].as_u64().unwrap() as usize),
                case["isSensitive"].as_bool().unwrap(),
                "{path}"
            );
        }
    }

    #[test]
    fn patterns_are_normalized_as_the_webview_does() {
        for case in fixture()["normalized"].as_array().unwrap() {
            assert_eq!(
                normalize_pattern(case["pattern"].as_str().unwrap()),
                case["normalized"].as_str().unwrap()
            );
        }
    }

    #[test]
    fn the_config_overrides_the_defaults() {
        let config = json!({
            "tools": { "sensitiveFiles": { "access": "deny", "patterns": ["*.secret"] } }
        });
        let rules = SensitiveFiles::from_config(&config);
        assert_eq!(rules.access, SensitiveFileAccess::Deny);
        assert!(rules.is_sensitive_name("db.secret"));
        assert!(!rules.is_sensitive_name(".env"));

        let defaults = SensitiveFiles::from_config(&json!({ "tools": {} }));
        assert_eq!(defaults, SensitiveFiles::default());
        assert!(defaults.is_sensitive_name(".env"));
        assert!(SensitiveFiles::from_config(&json!({
            "tools": { "sensitiveFiles": { "patterns": [] } }
        }))
        .patterns
        .is_empty());
    }
}
