//! Per-user dashboard layout persistence.
//!
//! The WebUI's dashboard layout — which widgets are visible, their order,
//! width/presentation, density, and the named custom views — used to live only
//! in `localStorage`, so the same account saw a different dashboard on every
//! browser and lost its arrangement when site data was cleared. This module
//! stores one layout document **per username** on the appliance so the layout
//! follows the account instead of the browser profile.
//!
//! Design notes (see `dashboard.layout.get` / `dashboard.layout.set` in
//! `router/system.rs`):
//!
//! - **Keyed by username, never by a param.** The RPC arms take the name from
//!   the authenticated [`crate::settings`]-adjacent session, so a caller can
//!   only read or overwrite its own dashboard. Nothing in the request names
//!   another user, so no per-role gate is needed to protect someone else's
//!   layout — an Operator saving their dashboard cannot touch the Admin's.
//! - **The document is opaque.** The client owns the schema (currently a
//!   versioned `DashboardPreferences` object) and may bump its version without
//!   an engine change; the engine only requires a JSON object at the root and
//!   enforces [`DASHBOARD_LAYOUT_MAX_BYTES`]. A malformed document therefore
//!   degrades to "the client falls back to its own defaults", never to an
//!   engine-side parse failure.
//! - **Not a field on `Settings`.** `Settings` is a single admin-owned file
//!   whose contents are served by `system.settings.get` on every login: a
//!   large blob there would ride along on every settings read, and a corrupt
//!   layout in that file would sit next to the values the settings and
//!   authentication paths depend on. A separate store confines the blast
//!   radius: a corrupt store means "no saved dashboards", and login is
//!   untouched.
//! - **Bounded.** Per document, and therefore per file (one document per
//!   username), the worst case is [`DASHBOARD_LAYOUT_MAX_BYTES`]. The write
//!   path rejects anything larger *before* touching disk.
//! - **Crash-safe.** Reads go through
//!   [`atnas_common::load_singleton_or_recover`] (a corrupt file is moved aside
//!   and logged, exactly like every other singleton in the engine) and writes
//!   are temp-file-plus-rename, so a partially written file is never observed.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use tokio::sync::Mutex;
use tracing::debug;

/// Hard cap on one stored layout document, measured on the compact JSON bytes
/// the engine would actually write (not on whatever the client counted, so
/// whitespace cannot be used to smuggle a larger document past the limit).
///
/// A full 12-column layout with all sixteen widgets is roughly 2 KiB, so this
/// leaves room for the views a normal operator builds while keeping the file
/// trivially small. A document over the cap is rejected outright — nothing is
/// written, and the caller keeps its local copy.
pub const DASHBOARD_LAYOUT_MAX_BYTES: usize = 16 * 1024;

/// Longest username accepted as a store key. Usernames are validated at account
/// creation; this only bounds the key so a malformed session cannot make the
/// in-memory map grow without limit.
const USERNAME_MAX_CHARS: usize = 128;

/// Path of the per-user layout store, alongside the other engine singletons.
const STORE_PATH: &str = "/var/lib/atnas/dashboard-layouts.json";

/// Schema version of the store *envelope* (not of the client's layout
/// document). Bumped only if the envelope shape below changes.
const STORE_VERSION: u32 = 1;

/// Serializes the read-modify-write cycle on the store file. Two saves racing
/// would otherwise both read the same snapshot and the second would drop the
/// first user's entry.
static STORE_LOCK: Mutex<()> = Mutex::const_new(());

/// One saved layout document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DashboardLayout {
    /// Opaque, client-owned layout document. Stored verbatim; the engine never
    /// interprets it.
    pub layout: Value,
    /// Unix seconds when this document was last written.
    pub updated_at: u64,
}

/// Result of `dashboard.layout.get` and `dashboard.layout.set`.
///
/// Both fields are `None` together: either the user has a saved layout or they
/// have never saved one (the client then keeps working from its own defaults).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DashboardLayoutSnapshot {
    /// The saved layout document, or `None` when this user never saved one.
    pub layout: Option<Value>,
    /// Unix seconds of the last save; `None` when `layout` is `None`.
    pub updated_at: Option<u64>,
}

impl From<Option<DashboardLayout>> for DashboardLayoutSnapshot {
    fn from(saved: Option<DashboardLayout>) -> Self {
        match saved {
            Some(saved) => Self {
                layout: Some(saved.layout),
                updated_at: Some(saved.updated_at),
            },
            None => Self {
                layout: None,
                updated_at: None,
            },
        }
    }
}

/// Params for `dashboard.layout.set`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct DashboardLayoutUpdate {
    /// The complete layout document to store. Must be a JSON object; rejected
    /// with an error when its compact JSON exceeds
    /// [`DASHBOARD_LAYOUT_MAX_BYTES`].
    pub layout: Value,
}

/// On-disk envelope: one document per username.
#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    /// Envelope version; tolerated missing/unknown on read so an older file
    /// still loads and is rewritten at the current version on the next save.
    #[serde(default)]
    version: u32,
    #[serde(default)]
    layouts: BTreeMap<String, DashboardLayout>,
}

