use std::collections::HashMap;
use std::fs;
use std::path::Path;

use super::files::*;
use crate::errors::AppError;
use crate::services::ai_workspace::{
    self, AiProfile, AiProject, ProfileToolSettings, ProjectAccessMode, ProjectPermission,
    ToolSourceSettings,
};
use crate::services::test_support::TestDir;

use ProjectAccessMode::{Allow, Ask, Deny};

fn root(path: &str, dir: &Path, read: ProjectAccessMode, write: ProjectAccessMode) -> AiFileRoot {
    AiFileRoot::for_test(path, dir, read, write, path.starts_with("projects/"))
}

/// The workspace and two projects: `docs` to read only, `site` to change.
fn fixture(label: &str) -> (TestDir, ConversationFiles<'static>) {
    let dir = TestDir::new(label);
    for sub in ["workspace", "docs", "site"] {
        fs::create_dir_all(dir.join(sub)).unwrap();
    }
    fs::write(dir.join("docs/project.json"), "{}").unwrap();
    fs::write(dir.join("docs/readme.md"), "first\nsecond\nthird\n").unwrap();
    let files = ConversationFiles::from_roots(vec![
        root("workspace", &dir.join("workspace"), Allow, Allow),
        root("projects/docs", &dir.join("docs"), Allow, Deny),
        root("projects/site", &dir.join("site"), Ask, Ask),
    ]);
    (dir, files)
}

fn run(
    files: &ConversationFiles,
    request: serde_json::Value,
) -> Result<AiFileToolOutput, AppError> {
    files.run_with(serde_json::from_value(request).unwrap(), |path| {
        if path.is_dir() {
            fs::remove_dir_all(path)?;
        } else {
            fs::remove_file(path)?;
        }
        Ok(())
    })
}

/// The version of a file as `read_file` gives it, for a change to name.
fn version(files: &ConversationFiles, path: &str) -> String {
    match run(
        files,
        serde_json::json!({"operation": "readFile", "path": path}),
    )
    .unwrap()
    {
        AiFileToolOutput::ReadFile {
            version: Some(version),
            ..
        } => version,
        other => panic!("not a read: {other:?}"),
    }
}

fn message(result: Result<AiFileToolOutput, AppError>) -> String {
    result.unwrap_err().to_string()
}

#[test]
fn paths_stay_inside_their_root() {
    let (dir, files) = fixture("ai_files_traversal");
    fs::write(dir.join("secret.txt"), "secret").unwrap();

    for path in [
        "workspace/../secret.txt",
        "workspace/..\\secret.txt",
        "projects/docs/../../secret.txt",
        "/etc/passwd",
        "secret.txt",
        "projects/unknown/file.txt",
    ] {
        let error = message(run(
            &files,
            serde_json::json!({"operation": "readFile", "path": path}),
        ));
        assert!(
            error.contains("up with ..")
                || error.contains("Unknown path")
                || error.contains("no access"),
            "{path}: {error}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_root_is_refused() {
    let (dir, files) = fixture("ai_files_symlink");
    fs::create_dir_all(dir.join("outside")).unwrap();
    fs::write(dir.join("outside/secret.txt"), "secret").unwrap();
    std::os::unix::fs::symlink(dir.join("outside"), dir.join("workspace/out")).unwrap();
    std::os::unix::fs::symlink(
        dir.join("outside/secret.txt"),
        dir.join("workspace/secret.txt"),
    )
    .unwrap();
    fs::write(dir.join("workspace/real.txt"), "real").unwrap();
    std::os::unix::fs::symlink(
        dir.join("workspace/real.txt"),
        dir.join("workspace/inside.txt"),
    )
    .unwrap();

    for path in ["workspace/out/secret.txt", "workspace/secret.txt"] {
        let error = message(run(
            &files,
            serde_json::json!({"operation": "readFile", "path": path}),
        ));
        assert!(error.contains("leads outside"), "{path}: {error}");
    }
    let error = message(run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "workspace/out/new.txt", "content": "x"}),
    ));
    assert!(error.contains("leads outside"), "{error}");
    assert!(!dir.join("outside/new.txt").exists());

    // a list shows a link inside the root as what it leads to, and leaves
    // out the links leading elsewhere; a search reads through it
    fs::create_dir_all(dir.join("workspace/sub")).unwrap();
    std::os::unix::fs::symlink(dir.join("workspace/sub"), dir.join("workspace/sub-link")).unwrap();
    let listed = run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "workspace"}),
    )
    .unwrap();
    let AiFileToolOutput::ListDir { entries, .. } = listed else {
        panic!("not a list");
    };
    let shown: Vec<(&str, &EntryKind, Option<u64>)> = entries
        .iter()
        .map(|entry| (entry.path.as_str(), &entry.kind, entry.size))
        .collect();
    assert_eq!(
        shown,
        vec![
            ("workspace/inside.txt", &EntryKind::File, Some(4)),
            ("workspace/real.txt", &EntryKind::File, Some(4)),
            ("workspace/sub/", &EntryKind::Dir, None),
            ("workspace/sub-link/", &EntryKind::Dir, None),
        ]
    );
    let found = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "path": "workspace", "query": "real"}),
    )
    .unwrap();
    let AiFileToolOutput::SearchFiles { matches, .. } = found else {
        panic!("not a search");
    };
    let found: Vec<&str> = matches.iter().map(|found| found.path.as_str()).collect();
    assert_eq!(found, vec!["workspace/inside.txt", "workspace/real.txt"]);

    // a link inside the root is followed to read, and deleted as a link
    let read = run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/inside.txt"}),
    )
    .unwrap();
    assert!(matches!(read, AiFileToolOutput::ReadFile { content, .. } if content == "real"));
    run(
        &files,
        serde_json::json!({"operation": "deletePath", "path": "workspace/inside.txt"}),
    )
    .unwrap();
    assert!(dir.join("workspace/real.txt").exists());
    assert!(fs::symlink_metadata(dir.join("workspace/inside.txt")).is_err());
}

#[test]
fn tyco_and_git_files_are_hidden() {
    let (dir, files) = fixture("ai_files_hidden");
    fs::create_dir_all(dir.join("site/.git")).unwrap();
    fs::write(dir.join("site/.git/config"), "[core]").unwrap();
    fs::write(dir.join("site/index.html"), "<h1>Hi</h1>").unwrap();

    for (operation, path) in [
        ("readFile", "projects/docs/project.json"),
        ("readFile", "projects/site/.git/config"),
        ("readFile", "projects/site/.GIT/config"),
    ] {
        let error = message(run(
            &files,
            serde_json::json!({"operation": operation, "path": path}),
        ));
        assert!(error.contains("not available"), "{path}: {error}");
    }

    let AiFileToolOutput::ListDir { entries, .. } = run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/docs"}),
    )
    .unwrap() else {
        panic!("not a listing")
    };
    assert_eq!(
        entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
        ["projects/docs/readme.md"]
    );

    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "path": "projects/site", "namePattern": "*"}),
    )
    .unwrap() else {
        panic!("not a search")
    };
    assert_eq!(
        matches.iter().map(|m| m.path.as_str()).collect::<Vec<_>>(),
        ["projects/site/index.html"]
    );
}

#[test]
fn denied_access_is_enforced() {
    let (dir, files) = fixture("ai_files_deny");
    let error = message(run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "projects/docs/new.md", "content": "x"}),
    ));
    assert!(error.contains("may not change"), "{error}");
    assert!(!dir.join("docs/new.md").exists());

    let error = message(run(
        &files,
        serde_json::json!({"operation": "deletePath", "path": "projects/docs/readme.md"}),
    ));
    assert!(error.contains("may not delete"), "{error}");
    assert!(dir.join("docs/readme.md").exists());

    let error = message(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "projects/docs/readme.md", "to": "workspace/readme.md"}),
    ));
    // moving a file away deletes it where it was
    assert!(error.contains("may not delete"), "{error}");
}

#[test]
fn deleting_follows_its_own_permission() {
    let dir = TestDir::new("ai_files_delete_deny");
    fs::create_dir_all(dir.join("notes")).unwrap();
    fs::write(dir.join("notes/a.md"), "a").unwrap();
    let mut notes = root("projects/notes", &dir.join("notes"), Allow, Allow);
    notes.delete = Deny;
    let files = ConversationFiles::from_roots(vec![notes]);
    assert!(run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "projects/notes/b.md", "content": "b"}),
    )
    .is_ok());
    let error = message(run(
        &files,
        serde_json::json!({"operation": "deletePath", "path": "projects/notes/a.md"}),
    ));
    assert!(error.contains("may not delete"), "{error}");
    assert!(dir.join("notes/a.md").exists());
}

