fn main() {
    let now = std::process::Command::new("date")
        .args(["-u", "+%Y-%m-%dT%H:%M:%SZ"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=ATNAS_BUILD_DATE={}", now.trim());

    // Bake the git commit this engine was built from into the binary as
    // `ATNAS_GIT_SHA`, readable at runtime via `option_env!`. The engine
    // already relied on this for telemetry, but only `atnas-system`'s
    // build.rs emitted it — so a plain `cargo build` of `atnas-engine`
    // left `option_env!("ATNAS_GIT_SHA")` as `None` in *this* crate, and
    // `/health` / `--version` couldn't report the commit. Emit it here too
    // so cargo dev builds carry the SHA, not just Nix builds.
    //
    // Sources, in priority order (mirrors atnas-system/build.rs):
    //   1. `ATNAS_GIT_SHA` env var — Nix passes the flake rev (mkEngine),
    //      the only source that works in the sandbox (no .git there).
    //   2. `git rev-parse HEAD` — local cargo builds outside Nix.
    // On total failure the SHA is just absent; builds always succeed.
    // The rev this binary was built from. Nix used to export it as
    // `NASTY_GIT_SHA`; accept both spellings so a not-yet-updated
    // derivation still bakes a rev in.
    let sha = std::env::var("ATNAS_GIT_SHA")
        .or_else(|_| std::env::var("NASTY_GIT_SHA"))
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::process::Command::new("git")
                .args(["rev-parse", "HEAD"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });
    if let Some(sha) = sha {
        println!("cargo:rustc-env=ATNAS_GIT_SHA={sha}");
    }
    println!("cargo:rerun-if-env-changed=ATNAS_GIT_SHA");
    println!("cargo:rerun-if-env-changed=NASTY_GIT_SHA");
}
