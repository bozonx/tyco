#!/usr/bin/env python3
"""Build an embedded executable or AppImage against the Ubuntu glibc baseline."""

import argparse
import hashlib
import json
import os
import subprocess

from vmlib import ROOT, desktop_smoke_image, run, sha256


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default=desktop_smoke_image())
    parser.add_argument(
        "--release",
        action="store_true",
        help="Build the production profile without WebDriver automation",
    )
    parser.add_argument(
        "--no-bundle",
        action="store_true",
        help="Build an embedded executable without packaging",
    )
    args = parser.parse_args()
    profile = "release" if args.release else "debug"
    home = (ROOT / "dev_files/vm/build-home").resolve()
    home.mkdir(parents=True, exist_ok=True)
    target = ROOT / "src-tauri/target/container"
    bundle_dir = target / profile / "bundle/appimage"
    existing_bundles = {}
    for path in bundle_dir.glob("*.AppImage"):
        stat = path.stat()
        existing_bundles[path] = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
    bundle_preflight = [] if args.no_bundle else [
        "command -v patchelf > /dev/null || "
        "{ echo 'Rebuild the desktop-smoke image with patchelf before bundling an AppImage' >&2; exit 1; }"
    ]
    script = " && ".join(
        [
            *bundle_preflight,
            'mkdir -p "$HOME/bin"',
            'corepack enable --install-directory "$HOME/bin"',
            'export PATH="$HOME/bin:$PATH"',
            "cargo build --manifest-path src-tauri/Cargo.toml --locked -p tyco-ctl"
            + (" --release" if args.release else ""),
            "pnpm tauri:build "
            + ("" if args.release else "--debug ")
            + ("--no-bundle" if args.no_bundle else "--bundles appimage"),
        ]
    )
    source_commit = run(["git", "rev-parse", "HEAD"], cwd=ROOT).strip()
    source_diff_before = hashlib.sha256(
        run(["git", "diff", "HEAD", "--binary"], cwd=ROOT).encode()
    ).hexdigest()
    subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--init",
            "--ipc=host",
            "--user",
            f"{os.getuid()}:{os.getgid()}",
            "--env",
            f"HOME={home}",
            "--env",
            f"CARGO_HOME={home / '.cargo'}",
            "--env",
            f"CARGO_TARGET_DIR={target}",
            "--env",
            "COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
            "--env",
            "APPIMAGE_EXTRACT_AND_RUN=1",
            "--env",
            "CARGO_BUILD_JOBS=2",
            "--volume",
            f"{ROOT}:{ROOT}",
            "--volume",
            f"{home}:{home}",
            "--workdir",
            str(ROOT),
            args.image,
            "bash",
            "-c",
            script,
        ],
        check=True,
    )
    if args.no_bundle:
        artifacts = [target / profile / "tyco"]
    else:
        artifacts = []
        for artifact in bundle_dir.glob("*.AppImage"):
            stat = artifact.stat()
            if existing_bundles.get(artifact) != (stat.st_ino, stat.st_mtime_ns, stat.st_size):
                artifacts.append(artifact)
        if len(artifacts) != 1:
            raise SystemExit(f"Expected one newly built AppImage, got {len(artifacts)}")
    cli_hash = sha256(target / profile / "tyco-ctl")
    for artifact in artifacts:
        metadata = {
            "profile": profile,
            "artifactSha256": sha256(artifact),
            "cliSha256": cli_hash,
            "containerImage": args.image,
            "sourceCommit": source_commit,
            "sourceDiffBeforeSha256": source_diff_before,
            "containerImageId": run(
                ["docker", "image", "inspect", args.image, "--format", "{{.Id}}"],
                cwd=ROOT,
            ).strip(),
            "sourceDiffAfterSha256": hashlib.sha256(
                run(["git", "diff", "HEAD", "--binary"], cwd=ROOT).encode()
            ).hexdigest(),
        }
        artifact.with_name(artifact.name + ".build.json").write_text(
            json.dumps(metadata, indent=2) + "\n"
        )
    if args.no_bundle:
        print(f"Executable: {target / profile / 'tyco'}")
    else:
        print(f"AppImage directory: {target / profile / 'bundle/appimage'}")
    print(f"CLI: {target / profile / 'tyco-ctl'}")


if __name__ == "__main__":
    main()