#[test]
fn a_move_takes_the_file_away_only_where_deleting_is_allowed() {
    let dir = TestDir::new("ai_files_move_delete_deny");
    for sub in ["workspace", "notes"] {
        fs::create_dir_all(dir.join(sub)).unwrap();
    }
    fs::write(dir.join("notes/a.md"), "a").unwrap();
    let mut notes = root("projects/notes", &dir.join("notes"), Allow, Allow);
    notes.delete = Deny;
    let files = ConversationFiles::from_roots(vec![
        root("workspace", &dir.join("workspace"), Allow, Allow),
        notes,
    ]);
    let error = message(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "projects/notes/a.md", "to": "workspace/a.md"}),
    ));
    assert!(error.contains("may not delete"), "{error}");
    assert!(dir.join("notes/a.md").exists());
    assert!(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "workspace/missing.md", "to": "projects/notes/b.md"}),
    )
    .is_err_and(|error| !error.to_string().contains("may not")));
}

#[test]
fn the_roots_are_listed_and_cannot_be_removed() {
    let (_dir, files) = fixture("ai_files_roots");
    let AiFileToolOutput::ListDir { entries, .. } =
        run(&files, serde_json::json!({"operation": "listDir"})).unwrap()
    else {
        panic!("not a listing")
    };
    assert_eq!(
        entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
        ["workspace/", "projects/docs/", "projects/site/"]
    );
    let error = message(run(
        &files,
        serde_json::json!({"operation": "deletePath", "path": "workspace"}),
    ));
    assert!(error.contains("cannot be deleted"), "{error}");
}

#[test]
fn files_are_read_by_lines() {
    let (_dir, files) = fixture("ai_files_read");
    let read = |request: serde_json::Value| match run(&files, request).unwrap() {
        AiFileToolOutput::ReadFile {
            content,
            start_line,
            end_line,
            total_lines,
            next_offset,
            ..
        } => (content, start_line, end_line, total_lines, next_offset),
        other => panic!("{other:?}"),
    };
    assert_eq!(
        read(
            serde_json::json!({"operation": "readFile", "path": "projects/docs/readme.md", "offset": 2, "limit": 1})
        ),
        ("second\n".into(), 2, 2, 3, Some(3))
    );
    assert_eq!(
        read(
            serde_json::json!({"operation": "readFile", "path": "projects/docs/readme.md", "maxCharacters": 13})
        ),
        ("first\nsecond\n".into(), 1, 2, 3, Some(3))
    );
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/docs/readme.md", "offset": 9}),
    ));
    assert!(error.contains("past the end"), "{error}");
}

#[test]
fn a_long_first_line_has_a_continuation_cursor() {
    let page = page_lines("abcdef\nx\n", 1, 10, 3).unwrap();
    assert_eq!(page.content, "abc");
    assert_eq!(page.next_offset, Some(1));
    assert_eq!(page.next_character_offset, Some(3));
}

#[test]
fn long_lines_can_be_read_completely_with_unicode_cursors() {
    let (dir, files) = fixture("ai_files_continuation");
    for text in ["abcdef", "😀é文xyz", "abcdef\nx\n"] {
        fs::write(dir.join("workspace/long.txt"), text).unwrap();
        let mut offset = 1;
        let mut character_offset = 0;
        let mut result = String::new();
        for _ in 0..10 {
            let output = run(
                &files,
                serde_json::json!({
                    "operation": "readFile", "path": "workspace/long.txt",
                    "offset": offset, "characterOffset": character_offset, "maxCharacters": 3
                }),
            )
            .unwrap();
            let AiFileToolOutput::ReadFile {
                content,
                next_offset,
                next_character_offset,
                ..
            } = output
            else {
                panic!("not a text page")
            };
            result.push_str(&content);
            let Some(next) = next_offset else { break };
            offset = next;
            character_offset = next_character_offset.unwrap_or(0);
        }
        assert_eq!(result, text);
    }
    assert!(run(
        &files,
        serde_json::json!({
            "operation": "readFile", "path": "workspace/long.txt", "characterOffset": 7
        })
    )
    .is_err());
    assert!(page_lines("abc", 1, 10, 0).is_err());
}

#[test]
fn binary_and_large_files_are_not_read() {
    let (dir, files) = fixture("ai_files_binary");
    fs::write(dir.join("workspace/blob.dat"), [1u8, 0, 2]).unwrap();
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/blob.dat"}),
    ));
    assert!(error.contains("binary"), "{error}");
    // a known binary format is refused by its name, before its bytes are read
    fs::write(dir.join("workspace/photo.PNG"), "not really an image").unwrap();
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/photo.PNG"}),
    ));
    assert!(
        error.contains(".png file") && error.contains("cannot open"),
        "{error}"
    );

    let large = fs::File::create(dir.join("workspace/large.txt")).unwrap();
    large.set_len(MAX_READ_BYTES + 1).unwrap();
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/large.txt"}),
    ));
    assert!(error.contains("too large"), "{error}");

    fs::write(dir.join("workspace/report.PDF"), b"%PDF").unwrap();
    assert_eq!(
        run(
            &files,
            serde_json::json!({"operation": "readFile", "path": "workspace/report.PDF"})
        )
        .unwrap(),
        AiFileToolOutput::ReadDocument {
            path: "workspace/report.PDF".into(),
            media_type: "application/pdf".into(),
        }
    );
    assert_eq!(files.read_bytes("workspace/report.PDF").unwrap(), b"%PDF");
    // the bytes are for documents only: text goes through read_file
    fs::write(dir.join("workspace/notes.md"), "notes").unwrap();
    let error = files
        .read_bytes("workspace/notes.md")
        .unwrap_err()
        .to_string();
    assert!(error.contains("not a PDF or DOCX"), "{error}");
}

#[test]
fn document_bytes_follow_the_switch_of_read_file() {
    let (dir, files) = fixture("ai_files_bytes_switch");
    fs::write(dir.join("workspace/report.pdf"), b"%PDF").unwrap();
    let files = files.with_config(std::sync::Arc::new(serde_json::json!({
        "tools": { "tools": { "core:files:read_file": { "isEnabled": false } } }
    })));
    let error = files
        .read_bytes("workspace/report.pdf")
        .unwrap_err()
        .to_string();
    assert!(error.contains("turned off"), "{error}");
}

#[test]
fn writes_create_folders_and_report_what_they_did() {
    let (dir, files) = fixture("ai_files_write");
    assert_eq!(
        run(
            &files,
            serde_json::json!({"operation": "writeFile", "path": "projects/site/src/app.js", "content": "let a = 1\n"})
        )
        .unwrap(),
        AiFileToolOutput::WriteFile {
            path: "projects/site/src/app.js".into(),
            is_created: true,
            bytes: 10,
            version: crate::services::sha256::sha256_hex("let a = 1\n"),
        }
    );
    assert_eq!(
        fs::read_to_string(dir.join("site/src/app.js")).unwrap(),
        "let a = 1\n"
    );

    let error = message(run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "workspace/big.txt", "content": "x".repeat(MAX_WRITE_BYTES + 1)}),
    ));
    assert!(error.contains("larger than"), "{error}");
}

#[test]
fn an_edit_replaces_one_unique_fragment() {
    assert_eq!(
        apply_edit("a b a", "b", "c", false).unwrap(),
        ("a c a".into(), 1)
    );
    assert!(apply_edit("a b a", "a", "c", false)
        .unwrap_err()
        .to_string()
        .contains("2 times"));
    assert_eq!(
        apply_edit("a b a", "a", "c", true).unwrap(),
        ("c b c".into(), 2)
    );
    assert!(apply_edit("a", "z", "c", false)
        .unwrap_err()
        .to_string()
        .contains("not found"));
    assert!(apply_edit("a", "", "c", false).is_err());
    // the model writes \n; the file keeps its own line ends
    assert_eq!(
        apply_edit("one\r\ntwo\r\n", "one\ntwo", "1\n2", false).unwrap(),
        ("1\r\n2\r\n".into(), 1)
    );
}