/// Validate one layout document before it is written, returning its compact
/// serialized size in bytes on success.
///
/// Pure, so the size and shape rules are testable without touching disk.
pub fn validate_dashboard_layout(layout: &Value) -> Result<usize, String> {
    if !layout.is_object() {
        return Err("dashboard layout must be a JSON object".to_string());
    }
    let bytes = serde_json::to_vec(layout)
        .map_err(|error| format!("dashboard layout is not serializable: {error}"))?;
    if bytes.len() > DASHBOARD_LAYOUT_MAX_BYTES {
        return Err(format!(
            "dashboard layout is too large ({} bytes > {} bytes)",
            bytes.len(),
            DASHBOARD_LAYOUT_MAX_BYTES
        ));
    }
    Ok(bytes.len())
}

/// A username is a store key, not free-form text: reject the empty string and
/// anything long enough to make the map a liability.
fn validate_username(username: &str) -> Result<(), String> {
    if username.trim().is_empty() {
        return Err("dashboard layout requires an authenticated username".to_string());
    }
    if username.chars().count() > USERNAME_MAX_CHARS {
        return Err(format!(
            "dashboard layout username is too long ({} > {USERNAME_MAX_CHARS} characters)",
            username.chars().count()
        ));
    }
    Ok(())
}

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Read the store, recovering from a missing or corrupt file the same way the
/// rest of the engine's singletons do.
async fn load_store(path: &Path) -> StoreFile {
    atnas_common::load_singleton_or_recover(path).await
}

/// Write the store atomically: temp file in the same directory, then rename.
/// A crash mid-write leaves the previous version intact.
async fn save_store(path: &Path, store: &StoreFile) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|error| format!("create {}: {error}", dir.display()))?;
    }
    let json = serde_json::to_string_pretty(store)
        .map_err(|error| format!("serialize dashboard layouts: {error}"))?;
    let temp = path.with_extension("tmp");
    tokio::fs::write(&temp, json)
        .await
        .map_err(|error| format!("write {}: {error}", temp.display()))?;
    tokio::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))
        .await
        .map_err(|error| format!("chmod {}: {error}", temp.display()))?;
    tokio::fs::rename(&temp, path)
        .await
        .map_err(|error| format!("replace {}: {error}", path.display()))?;
    Ok(())
}

/// The signed-in user's saved layout, or `None` when they have never saved one.
pub async fn get(username: &str) -> Result<Option<DashboardLayout>, String> {
    get_from(Path::new(STORE_PATH), username).await
}

/// Persist the signed-in user's layout. Nothing is written when validation
/// fails, so an oversized payload cannot truncate or replace an existing one.
pub async fn set(username: &str, layout: Value) -> Result<DashboardLayout, String> {
    set_at(Path::new(STORE_PATH), username, layout).await
}

async fn get_from(path: &Path, username: &str) -> Result<Option<DashboardLayout>, String> {
    validate_username(username)?;
    let store = load_store(path).await;
    Ok(store.layouts.get(username).cloned())
}

