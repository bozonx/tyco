//! Points the settings that name a profile to where it moved: grid items,
//! prompts and device-local HTTP settings. Profile commands keep their saved
//! references so a move cannot change the scope of a command's grants.
use serde_json::{Map, Value};

/// Sections with their own reference semantics.
const OPAQUE_SECTIONS: [&str; 2] = ["plugins", "commands"];

/// The reference `[workspaceId:]id` an object of the config names, if any.
fn named_ref(object: &Map<String, Value>) -> Option<String> {
    let profile_id = object.get("profileId")?.as_str()?;
    if profile_id.is_empty() {
        return None;
    }
    let workspace_id = object
        .get("vaultId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    Some(super::join_ref(workspace_id, profile_id))
}

fn rewrite(value: &mut Value, from: &str, to: &str) -> bool {
    match value {
        Value::Array(items) => {
            // every item is rewritten, not only the first that names it
            let mut changed = false;
            for item in items {
                changed |= rewrite(item, from, to);
            }
            changed
        }
        Value::Object(object) => {
            let mut changed = false;
            if named_ref(object).as_deref() == Some(from) {
                let (workspace_id, profile_id) = super::split_ref(to);
                object.insert("profileId".into(), Value::from(profile_id));
                // the main workspace is named by leaving the workspace out
                if workspace_id.is_empty() {
                    object.remove("vaultId");
                } else {
                    object.insert("vaultId".into(), Value::from(workspace_id));
                }
                changed = true;
            }
            for (key, child) in object.iter_mut() {
                if key != "profileId" && key != "vaultId" {
                    changed |= rewrite(child, from, to);
                }
            }
            changed
        }
        _ => false,
    }
}

/// Rewrites references that follow a moved profile, including device-local keys.
pub fn rewrite_profile_refs(config: &mut Value, from: &str, to: &str) -> bool {
    if from == to {
        return false;
    }
    let Value::Object(sections) = config else {
        return false;
    };
    let mut changed = false;
    if let Some(profiles) = sections
        .get_mut("tools")
        .and_then(|tools| tools.get_mut("httpLocal"))
        .and_then(|local| local.get_mut("profiles"))
        .and_then(Value::as_object_mut)
    {
        let previous = profiles.remove(from);
        // A stale row at the destination must never become a grant for this profile.
        changed |= profiles.remove(to).is_some();
        if let Some(settings) = previous {
            profiles.insert(to.to_owned(), settings);
            changed = true;
        }
    }
    for (key, section) in sections.iter_mut() {
        if !OPAQUE_SECTIONS.contains(&key.as_str()) {
            changed |= rewrite(section, from, to);
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn references_to_the_moved_profile_follow_it() {
        let mut config = json!({
            "grid": { "items": [
                { "kind": "profileChat", "profileId": "p1" },
                { "kind": "profile", "profileId": "p1", "vaultId": "w1" },
                { "kind": "profile", "profileId": "p2" }
            ]},
            "chatPrompts": { "items": [{ "profileId": "p1", "rule": "x" }] },
            "plugins": { "a": { "profileId": "p1" } }
        });
        assert!(rewrite_profile_refs(&mut config, "p1", "w2:p9"));
        assert_eq!(
            config["grid"]["items"][0],
            json!({ "kind": "profileChat", "profileId": "p9", "vaultId": "w2" })
        );
        // another workspace's profile of the same id is not the moved one
        assert_eq!(config["grid"]["items"][1]["vaultId"], "w1");
        assert_eq!(config["grid"]["items"][1]["profileId"], "p1");
        assert_eq!(config["grid"]["items"][2]["profileId"], "p2");
        assert_eq!(config["chatPrompts"]["items"][0]["vaultId"], "w2");
        assert_eq!(config["plugins"]["a"], json!({ "profileId": "p1" }));
    }

    #[test]
    fn a_move_to_the_main_workspace_drops_the_workspace_part() {
        let mut config = json!({ "grid": [{ "profileId": "p1", "vaultId": "w1" }] });
        assert!(rewrite_profile_refs(&mut config, "w1:p1", "p1"));
        assert_eq!(config["grid"][0], json!({ "profileId": "p1" }));
    }

    #[test]
    fn local_http_settings_follow_the_profile_and_profile_commands_keep_their_grants() {
        let command = json!({
            "operationId": "core.profileTask",
            "operationConfig": {
                "profileId": "p1", "vaultId": "source",
                "projectPermissions": {"notes": "full"}
            }
        });
        let local = json!({ "access": { "loopback": "ask" } });
        let mut config = json!({
            "commands": [command.clone()],
            "tools": { "httpLocal": { "profiles": {
                "source:p1": local.clone(),
                "destination:p1": { "access": { "loopback": "allow" } },
                "p1": { "access": { "loopback": "off" } }
            } } }
        });
        assert!(rewrite_profile_refs(
            &mut config,
            "source:p1",
            "destination:p1"
        ));
        assert_eq!(config["commands"][0], command);
        let profiles = &config["tools"]["httpLocal"]["profiles"];
        assert_eq!(profiles["destination:p1"], local);
        assert_eq!(profiles["p1"]["access"]["loopback"], "off");
        assert!(profiles.get("source:p1").is_none());
    }

    #[test]
    fn nothing_named_changes_nothing() {
        let mut config = json!({ "grid": [{ "profileId": "p2" }] });
        let before = config.clone();
        assert!(!rewrite_profile_refs(&mut config, "p1", "w1:p1"));
        assert!(!rewrite_profile_refs(&mut config, "p2", "p2"));
        assert_eq!(config, before);
    }
}