#[test]
fn reviewed_write_does_not_overwrite_a_changed_file() {
    let (dir, files) = fixture("ai_files_review");
    let path = dir.join("workspace/note.md");
    fs::write(&path, "Original").unwrap();
    let request = AiFileToolRequest::WriteFile {
        path: "workspace/note.md".into(),
        content: "Approved content".into(),
        create_only: false,
        read_version: Some(version(&files, "workspace/note.md")),
    };
    let preview = files.preview(request.clone()).unwrap();
    fs::write(&path, "Changed after review").unwrap();
    assert!(files.run_reviewed(request, Some(preview)).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "Changed after review");
}

#[test]
fn a_reviewed_creation_preserves_a_file_created_after_the_preview() {
    let (dir, files) = fixture("ai_files_review_creation");
    let path = dir.join("workspace/new.md");
    let request = AiFileToolRequest::WriteFile {
        path: "workspace/new.md".into(),
        content: "Approved content".into(),
        create_only: false,
        read_version: None,
    };
    let preview = files.preview(request.clone()).unwrap();
    assert_eq!(preview.before, None);
    fs::write(&path, "Concurrent creation").unwrap();
    assert!(files.run_reviewed(request, Some(preview)).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "Concurrent creation");
}

#[test]
fn a_create_only_write_preserves_an_existing_file() {
    let (dir, files) = fixture("ai_files_create");
    let path = dir.join("workspace/new.md");
    let request = AiFileToolRequest::WriteFile {
        path: "workspace/new.md".into(),
        content: "New file".into(),
        create_only: true,
        read_version: None,
    };
    assert!(files.run(request.clone()).is_ok());
    fs::write(&path, "Changed").unwrap();
    assert!(files.run(request).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "Changed");
}

#[test]
fn a_preview_changes_nothing() {
    let (dir, files) = fixture("ai_files_preview");
    fs::write(dir.join("site/page.md"), "Hello world\n").unwrap();
    let preview = files
        .preview(
            serde_json::from_value(serde_json::json!({
                "operation": "editFile", "path": "projects/site/page.md",
                "edits": [{"oldText": "world", "newText": "there"}],
                "readVersion": version(&files, "projects/site/page.md"),
            }))
            .unwrap(),
        )
        .unwrap();
    assert_eq!(
        preview,
        AiFileChangePreview {
            path: "projects/site/page.md".into(),
            before: Some("Hello world\n".into()),
            after: "Hello there\n".into(),
        }
    );
    assert_eq!(
        fs::read_to_string(dir.join("site/page.md")).unwrap(),
        "Hello world\n"
    );

    let preview = files
        .preview(
            serde_json::from_value(serde_json::json!({
                "operation": "writeFile", "path": "workspace/new.md", "content": "New"
            }))
            .unwrap(),
        )
        .unwrap();
    assert_eq!(preview.before, None);
    assert!(!dir.join("workspace/new.md").exists());
}

#[test]
fn moves_keep_both_ends_inside_writable_roots() {
    let (dir, files) = fixture("ai_files_move");
    fs::write(dir.join("workspace/draft.md"), "draft").unwrap();
    fs::write(dir.join("site/taken.md"), "taken").unwrap();

    let error = message(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "workspace/draft.md", "to": "projects/site/taken.md"}),
    ));
    assert!(error.contains("already exists"), "{error}");

    assert_eq!(
        run(
            &files,
            serde_json::json!({"operation": "movePath", "from": "workspace/draft.md", "to": "projects/site/posts/draft.md"})
        )
        .unwrap(),
        AiFileToolOutput::MovePath {
            from: "workspace/draft.md".into(),
            to: "projects/site/posts/draft.md".into(),
        }
    );
    assert_eq!(
        fs::read_to_string(dir.join("site/posts/draft.md")).unwrap(),
        "draft"
    );

    fs::create_dir_all(dir.join("workspace/folder")).unwrap();
    let error = message(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "workspace/folder", "to": "workspace/folder/inner"}),
    ));
    assert!(error.contains("into itself"), "{error}");
}

#[test]
fn a_search_finds_lines_and_names() {
    let (dir, files) = fixture("ai_files_search");
    fs::write(dir.join("workspace/notes.md"), "Alpha\nbeta gamma\n").unwrap();
    fs::write(dir.join("workspace/.gitignore"), "build/\n").unwrap();
    fs::create_dir_all(dir.join("workspace/build")).unwrap();
    fs::write(dir.join("workspace/build/out.md"), "beta\n").unwrap();

    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "query": "beta"}),
    )
    .unwrap() else {
        panic!("not a search")
    };
    assert_eq!(
        matches,
        vec![SearchMatch {
            path: "workspace/notes.md".into(),
            line: Some(2),
            text: Some("beta gamma".into()),
        }]
    );

    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "query": "^alp", "isRegex": true, "namePattern": "*.md"}),
    )
    .unwrap() else {
        panic!("not a search")
    };
    // a lowercase query matches any case
    assert_eq!(matches.len(), 1);

    let error = message(run(&files, serde_json::json!({"operation": "searchFiles"})));
    assert!(error.contains("query"), "{error}");
}

#[test]
fn listings_go_down_to_the_depth_asked() {
    let (dir, files) = fixture("ai_files_list");
    fs::create_dir_all(dir.join("workspace/a/b")).unwrap();
    fs::write(dir.join("workspace/a/b/deep.txt"), "x").unwrap();
    fs::write(dir.join("workspace/top.txt"), "x").unwrap();
    let paths = |depth: usize| match run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "workspace", "depth": depth}),
    )
    .unwrap()
    {
        AiFileToolOutput::ListDir { entries, .. } => {
            entries.into_iter().map(|e| e.path).collect::<Vec<_>>()
        }
        other => panic!("{other:?}"),
    };
    assert_eq!(paths(1), ["workspace/a/", "workspace/top.txt"]);
    assert_eq!(
        paths(3),
        [
            "workspace/a/",
            "workspace/a/b/",
            "workspace/a/b/deep.txt",
            "workspace/top.txt"
        ]
    );
}

#[test]
fn copies_into_the_workspace_get_names_of_their_own() {
    let (dir, files) = fixture("ai_files_copies");
    assert_eq!(
        files.save_copy("../report.pdf", b"one").unwrap(),
        "workspace/report.pdf"
    );
    assert_eq!(
        files.save_copy("report.pdf", b"two").unwrap(),
        "workspace/report (1).pdf"
    );
    assert_eq!(files.save_copy("..", b"three").unwrap(), "workspace/file");
    assert_eq!(
        fs::read(dir.join("workspace/report (1).pdf")).unwrap(),
        b"two"
    );
}

fn attached(name: &str, bytes: &[u8]) -> (AiAttachedFile, Vec<u8>) {
    (
        AiAttachedFile {
            name: name.into(),
            id: crate::services::sha256::sha256_hex(bytes),
        },
        bytes.to_vec(),
    )
}

fn attachments(files: Vec<(AiAttachedFile, Vec<u8>)>) -> Attachments<'static> {
    let store: HashMap<String, Vec<u8>> = files
        .iter()
        .map(|(file, bytes)| (file.id.clone(), bytes.clone()))
        .collect();
    Attachments::new(
        files.into_iter().map(|(file, _)| file).collect(),
        Box::new(move |id| {
            store
                .get(id)
                .cloned()
                .ok_or_else(|| AppError::invalid_input("missing"))
        }),
    )
    .unwrap()
}

#[test]
fn attachments_are_listed_read_and_searched_but_never_changed() {
    let files = ConversationFiles::general(attachments(vec![
        attached("notes.md", b"alpha\nbeta\n"),
        attached("report.pdf", b"%PDF-1.7"),
    ]));
    let roots: Vec<_> = files
        .roots()
        .iter()
        .map(|root| root.path.as_str())
        .collect();
    assert_eq!(roots, ["attachments"]);

    let listed = run(
        &files,
        serde_json::json!({"operation": "listDir", "path": ""}),
    )
    .unwrap();
    assert!(
        matches!(listed, AiFileToolOutput::ListDir { ref entries, .. } if entries[0].path == "attachments/")
    );
    let AiFileToolOutput::ListDir { entries, .. } = run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "attachments", "pattern": "*.md"}),
    )
    .unwrap() else {
        panic!("a listing")
    };
    assert_eq!(entries[0].path, "attachments/notes.md");
    assert_eq!(entries.len(), 1);

    let AiFileToolOutput::ReadFile { content, .. } = run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "attachments/notes.md", "offset": 2}),
    )
    .unwrap() else {
        panic!("a text")
    };
    assert_eq!(content, "beta\n");
    assert!(matches!(
        run(
            &files,
            serde_json::json!({"operation": "readFile", "path": "attachments/report.pdf"})
        )
        .unwrap(),
        AiFileToolOutput::ReadDocument { .. }
    ));
    assert_eq!(
        files.read_bytes("attachments/report.pdf").unwrap(),
        b"%PDF-1.7"
    );

    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "query": "beta"}),
    )
    .unwrap() else {
        panic!("matches")
    };
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].path, "attachments/notes.md");
    assert_eq!(matches[0].line, Some(2));

    for request in [
        serde_json::json!({"operation": "writeFile", "path": "attachments/notes.md", "content": "x"}),
        serde_json::json!({"operation": "deletePath", "path": "attachments/notes.md"}),
        serde_json::json!({"operation": "movePath", "from": "attachments/notes.md", "to": "workspace/n.md"}),
    ] {
        assert!(message(run(&files, request)).contains("read-only"));
    }
    assert!(message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/a.md"}),
    ))
    .contains("without a profile"));
}