async fn set_at(path: &Path, username: &str, layout: Value) -> Result<DashboardLayout, String> {
    validate_username(username)?;
    let bytes = validate_dashboard_layout(&layout)?;
    let _guard = STORE_LOCK.lock().await;
    let mut store = load_store(path).await;
    store.version = STORE_VERSION;
    let saved = DashboardLayout {
        layout,
        updated_at: now_unix(),
    };
    store.layouts.insert(username.to_string(), saved.clone());
    save_store(path, &store).await?;
    debug!("saved dashboard layout for {username} ({bytes} bytes)");
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    async fn temp_store() -> (TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("dashboard-layouts.json");
        (dir, path)
    }

    #[tokio::test]
    async fn missing_store_has_no_layout_for_anyone() {
        let (_dir, path) = temp_store().await;
        assert!(get_from(&path, "alice").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn save_then_load_round_trips_and_is_isolated_per_user() {
        let (_dir, path) = temp_store().await;
        let alice = json!({"version": 7, "preset": "custom"});
        let bob = json!({"version": 7, "preset": "storage"});

        let saved = set_at(&path, "alice", alice.clone()).await.unwrap();
        assert_eq!(saved.layout, alice);
        assert!(saved.updated_at > 0);
        set_at(&path, "bob", bob.clone()).await.unwrap();

        assert_eq!(
            get_from(&path, "alice").await.unwrap().unwrap().layout,
            alice
        );
        assert_eq!(get_from(&path, "bob").await.unwrap().unwrap().layout, bob);
        assert!(get_from(&path, "carol").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn saving_one_user_keeps_every_other_users_layout() {
        let (_dir, path) = temp_store().await;
        set_at(&path, "alice", json!({"a": 1})).await.unwrap();
        set_at(&path, "bob", json!({"b": 2})).await.unwrap();
        set_at(&path, "alice", json!({"a": 3})).await.unwrap();

        assert_eq!(
            get_from(&path, "alice").await.unwrap().unwrap().layout,
            json!({"a": 3})
        );
        assert_eq!(
            get_from(&path, "bob").await.unwrap().unwrap().layout,
            json!({"b": 2})
        );
    }

    #[tokio::test]
    async fn a_document_at_the_cap_is_accepted_and_one_byte_more_is_not() {
        let cap = DASHBOARD_LAYOUT_MAX_BYTES;
        // `{"pad":""}` is ten bytes of JSON, so pad fills exactly up to the cap.
        let overhead = serde_json::to_vec(&json!({"pad": ""})).unwrap().len();
        assert_eq!(overhead, 10);

        let at_cap = json!({"pad": "a".repeat(cap - overhead)});
        assert_eq!(serde_json::to_vec(&at_cap).unwrap().len(), cap);
        assert_eq!(validate_dashboard_layout(&at_cap).unwrap(), cap);

        let over_cap = json!({"pad": "a".repeat(cap - overhead + 1)});
        let error = validate_dashboard_layout(&over_cap).unwrap_err();
        assert!(error.contains("too large"), "unexpected error: {error}");
        assert!(
            error.contains(&cap.to_string()),
            "the error must name the limit: {error}"
        );
    }

    #[tokio::test]
    async fn an_oversized_document_is_rejected_without_replacing_the_stored_one() {
        let (_dir, path) = temp_store().await;
        let original = json!({"version": 7});
        set_at(&path, "alice", original.clone()).await.unwrap();

        let oversized = json!({"pad": "x".repeat(DASHBOARD_LAYOUT_MAX_BYTES)});
        assert!(set_at(&path, "alice", oversized).await.is_err());
        // The previous document is still there, byte for byte.
        assert_eq!(
            get_from(&path, "alice").await.unwrap().unwrap().layout,
            original
        );
    }

    #[tokio::test]
    async fn an_oversized_document_never_creates_the_store_file() {
        let (_dir, path) = temp_store().await;
        let oversized = json!({"pad": "x".repeat(DASHBOARD_LAYOUT_MAX_BYTES)});
        assert!(set_at(&path, "alice", oversized).await.is_err());
        assert!(
            !path.exists(),
            "nothing may be written for a rejected payload"
        );
    }

    #[test]
    fn only_json_objects_are_accepted_as_layouts() {
        assert!(validate_dashboard_layout(&json!({})).is_ok());
        for invalid in [json!(null), json!("layout"), json!([1, 2, 3]), json!(7)] {
            let error = validate_dashboard_layout(&invalid).unwrap_err();
            assert!(error.contains("JSON object"), "unexpected error: {error}");
        }
    }

    #[tokio::test]
    async fn empty_and_absurdly_long_usernames_are_rejected() {
        let (_dir, path) = temp_store().await;
        assert!(set_at(&path, "", json!({})).await.is_err());
        assert!(set_at(&path, "   ", json!({})).await.is_err());
        assert!(get_from(&path, "").await.is_err());
        let long = "u".repeat(USERNAME_MAX_CHARS + 1);
        let error = set_at(&path, &long, json!({})).await.unwrap_err();
        assert!(error.contains("too long"), "unexpected error: {error}");
    }

    #[tokio::test]
    async fn a_corrupt_store_is_recovered_and_can_be_rewritten() {
        let (_dir, path) = temp_store().await;
        tokio::fs::write(&path, b"this is not json").await.unwrap();

        // Reading recovers to "no layouts" instead of failing the RPC.
        assert!(get_from(&path, "alice").await.unwrap().is_none());
        // The corrupt file is preserved next to the store, not overwritten.
        let backup_prefix = "dashboard-layouts.json.corrupt.";
        let mut found_backup = false;
        let mut entries = tokio::fs::read_dir(path.parent().unwrap()).await.unwrap();
        while let Ok(Some(entry)) = entries.next_entry().await {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with(backup_prefix)
            {
                found_backup = true;
            }
        }
        assert!(found_backup, "expected a {backup_prefix}<ts> backup");

        let saved = set_at(&path, "alice", json!({"version": 7})).await.unwrap();
        assert_eq!(
            saved.updated_at,
            get_from(&path, "alice").await.unwrap().unwrap().updated_at
        );
    }

    #[tokio::test]
    async fn the_store_file_records_the_envelope_version() {
        let (_dir, path) = temp_store().await;
        set_at(&path, "alice", json!({"version": 7})).await.unwrap();
        let raw = tokio::fs::read_to_string(&path).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed["version"], json!(STORE_VERSION));
        assert!(parsed["layouts"]["alice"]["layout"].is_object());
        assert!(parsed["layouts"]["alice"]["updated_at"].as_u64().unwrap() > 0);
    }

    #[test]
    fn snapshots_map_both_fields_together() {
        let empty = DashboardLayoutSnapshot::from(None);
        assert_eq!(empty.layout, None);
        assert_eq!(empty.updated_at, None);

        let filled = DashboardLayoutSnapshot::from(Some(DashboardLayout {
            layout: json!({"version": 7}),
            updated_at: 42,
        }));
        assert_eq!(filled.layout, Some(json!({"version": 7})));
        assert_eq!(filled.updated_at, Some(42));
    }
}