#[test]
fn a_profile_reaches_attachments_beside_its_folders() {
    let (dir, _) = fixture("ai_files_attachments_profile");
    let files = ConversationFiles::with_attachments(
        vec![root("workspace", &dir.join("workspace"), Allow, Allow)],
        attachments(vec![attached("a.txt", b"needle")]),
    );
    fs::write(dir.join("workspace/b.txt"), "needle").unwrap();
    let roots: Vec<_> = files
        .roots()
        .iter()
        .map(|root| root.path.as_str())
        .collect();
    assert_eq!(roots, ["attachments", "workspace"]);
    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "query": "needle"}),
    )
    .unwrap() else {
        panic!("matches")
    };
    let paths: Vec<_> = matches.iter().map(|item| item.path.as_str()).collect();
    assert_eq!(paths, ["attachments/a.txt", "workspace/b.txt"]);
}

#[test]
fn attachment_names_must_be_plain_and_unique() {
    let read = || -> ReadAttachmentFn { Box::new(|_| Ok(Vec::new())) };
    for names in [vec!["a/b"], vec![".."], vec![""], vec!["a.txt", "A.txt"]] {
        let files = names
            .iter()
            .map(|name| attached(name, name.as_bytes()).0)
            .collect();
        assert!(Attachments::new(files, read()).is_err(), "{names:?}");
    }
    assert!(Attachments::new(vec![attached("a (2).txt", b"").0], read()).is_ok());
}

type ReadAttachmentFn = Box<dyn Fn(&str) -> Result<Vec<u8>, AppError>>;

fn profile(tools: Option<ProfileToolSettings>) -> AiProfile {
    AiProfile {
        id: "writer".into(),
        name: "Writer".into(),
        model_id: None,
        temperature: None,
        quick_request_model_id: None,
        max_output_tokens: None,
        project_permissions: HashMap::from([
            (
                "book".into(),
                ProjectPermission {
                    read: Allow,
                    write: Ask,
                    delete: Allow,
                },
            ),
            (
                "other".into(),
                ProjectPermission {
                    read: Allow,
                    write: Ask,
                    delete: Ask,
                },
            ),
        ]),
        tools,
        memory_mode: ai_workspace::ProfileMemoryMode::Auto,
        http: None,
        profile_files_access: None,
        chat_approvals: None,
        created_at: 1,
        updated_at: 1,
        revision: None,
    }
}

fn project(id: &str, created_at: u64) -> AiProject {
    AiProject {
        id: id.into(),
        name: format!("Project {id}"),
        description: Some("About it".into()),
        is_external: false,
        target_path: None,
        created_at,
        updated_at: created_at,
        revision: None,
        is_inside_synced_folder: None,
        is_folder_unavailable: None,
        last_used_at: None,
    }
}

#[test]
fn a_profile_reaches_its_files_and_explicitly_connected_projects() {
    let workspace = TestDir::new("ai_files_profile");
    let device = crate::services::storage::device::DeviceStore::in_memory(Default::default());
    let paths = ai_workspace::ProjectPaths {
        device: &device,
        workspace_id: "v",
        protected_roots: Vec::new(),
    };
    let enabled = ProfileToolSettings::default();
    ai_workspace::create_profile(&workspace, profile(Some(enabled)), "").unwrap();
    for (index, id) in ["book", "closed", "other"].iter().enumerate() {
        ai_workspace::create_project(&workspace, &paths, project(id, index as u64)).unwrap();
    }

    let files = ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();
    let roots: Vec<_> = files
        .roots()
        .iter()
        .map(|root| {
            (
                root.path.as_str(),
                root.read.clone(),
                root.write.clone(),
                root.delete.clone(),
            )
        })
        .collect();
    // Deleting is never freer than writing. The unconnected project is absent.
    assert_eq!(
        roots,
        [
            ("workspace", Allow, Allow, Allow),
            ("projects/book", Allow, Ask, Ask),
            ("projects/other", Allow, Ask, Ask)
        ]
    );
    assert_eq!(
        serde_json::to_value(&files.roots()[1]).unwrap(),
        serde_json::json!({
            "path": "projects/book", "name": "Project book",
            "description": "About it", "read": "allow", "write": "ask", "delete": "ask"
        })
    );
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/book/project.json"}),
    ));
    assert!(error.contains("not available"), "{error}");

    assert!(run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/closed"}),
    )
    .is_err());

    // the file of instructions for agents at the top of a project is named
    fs::write(files.roots()[1].dir.join("AGENTS.md"), "Be brief\n").unwrap();
    fs::write(files.roots()[1].dir.join("CLAUDE.md"), "Be long\n").unwrap();
    fs::write(files.roots()[2].dir.join("CLAUDE.md"), "Be kind\n").unwrap();
    let files = ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();
    let instruction_files: Vec<_> = files
        .roots()
        .iter()
        .map(|root| root.instruction_file.as_deref())
        .collect();
    assert_eq!(
        instruction_files,
        [None, Some("AGENTS.md"), Some("CLAUDE.md")]
    );

    // a profile does not switch file tools one by one: the projects decide
    let one_off = ProfileToolSettings {
        tools: HashMap::from([(
            "core:files:read_file".to_string(),
            ai_workspace::ToolState::Off,
        )]),
        ..Default::default()
    };
    ai_workspace::save_profile(&workspace, profile(Some(one_off)), None).unwrap();
    let files = ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();
    let outcome = run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace/a.md"}),
    );
    assert!(outcome.is_ok() || !message(outcome).contains("turned off"));
    assert!(run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "workspace"})
    )
    .is_ok());

    // nor switches their source off: the project permissions decide
    let files_off = ProfileToolSettings {
        sources: HashMap::from([(
            "core:files".to_string(),
            ToolSourceSettings { is_enabled: false },
        )]),
        ..Default::default()
    };
    ai_workspace::save_profile(&workspace, profile(Some(files_off)), None).unwrap();
    let files = ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();
    assert_eq!(files.roots().len(), 3);
}

#[test]
fn the_next_chat_run_uses_the_current_project_grant() {
    let workspace = TestDir::new("ai_files_revoked_project");
    let device = crate::services::storage::device::DeviceStore::in_memory(Default::default());
    let paths = ai_workspace::ProjectPaths {
        device: &device,
        workspace_id: "v",
        protected_roots: Vec::new(),
    };
    ai_workspace::create_profile(&workspace, profile(None), "").unwrap();
    ai_workspace::create_project(&workspace, &paths, project("book", 1)).unwrap();
    let request = || serde_json::json!({"operation": "listDir", "path": "projects/book"});
    let load =
        || ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();

    assert!(run(&load(), request()).is_ok());
    let mut writer = ai_workspace::get_profile(&workspace, "writer").unwrap();
    writer.project_permissions.remove("book");
    let expected = writer.revision.clone();
    ai_workspace::save_profile(&workspace, writer, expected.as_deref()).unwrap();

    let files = load();
    assert!(!files
        .roots()
        .iter()
        .any(|root| root.path == "projects/book"));
    assert!(run(&files, request()).is_err());
    assert!(workspace.join("projects/book/project.json").is_file());
}

#[test]
fn an_external_project_without_its_folder_here_is_named_and_refused() {
    let workspace = TestDir::new("ai_files_unconnected_project");
    let device = crate::services::storage::device::DeviceStore::in_memory(Default::default());
    let paths = ai_workspace::ProjectPaths {
        device: &device,
        workspace_id: "v",
        protected_roots: Vec::new(),
    };
    let enabled = ProfileToolSettings::default();
    ai_workspace::create_profile(&workspace, profile(Some(enabled)), "").unwrap();
    // made on another device: the description is synced, the folder is not
    let dir = workspace.join("projects/book");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(ai_workspace::PROJECT_FILE),
        r#"{"id":"book","name":"Book","isExternal":true,"targetPath":"/elsewhere","createdAt":1,"updatedAt":1}"#,
    )
    .unwrap();

    let files = ConversationFiles::load(&workspace, &paths, "writer", Attachments::none()).unwrap();
    let book = &files.roots()[1];
    assert_eq!(book.path, "projects/book");
    assert!(book.unavailable.is_some());
    let error = files
        .resolve("projects/book/a.md", Access::Read, true)
        .err()
        .unwrap();
    assert!(matches!(error, AppError::ProjectUnavailable(_)), "{error}");
}

#[test]
fn edits_reject_expansion_beyond_the_limit_before_building_the_result() {
    let input = "a".repeat(1024 * 1024);
    assert!(matches!(
        apply_edit(&input, "a", &"b".repeat(100), true),
        Err(AppError::ResourceLimit(_))
    ));
    let (at_limit, _) = apply_edit("x", "x", &"b".repeat(MAX_WRITE_BYTES), false).unwrap();
    assert_eq!(at_limit.len(), MAX_WRITE_BYTES);
    assert!(matches!(
        apply_edit("x", "x", &"b".repeat(MAX_WRITE_BYTES + 1), false),
        Err(AppError::ResourceLimit(_))
    ));
}

#[test]
fn oversized_edits_and_previews_leave_the_file_unchanged() {
    let (directory, files) = fixture("ai-files-edit-limit");
    fs::write(directory.join("workspace/file.txt"), "aa").unwrap();
    let read_version = Some(version(&files, "workspace/file.txt"));
    let edit = AiFileToolRequest::EditFile {
        path: "workspace/file.txt".into(),
        edits: vec![TextEdit {
            old_text: "a".into(),
            new_text: "b".repeat(MAX_WRITE_BYTES / 2 + 1),
            replace_all: true,
        }],
        read_version: read_version.clone(),
    };
    assert!(matches!(
        files.preview(edit.clone()),
        Err(AppError::ResourceLimit(_))
    ));
    assert!(matches!(files.run(edit), Err(AppError::ResourceLimit(_))));
    assert!(matches!(
        files.preview(AiFileToolRequest::WriteFile {
            path: "workspace/file.txt".into(),
            content: "b".repeat(MAX_WRITE_BYTES + 1),
            create_only: false,
            read_version,
        }),
        Err(AppError::ResourceLimit(_))
    ));
    assert_eq!(
        fs::read_to_string(directory.join("workspace/file.txt")).unwrap(),
        "aa"
    );
}

#[cfg(unix)]
#[test]
fn a_permission_denied_rename_does_not_fall_back_to_copying() {
    use std::os::unix::fs::PermissionsExt;
    let (directory, files) = fixture("ai-files-rename-denied");
    let parent = directory.join("workspace/readonly");
    fs::create_dir(&parent).unwrap();
    fs::write(parent.join("file.txt"), "original").unwrap();
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o555)).unwrap();
    let result = files.run(AiFileToolRequest::MovePath {
        from: "workspace/readonly/file.txt".into(),
        to: "workspace/moved.txt".into(),
    });
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(
        matches!(result, Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::PermissionDenied)
    );
    assert_eq!(
        fs::read_to_string(parent.join("file.txt")).unwrap(),
        "original"
    );
    assert!(!directory.join("workspace/moved.txt").exists());
}

fn read_content(files: &ConversationFiles, path: &str) -> String {
    match run(
        files,
        serde_json::json!({"operation": "readFile", "path": path}),
    )
    .unwrap()
    {
        AiFileToolOutput::ReadFile { content, .. } => content,
        other => panic!("{other:?}"),
    }
}

#[test]
fn text_is_read_without_a_bom_and_with_invalid_bytes_replaced() {
    let (dir, files) = fixture("ai_files_text");
    fs::write(dir.join("workspace/bom.txt"), "\u{feff}hello\n").unwrap();
    fs::write(
        dir.join("workspace/latin1.txt"),
        [b'c', b'a', b'f', 0xe9, b'\n'],
    )
    .unwrap();
    fs::write(dir.join("workspace/empty.txt"), "").unwrap();
    fs::write(dir.join("workspace/letter.DOCX"), "PK").unwrap();

    assert_eq!(read_content(&files, "workspace/bom.txt"), "hello\n");
    assert_eq!(
        read_content(&files, "workspace/latin1.txt"),
        "caf\u{fffd}\n"
    );
    assert_eq!(
        run(
            &files,
            serde_json::json!({"operation": "readFile", "path": "workspace/empty.txt"})
        )
        .unwrap(),
        AiFileToolOutput::ReadFile {
            path: "workspace/empty.txt".into(),
            content: String::new(),
            start_line: 0,
            end_line: 0,
            total_lines: 0,
            next_offset: None,
            next_character_offset: None,
            version: Some(crate::services::sha256::sha256_hex("")),
        }
    );
    assert!(matches!(
        run(
            &files,
            serde_json::json!({"operation": "readFile", "path": "workspace/letter.DOCX"})
        )
        .unwrap(),
        AiFileToolOutput::ReadDocument { media_type, .. } if media_type.ends_with("wordprocessingml.document")
    ));
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "workspace"}),
    ));
    assert!(error.contains("folder"), "{error}");
    assert!(files.read_bytes("workspace").is_err());
}

#[test]
fn pages_of_lines_handle_the_ends_of_a_file() {
    let page = page_lines("a\nb", 2, 10, usize::MAX).unwrap();
    assert_eq!(
        (page.content.as_str(), page.start_line, page.end_line),
        ("b", 2, 2)
    );
    assert_eq!(page.next_offset, None);
    // offset 0 and limit 0 are read as the first line and one line
    let page = page_lines("a\nb\n", 0, 0, usize::MAX).unwrap();
    assert_eq!((page.content.as_str(), page.next_offset), ("a\n", Some(2)));
    // characters are counted, not bytes
    let page = page_lines("äö\nü\n", 1, 10, 3).unwrap();
    assert_eq!(page.content, "äö\n");
    assert!(page_lines("a\n", 2, 10, usize::MAX).is_err());
}

#[test]
fn listings_are_filtered_by_pattern_and_bounded() {
    use crate::services::ai_tools::file_search::{MAX_LIST_DEPTH, MAX_LIST_ENTRIES};
    let (dir, files) = fixture("ai_files_list_bounds");
    let mut deep = dir.join("workspace");
    for level in 0..=MAX_LIST_DEPTH {
        deep.push(format!("d{level}"));
    }
    fs::create_dir_all(&deep).unwrap();
    fs::write(dir.join("workspace/a.md"), "").unwrap();
    fs::write(dir.join("workspace/b.txt"), "").unwrap();
    let list = |request: serde_json::Value| match run(&files, request).unwrap() {
        AiFileToolOutput::ListDir {
            entries,
            is_truncated,
            ..
        } => (
            entries.into_iter().map(|e| e.path).collect::<Vec<_>>(),
            is_truncated,
        ),
        other => panic!("{other:?}"),
    };

    let (paths, _) = list(serde_json::json!({
        "operation": "listDir", "path": "workspace", "pattern": "*.md"
    }));
    assert_eq!(paths, ["workspace/a.md"]);
    // a deeper listing than allowed stops at the limit
    let (paths, _) = list(serde_json::json!({
        "operation": "listDir", "path": "workspace", "depth": 100
    }));
    let deepest = paths.iter().map(|path| path.matches('/').count()).max();
    assert_eq!(deepest, Some(MAX_LIST_DEPTH + 1));

    for index in 0..MAX_LIST_ENTRIES {
        fs::write(dir.join(format!("workspace/f{index:04}.txt")), "").unwrap();
    }
    let (paths, is_truncated) = list(serde_json::json!({
        "operation": "listDir", "path": "workspace"
    }));
    assert_eq!(paths.len(), MAX_LIST_ENTRIES);
    assert!(is_truncated);

    let error = message(run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "workspace", "pattern": "[unclosed"}),
    ));
    assert!(error.contains("Invalid pattern"), "{error}");
}

#[test]
fn searches_skip_binary_files_cut_long_lines_and_stop_at_the_limit() {
    use crate::services::ai_tools::file_search::MAX_SEARCH_MATCHES;
    let (dir, files) = fixture("ai_files_search_bounds");
    fs::write(dir.join("workspace/blob.bin"), b"needle\0needle").unwrap();
    fs::write(
        dir.join("workspace/long.txt"),
        format!("needle{}\n", "x".repeat(1000)),
    )
    .unwrap();
    let search = |request: serde_json::Value| match run(&files, request).unwrap() {
        AiFileToolOutput::SearchFiles {
            matches,
            is_truncated,
            ..
        } => (matches, is_truncated),
        other => panic!("{other:?}"),
    };

    let (matches, is_truncated) = search(serde_json::json!({
        "operation": "searchFiles", "path": "workspace", "query": "needle"
    }));
    assert!(!is_truncated);
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].path, "workspace/long.txt");
    assert_eq!(matches[0].text.as_ref().unwrap().chars().count(), 300);

    // a name search lists files without lines, in every readable root
    let (matches, _) = search(serde_json::json!({
        "operation": "searchFiles", "namePattern": "*.md"
    }));
    assert_eq!(
        matches,
        vec![SearchMatch {
            path: "projects/docs/readme.md".into(),
            line: None,
            text: None,
        }]
    );

    fs::write(
        dir.join("workspace/many.txt"),
        "needle\n".repeat(MAX_SEARCH_MATCHES + 10),
    )
    .unwrap();
    let (matches, is_truncated) = search(serde_json::json!({
        "operation": "searchFiles", "path": "workspace", "query": "needle"
    }));
    assert_eq!(matches.len(), MAX_SEARCH_MATCHES);
    assert!(is_truncated);

    let error = message(run(
        &files,
        serde_json::json!({"operation": "searchFiles", "query": "(", "isRegex": true}),
    ));
    assert!(error.contains("Invalid query"), "{error}");
    // a plain query is not a regular expression
    let (matches, _) = search(serde_json::json!({
        "operation": "searchFiles", "path": "workspace", "query": "("
    }));
    assert!(matches.is_empty());
}

#[test]
fn writes_report_overwrites_and_refuse_folders_and_binary_edits() {
    let (dir, files) = fixture("ai_files_overwrite");
    fs::write(dir.join("workspace/note.md"), "old").unwrap();
    fs::create_dir(dir.join("workspace/folder")).unwrap();
    fs::write(dir.join("workspace/blob.dat"), [b'a', 0, b'b']).unwrap();
    fs::write(dir.join("workspace/archive.zip"), "a").unwrap();
    fs::write(dir.join("workspace/report.pdf"), "a").unwrap();

    assert_eq!(
        run(
            &files,
            serde_json::json!({
                "operation": "writeFile", "path": "workspace/note.md", "content": "new",
                "readVersion": version(&files, "workspace/note.md"),
            })
        )
        .unwrap(),
        AiFileToolOutput::WriteFile {
            path: "workspace/note.md".into(),
            is_created: false,
            bytes: 3,
            version: crate::services::sha256::sha256_hex("new"),
        }
    );
    assert_eq!(
        fs::read_to_string(dir.join("workspace/note.md")).unwrap(),
        "new"
    );

    for path in ["workspace", "workspace/folder"] {
        let error = message(run(
            &files,
            serde_json::json!({"operation": "writeFile", "path": path, "content": "x"}),
        ));
        assert!(error.contains("folder"), "{path}: {error}");
    }
    let error = message(run(
        &files,
        serde_json::json!({"operation": "editFile", "path": "workspace/blob.dat", "edits": [{"oldText": "a", "newText": "c"}]}),
    ));
    assert!(error.contains("binary"), "{error}");
    for path in [
        "workspace/archive.zip",
        "workspace/report.pdf",
        "workspace/new.png",
    ] {
        let error = message(run(
            &files,
            serde_json::json!({"operation": "writeFile", "path": path, "content": "x"}),
        ));
        assert!(error.contains("text files only"), "{path}: {error}");
        let error = message(run(
            &files,
            serde_json::json!({"operation": "editFile", "path": path, "edits": [{"oldText": "a", "newText": "c"}]}),
        ));
        assert!(error.contains("text files only"), "{path}: {error}");
    }
    assert!(!dir.join("workspace/new.png").exists());
    let error = message(run(
        &files,
        serde_json::json!({"operation": "movePath", "from": "workspace", "to": "projects/site/workspace"}),
    ));
    assert!(error.contains("root"), "{error}");
    assert!(files
        .preview(AiFileToolRequest::MovePath {
            from: "workspace/note.md".into(),
            to: "workspace/moved.md".into(),
        })
        .is_err());
}

#[test]
fn editing_invalid_utf8_rejects_without_modifying_any_bytes() {
    let (dir, files) = fixture("ai-edit-invalid-utf8");
    let path = dir.join("workspace/legacy.txt");
    let original = b"ASCII target\n\xcf\xf0\xe8\xe2\xe5\xf2\n";
    fs::write(&path, original).unwrap();
    let result = run(
        &files,
        serde_json::json!({
            "operation": "editFile", "path": "workspace/legacy.txt",
            "edits": [{"oldText": "target", "newText": "changed", "replaceAll": false}]
        }),
    );
    assert!(result.unwrap_err().to_string().contains("UTF-8"));
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[test]
fn editing_utf8_preserves_the_bom() {
    let (dir, files) = fixture("ai-edit-utf8-bom");
    let path = dir.join("workspace/bom.txt");
    fs::write(&path, "\u{feff}target\r\n").unwrap();
    run(
        &files,
        serde_json::json!({
            "operation": "editFile", "path": "workspace/bom.txt",
            "edits": [{"oldText": "target", "newText": "changed", "replaceAll": false}],
            "readVersion": version(&files, "workspace/bom.txt"),
        }),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), "\u{feff}changed\r\n");
}

#[test]
fn a_change_needs_the_version_the_conversation_read() {
    let (dir, files) = fixture("ai_files_read_first");
    let path = dir.join("workspace/note.md");
    fs::write(&path, "one two\n").unwrap();
    let edit = |read_version: Option<String>| {
        serde_json::json!({
            "operation": "editFile", "path": "workspace/note.md",
            "edits": [{"oldText": "one", "newText": "1"}],
            "readVersion": read_version,
        })
    };

    let error = message(run(&files, edit(None)));
    assert!(error.contains("Read workspace/note.md"), "{error}");
    let error = message(run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "workspace/note.md", "content": "x"}),
    ));
    assert!(error.contains("Read workspace/note.md"), "{error}");

    let read = version(&files, "workspace/note.md");
    fs::write(&path, "one two three\n").unwrap();
    let error = message(run(&files, edit(Some(read))));
    assert!(error.contains("changed since you last read it"), "{error}");
    assert_eq!(fs::read_to_string(&path).unwrap(), "one two three\n");

    // the version a change gives is the one to change the file again with
    let AiFileToolOutput::EditFile {
        version: edited, ..
    } = run(&files, edit(Some(version(&files, "workspace/note.md")))).unwrap()
    else {
        panic!("not an edit")
    };
    let AiFileToolOutput::WriteFile {
        version: written, ..
    } = run(
        &files,
        serde_json::json!({
            "operation": "writeFile", "path": "workspace/note.md", "content": "new",
            "readVersion": edited,
        }),
    )
    .unwrap()
    else {
        panic!("not a write")
    };
    assert_eq!(written, version(&files, "workspace/note.md"));
    // a new file needs none
    run(
        &files,
        serde_json::json!({"operation": "writeFile", "path": "workspace/fresh.md", "content": "x"}),
    )
    .unwrap();
}

#[test]
fn several_edits_apply_in_turn_or_not_at_all() {
    let edits = |pairs: &[(&str, &str)]| -> Vec<TextEdit> {
        pairs
            .iter()
            .map(|(old, new)| TextEdit {
                old_text: (*old).into(),
                new_text: (*new).into(),
                replace_all: false,
            })
            .collect()
    };
    // each edit sees the result of the one before
    assert_eq!(
        apply_edits("a b c", &edits(&[("a", "x"), ("x b", "y")])).unwrap(),
        ("y c".into(), 2)
    );
    let error = apply_edits("a b c", &edits(&[("a", "x"), ("z", "y")]))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Edit 2 of 2") && error.contains("not found"),
        "{error}"
    );
    assert!(apply_edits("a", &[]).is_err());

    let (dir, files) = fixture("ai_files_multi_edit");
    let path = dir.join("workspace/code.rs");
    fs::write(&path, "fn a() {}\nfn b() {}\n").unwrap();
    let error = message(run(
        &files,
        serde_json::json!({
            "operation": "editFile", "path": "workspace/code.rs",
            "edits": [{"oldText": "fn a", "newText": "fn first"}, {"oldText": "fn c", "newText": "fn third"}],
            "readVersion": version(&files, "workspace/code.rs"),
        }),
    ));
    assert!(error.contains("no edit was made"), "{error}");
    assert_eq!(fs::read_to_string(&path).unwrap(), "fn a() {}\nfn b() {}\n");
    let output = run(
        &files,
        serde_json::json!({
            "operation": "editFile", "path": "workspace/code.rs",
            "edits": [{"oldText": "fn a", "newText": "fn first"}, {"oldText": "fn b", "newText": "fn second"}],
            "readVersion": version(&files, "workspace/code.rs"),
        }),
    )
    .unwrap();
    assert!(matches!(
        output,
        AiFileToolOutput::EditFile {
            replacement_count: 2,
            ..
        }
    ));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "fn first() {}\nfn second() {}\n"
    );
}

#[test]
fn hidden_files_are_listed_and_searched() {
    let (dir, files) = fixture("ai_files_dotfiles");
    fs::create_dir_all(dir.join("site/.github/workflows")).unwrap();
    fs::write(dir.join("site/.github/workflows/ci.yml"), "on: push\n").unwrap();
    fs::write(dir.join("site/.editorconfig"), "root = true\n").unwrap();
    fs::create_dir_all(dir.join("site/.git")).unwrap();
    fs::write(dir.join("site/.git/HEAD"), "push\n").unwrap();

    let AiFileToolOutput::ListDir { entries, .. } = run(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/site", "depth": 3}),
    )
    .unwrap() else {
        panic!("not a listing")
    };
    assert_eq!(
        entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
        [
            "projects/site/.editorconfig",
            "projects/site/.github/",
            "projects/site/.github/workflows/",
            "projects/site/.github/workflows/ci.yml",
        ]
    );
    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "path": "projects/site", "query": "push"}),
    )
    .unwrap() else {
        panic!("not a search")
    };
    assert_eq!(
        matches.iter().map(|m| m.path.as_str()).collect::<Vec<_>>(),
        ["projects/site/.github/workflows/ci.yml"]
    );
}

fn listing(files: &ConversationFiles, request: serde_json::Value) -> (Vec<DirEntry>, usize) {
    let AiFileToolOutput::ListDir {
        entries,
        ignored_file_count,
        ..
    } = run(files, request).unwrap()
    else {
        panic!("not a listing")
    };
    (entries, ignored_file_count)
}

fn sensitive_config(access: &str) -> std::sync::Arc<serde_json::Value> {
    std::sync::Arc::new(serde_json::json!({
        "tools": { "sources": {}, "sensitiveFiles": { "access": access } }
    }))
}

#[test]
fn a_listing_names_the_folders_it_does_not_go_into() {
    let (dir, files) = fixture("ai_files_list_skipped");
    fs::write(dir.join("site/.gitignore"), "build/\n*.log\n.env\n").unwrap();
    fs::create_dir_all(dir.join("site/build")).unwrap();
    fs::write(dir.join("site/build/out.js"), "").unwrap();
    fs::create_dir_all(dir.join("site/node_modules/lib")).unwrap();
    fs::write(dir.join("site/node_modules/lib/index.js"), "").unwrap();
    fs::create_dir_all(dir.join("site/src/deep")).unwrap();
    fs::write(dir.join("site/src/main.rs"), "fn main() {}\n").unwrap();
    fs::write(dir.join("site/src/deep/a.rs"), "").unwrap();
    fs::write(dir.join("site/src/deep/b.rs"), "").unwrap();
    fs::write(dir.join("site/debug.log"), "").unwrap();
    fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
    fs::write(dir.join("site/.DS_Store"), "").unwrap();
    fs::write(dir.join("site/~$report.docx"), "").unwrap();

    let request = serde_json::json!({"operation": "listDir", "path": "projects/site", "depth": 2});
    let (entries, ignored_file_count) = listing(&files, request);
    let shown: Vec<_> = entries
        .iter()
        .map(|entry| {
            (
                entry.path.as_str(),
                entry.skipped,
                entry.item_count,
                entry.is_sensitive,
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            ("projects/site/.env", None, None, true),
            ("projects/site/.gitignore", None, None, false),
            (
                "projects/site/build/",
                Some(SkippedFolder::Ignored),
                Some(1),
                false
            ),
            (
                "projects/site/node_modules/",
                Some(SkippedFolder::Generated),
                Some(1),
                false
            ),
            ("projects/site/src/", None, None, false),
            ("projects/site/src/deep/", None, Some(2), false),
            ("projects/site/src/main.rs", None, None, false),
        ]
    );
    // debug.log is ignored: counted, not named
    assert_eq!(ignored_file_count, 1);
    let main = entries
        .iter()
        .find(|e| e.path.ends_with("main.rs"))
        .unwrap();
    assert_eq!(main.size, Some(13));
    assert!(main.modified_at.is_some());

    // with the ignored files, only the generated folder stays closed
    let (entries, ignored_file_count) = listing(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/site", "includeIgnored": true}),
    );
    assert_eq!(ignored_file_count, 0);
    assert_eq!(
        entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
        [
            "projects/site/.env",
            "projects/site/.gitignore",
            "projects/site/build/",
            "projects/site/debug.log",
            "projects/site/node_modules/",
            "projects/site/src/",
        ]
    );
    let skipped: Vec<_> = entries.iter().filter_map(|e| e.skipped).collect();
    assert_eq!(skipped, [SkippedFolder::Generated]);

    // a generated folder is listed when asked for itself
    let (entries, _) = listing(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/site/node_modules"}),
    );
    assert_eq!(entries[0].path, "projects/site/node_modules/lib/");
}

#[test]
fn a_pattern_lists_ignored_files_that_may_hold_secrets() {
    let (dir, files) = fixture("ai_files_list_pattern_secrets");
    fs::write(dir.join("site/.gitignore"), ".env*\n").unwrap();
    fs::write(dir.join("site/.env"), "A=1\n").unwrap();
    fs::write(dir.join("site/.env.example"), "A=\n").unwrap();
    let (entries, ignored_file_count) = listing(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/site", "pattern": ".env*"}),
    );
    assert_eq!(
        entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
        ["projects/site/.env"]
    );
    assert_eq!(ignored_file_count, 1);
}

#[test]
fn files_that_may_hold_secrets_follow_the_settings() {
    let (dir, files) = fixture("ai_files_sensitive_deny");
    fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
    fs::create_dir_all(dir.join("site/.ssh")).unwrap();
    fs::write(dir.join("site/.ssh/config"), "Host x\n").unwrap();
    fs::write(dir.join("site/notes.md"), "plain\n").unwrap();
    fs::write(dir.join("site/link"), "").unwrap();

    // asking is the webview's: here the file is read
    run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/site/.env"}),
    )
    .unwrap();

    let files = files.with_config(sensitive_config("deny"));
    for request in [
        serde_json::json!({"operation": "readFile", "path": "projects/site/.env"}),
        serde_json::json!({"operation": "readFile", "path": "projects/site/.ssh/config"}),
        serde_json::json!({"operation": "listDir", "path": "projects/site/.ssh"}),
        serde_json::json!({"operation": "writeFile", "path": "projects/site/.env.local", "content": "A=1", "createOnly": true}),
        serde_json::json!({"operation": "movePath", "from": "projects/site/notes.md", "to": "projects/site/secrets.md"}),
        serde_json::json!({"operation": "deletePath", "path": "projects/site/.env"}),
    ] {
        let error = message(run(&files, request.clone()));
        assert!(error.contains("passwords or keys"), "{request}: {error}");
    }
    assert!(dir.join("site/.env").exists());
    // the name is still listed, so that the model does not make another
    let (entries, _) = listing(
        &files,
        serde_json::json!({"operation": "listDir", "path": "projects/site"}),
    );
    assert!(entries
        .iter()
        .any(|entry| entry.path == "projects/site/.env" && entry.is_sensitive));
    run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/site/notes.md"}),
    )
    .unwrap();
}

#[cfg(unix)]
#[test]
fn a_link_to_a_file_that_may_hold_secrets_is_refused_when_denied() {
    let (dir, files) = fixture("ai_files_sensitive_link");
    fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
    std::os::unix::fs::symlink(dir.join("site/.env"), dir.join("site/settings.txt")).unwrap();
    let files = files.with_config(sensitive_config("deny"));
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/site/settings.txt"}),
    ));
    assert!(error.contains("passwords or keys"), "{error}");
}

#[cfg(unix)]
#[test]
fn a_link_to_a_file_that_may_hold_secrets_names_that_file_when_asked() {
    let (dir, files) = fixture("ai_files_sensitive_link_ask");
    fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
    std::os::unix::fs::symlink(dir.join("site/.env"), dir.join("site/settings.txt")).unwrap();
    // the webview asks by the path the model names, so the link is refused
    let files = files.with_config(sensitive_config("ask"));
    let error = message(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/site/settings.txt"}),
    ));
    assert!(error.contains("link to projects/site/.env"), "{error}");
    let files = files.with_config(sensitive_config("allow"));
    assert!(run(
        &files,
        serde_json::json!({"operation": "readFile", "path": "projects/site/settings.txt"}),
    )
    .is_ok());
}

#[cfg(unix)]
#[test]
fn a_search_and_a_listing_take_a_link_to_a_secret_for_the_secret() {
    for access in ["ask", "deny"] {
        let (dir, files) = fixture(&format!("ai_files_sensitive_link_search_{access}"));
        fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
        std::os::unix::fs::symlink(dir.join("site/.env"), dir.join("site/settings.txt")).unwrap();
        let files = files.with_config(sensitive_config(access));
        let AiFileToolOutput::SearchFiles { matches, .. } = run(
            &files,
            serde_json::json!({"operation": "searchFiles", "path": "projects/site", "query": "TOKEN"}),
        )
        .unwrap() else {
            panic!("not a search")
        };
        assert!(matches.is_empty(), "{access}: {matches:?}");
        let AiFileToolOutput::ListDir { entries, .. } = run(
            &files,
            serde_json::json!({"operation": "listDir", "path": "projects/site"}),
        )
        .unwrap() else {
            panic!("not a listing")
        };
        assert!(entries
            .iter()
            .any(|entry| entry.path == "projects/site/settings.txt" && entry.is_sensitive));
    }
}

#[test]
fn a_folder_holding_a_repository_is_neither_deleted_nor_moved() {
    let (dir, files) = fixture("ai_files_nested_repository");
    fs::create_dir_all(dir.join("workspace/vendor/lib/.git")).unwrap();
    fs::write(dir.join("workspace/vendor/lib/.git/HEAD"), "ref").unwrap();
    for request in [
        serde_json::json!({"operation": "deletePath", "path": "workspace/vendor"}),
        serde_json::json!({"operation": "movePath", "from": "workspace/vendor", "to": "workspace/moved"}),
    ] {
        let error = message(run(&files, request));
        assert!(error.contains("git repository"), "{error}");
    }
    assert!(dir.join("workspace/vendor/lib/.git/HEAD").is_file());
    fs::create_dir_all(dir.join("workspace/plain/sub")).unwrap();
    assert!(run(
        &files,
        serde_json::json!({"operation": "deletePath", "path": "workspace/plain"}),
    )
    .is_ok());
}

#[test]
fn a_search_leaves_out_what_files_with_secrets_hold() {
    let (dir, files) = fixture("ai_files_sensitive_search");
    fs::write(dir.join("site/.env"), "TOKEN=secret\n").unwrap();
    fs::write(dir.join("site/app.js"), "const TOKEN = env()\n").unwrap();
    let query =
        serde_json::json!({"operation": "searchFiles", "path": "projects/site", "query": "TOKEN"});
    let search = |files: &ConversationFiles| {
        let AiFileToolOutput::SearchFiles {
            matches,
            skipped_sensitive,
            ..
        } = run(files, query.clone()).unwrap()
        else {
            panic!("not a search")
        };
        (
            matches.into_iter().map(|m| m.path).collect::<Vec<_>>(),
            skipped_sensitive,
        )
    };

    assert_eq!(
        search(&files),
        (
            vec!["projects/site/app.js".to_string()],
            vec!["projects/site/.env".to_string()]
        )
    );
    let files = files.with_config(sensitive_config("deny"));
    assert_eq!(
        search(&files),
        (vec!["projects/site/app.js".to_string()], vec![])
    );
    let files = files.with_config(sensitive_config("allow"));
    assert_eq!(
        search(&files),
        (
            vec![
                "projects/site/.env".to_string(),
                "projects/site/app.js".to_string()
            ],
            vec![]
        )
    );
    // names are found whatever the setting
    let files = files.with_config(sensitive_config("deny"));
    let AiFileToolOutput::SearchFiles { matches, .. } = run(
        &files,
        serde_json::json!({"operation": "searchFiles", "path": "projects/site", "namePattern": ".env"}),
    )
    .unwrap() else {
        panic!("not a search")
    };
    assert_eq!(matches.len(), 1);
}

#[test]
fn profile_command_file_access_matches_the_shared_cases() {
    use super::files::{
        ProfileCommandFilePolicy, ProfileCommandFilesAccess, ProfileCommandProjectAccess,
    };
    use serde_json::{json, Value};
    use std::collections::HashMap;

    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../../packages/shared/fixtures/profile-command-access.json"
    ))
    .unwrap();
    assert_eq!(
        json!(ProfileCommandFilePolicy::from_operation_config(&json!({})).profile_files_access),
        fixtures["defaultProfileFilesAccess"]
    );
    let dir = TestDir::new("profile-command-files");
    for entry in fixtures["files"].as_array().unwrap() {
        let mut project = root("projects/work", &dir, Allow, Allow);
        if let Some(permission) = entry.get("profile") {
            let permission: ProjectPermission = serde_json::from_value(permission.clone()).unwrap();
            project.read = permission.read;
            project.write = permission.write;
            project.delete = permission.delete;
        }
        let mut project_permissions = HashMap::new();
        if let Some(access) = entry["access"].as_str() {
            let parsed: ProfileCommandProjectAccess =
                serde_json::from_value(json!(access)).unwrap();
            project_permissions.insert("work".to_string(), parsed);
        }
        let policy = ProfileCommandFilePolicy {
            profile_files_access: ProfileCommandFilesAccess::None,
            project_permissions,
        };
        let files = ConversationFiles::from_roots(vec![project]).for_profile_command(&policy);
        let access: Vec<_> = files
            .roots()
            .iter()
            .flat_map(|root| [&root.read, &root.write, &root.delete])
            .collect();
        assert_eq!(json!(access), entry["expected"], "{entry}");
    }

    let files = || ConversationFiles::from_roots(vec![root("workspace", &dir, Allow, Allow)]);
    for (index, entry) in fixtures["profileFiles"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let access: ProfileCommandFilesAccess =
            serde_json::from_value(entry["access"].clone()).unwrap();
        let policy = ProfileCommandFilePolicy {
            profile_files_access: access,
            project_permissions: HashMap::new(),
        };
        let path = format!("file-{index}.txt");
        if entry["createOnly"] != true {
            fs::write(dir.join(&path), "original").unwrap();
        }
        let path = format!("workspace/{path}");
        let scoped = files().for_profile_command(&policy);
        let read_version = match run(&scoped, json!({"operation": "readFile", "path": path})) {
            Ok(AiFileToolOutput::ReadFile { version, .. }) => version,
            _ => None,
        };
        let request = match entry["operation"].as_str().unwrap() {
            "readFile" => json!({"operation": "readFile", "path": path}),
            "writeFile" => json!({"operation": "writeFile", "path": path, "content": "new",
                "createOnly": entry["createOnly"], "readVersion": read_version}),
            "editFile" => json!({"operation": "editFile", "path": path,
                "edits": [{"oldText": "original", "newText": "new"}], "readVersion": read_version}),
            "deletePath" => json!({"operation": "deletePath", "path": path}),
            "movePath" => {
                json!({"operation": "movePath", "from": path, "to": format!("workspace/moved-{index}.txt")})
            }
            _ => unreachable!(),
        };
        assert_eq!(
            run(&scoped, request).is_ok(),
            entry["expected"] == true,
            "{entry}"
        );
    }
    fs::write(dir.join(".env"), "secret").unwrap();
    let default_policy = ProfileCommandFilePolicy::default();
    for entry in fixtures["sensitiveFiles"].as_array().unwrap() {
        let files = files()
            .with_config(std::sync::Arc::new(json!({
                "tools": { "sensitiveFiles": { "access": entry["access"] } }
            })))
            .for_profile_command(&default_policy);
        assert_eq!(
            run(
                &files,
                json!({"operation": "readFile", "path": "workspace/.env"})
            )
            .is_ok(),
            entry["expected"] == true,
            "{entry}"
        );
    }
}
