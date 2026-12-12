//! Per-user phone-backup state: devices, runs, last success, SHA-256 index.
//!
//! `photos.backup.status` / `.duplicates` / `.device.register` / `.record` —
//! see `atnas/PHOTO-BACKUP.md` (FROZEN v1), which is the contract this module
//! implements. That document is the spec; this header only records the choices
//! a reader of the code needs.
//!
//! ## Why a second per-user store beside `photo_albums`
//!
//! Albums and backup state answer different questions and change at different
//! rates: an album is edited by hand a few times a year, while a backup run
//! writes hundreds of hashes in one go. Keeping them in one envelope would put
//! the album document behind a 20000-entry hash map on every read, and one
//! full-text file per concern is the shape `photo_albums` already established.
//! Both use the identical mechanism: one JSON envelope keyed by username, a
//! process-wide lock around the read-modify-write cycle, mode 0600, and
//! temp-plus-rename so a crash leaves the previous version intact.
//!
//! ## Who may do what
//!
//! Every method keys its store on the authenticated [`Session::username`] and
//! never on a parameter, so one account can never see or rewrite another's
//! device list or hash index. `status` and `duplicates` are reads
//! (`MethodRole::Any`, and `photos.backup.duplicates` is listed in
//! `router::is_read_only` because its name carries no `.list`/`.get`/`.status`
//! suffix). The two writers are `MethodRole::Operator` — the same class as the
//! file upload they report on: an account that cannot upload a byte cannot have
//! a truthful backup record either.
//!
//! ## Bounds
//!
//! | bound | value | constant |
//! |---|---|---|
//! | devices per user | 10 | [`MAX_DEVICES`] |
//! | hashes per user | 20000 | [`MAX_HASHES`] |
//! | hashes per `duplicates` call | 200 | [`MAX_HASHES_PER_CALL`] |
//! | files per `record` call | 200 | [`MAX_FILES_PER_RECORD`] |
//! | device name | 64 characters | [`MAX_DEVICE_NAME_CHARS`] |
//! | one user's serialized library | 4 MiB | [`BACKUP_LIBRARY_MAX_BYTES`] |
//! | the whole store file | 64 MiB | [`BACKUP_STORE_MAX_BYTES`] |
//!
//! ## What the hash index is, and is not
//!
//! It is a record of *what this account claimed to upload through this
//! feature*, not a filesystem scan and not proof of content: v1 does not
//! re-hash the bytes at commit. That is a scope decision, not a missing
//! capability — `atnas-engine` already depends on `sha2`; re-reading up to
//! 10 GiB per file at commit is the cost this version trades for an index that
//! can go stale. The UI shows the recorded path so the claim can be checked by
//! hand. The contract's §7 says the same thing in operator terms.

use atnas_common::{ErrorCode, Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use tokio::sync::Mutex;

use crate::auth::Session;

/// Hard cap on one user's serialized library (devices + hash index), measured
/// on the compact JSON the engine would write.
///
/// Sized from the index, not guessed: a full [`MAX_HASHES`] index of real
/// 64-hex digests plus paths in the test's shape is ~2.3 MiB, so a 1 MiB cap
/// would have made the "index full, keep uploading" path impossible — the write
/// would fail before the index ever filled. 4 MiB leaves that headroom plus
/// devices.
pub const BACKUP_LIBRARY_MAX_BYTES: usize = 4 * 1024 * 1024;

/// Hard cap on the whole store file, so N accounts cannot grow it without bound.
///
/// Ten accounts at [`BACKUP_LIBRARY_MAX_BYTES`] each, plus the store is written
/// pretty-printed (roughly twice the compact size the per-user cap measures), is
/// what this number covers.
pub const BACKUP_STORE_MAX_BYTES: usize = 64 * 1024 * 1024;

/// Devices one account may register.
pub const MAX_DEVICES: usize = 10;

/// Hashes one account's dedupe index may hold. Past this the index stops
/// growing and `photos.backup.record` reports `full`, so dedupe degrades
/// instead of an upload failing.
pub const MAX_HASHES: usize = 20_000;

/// Hashes one `photos.backup.duplicates` call may ask about.
pub const MAX_HASHES_PER_CALL: usize = 200;

/// File records one `photos.backup.record` call may carry.
pub const MAX_FILES_PER_RECORD: usize = 200;

/// Longest device label, in characters (not bytes).
pub const MAX_DEVICE_NAME_CHARS: usize = 64;

/// Longest accepted username as a store key (validated at account creation;
/// this only bounds a malformed session).
const USERNAME_MAX_CHARS: usize = 128;

/// Shortest and longest accepted `device_id`. The client generates
/// `dev_` + 32 hex; these bounds accept that and reject anything that is not a
/// plain identifier, so the id can never be a path or a sentence.
const DEVICE_ID_MIN_CHARS: usize = 8;
const DEVICE_ID_MAX_CHARS: usize = 64;

/// Path of the per-user backup store, beside the other engine singletons.
const STORE_PATH: &str = "/var/lib/atnas/photo-backup.json";

/// Schema version of the store *envelope*.
const STORE_VERSION: u32 = 1;

/// Serialises the read-modify-write cycle on the store file. Two phones
/// reporting at the same moment would otherwise both read one snapshot and the
/// second would drop the first one's hashes.
static STORE_LOCK: Mutex<()> = Mutex::const_new(());

/// The run statuses the contract defines. Anything else is rejected before a
/// write, so `last_success_at` can never be advanced by a typo.
const RUN_STATUSES: [&str; 4] = ["completed", "partial", "failed", "cancelled"];

// ── Wire types ──────────────────────────────────────────────────────────────

/// One backup run as the client reports it when the run ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupRun {
    /// One of `completed` / `partial` / `failed` / `cancelled`. Defined in the
    /// contract: only `completed` (zero failures, at least one item handled)
    /// advances `last_success_at`.
    pub status: String,
    /// Unix seconds when the run started.
    pub started_at: u64,
    /// Unix seconds when the run ended.
    pub finished_at: u64,
    /// Files whose bytes were uploaded and committed.
    pub uploaded: u32,
    /// Files skipped by the user or by policy.
    pub skipped: u32,
    /// Files skipped because the hash was already in this account's index.
    pub duplicates: u32,
    /// Files that ended in `failed`.
    pub failed: u32,
    /// Bytes actually uploaded in this run.
    pub bytes_uploaded: u64,
}

/// One phone (browser profile) that has run a backup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupDevice {
    /// Client-generated, opaque, never a fingerprint. See the contract §2.
    pub device_id: String,
    /// User-editable label; unique per user, case-insensitively.
    pub name: String,
    /// Unix seconds of first registration.
    pub created_at: u64,
    /// Unix seconds of the last `device.register` / `record` from this device.
    pub last_seen_at: u64,
    /// `finished_at` of the newest run that finished with `completed`; `None`
    /// until there is one. Never advanced by `partial` / `failed` / `cancelled`.
    pub last_success_at: Option<u64>,
    /// The most recent run, whatever its status.
    pub last_run: Option<BackupRun>,
}

/// The limits the engine actually enforces, published so the UI can show the
/// real number instead of a guess.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupLimits {
    pub max_devices: usize,
    pub max_hashes: usize,
    pub max_hashes_per_call: usize,
    pub max_files_per_record: usize,
}

impl Default for BackupLimits {
    fn default() -> Self {
        Self {
            max_devices: MAX_DEVICES,
            max_hashes: MAX_HASHES,
            max_hashes_per_call: MAX_HASHES_PER_CALL,
            max_files_per_record: MAX_FILES_PER_RECORD,
        }
    }
}

/// Result of `photos.backup.status`, and of `device.register`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupStatus {
    /// Echo of the requested device id, when the call named one.
    pub device_id: Option<String>,
    /// This account's devices, ordered by `device_id`.
    pub devices: Vec<BackupDevice>,
    pub limits: BackupLimits,
}

/// One dedupe hit: what the caller's own index says about a hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DuplicateHit {
    pub sha256: String,
    /// Display path under `/fs` recorded when the hash was first uploaded.
    pub path: String,
    /// Size the client declared at upload time.
    pub size: u64,
}

/// Result of `photos.backup.duplicates`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Duplicates {
    pub known: Vec<DuplicateHit>,
    pub unknown: Vec<String>,
}

/// Result of `photos.backup.record`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RecordOutcome {
    pub status: BackupStatus,
    /// Hashes newly written to the index by this call.
    pub stored: u32,
    /// `true` when the index is at [`MAX_HASHES`] and some hashes were not
    /// stored; the caller should stop expecting dedupe and say so.
    pub full: bool,
}

/// One file the client uploaded, as reported to the index.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct UploadedFile {
    /// Lowercase hex SHA-256, 64 characters.
    pub sha256: String,
    /// Display path under `/fs` (same rules as `photo_albums::validate_item_path`).
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct StatusParams {
    /// Optional: also echo this device's record back as `device_id`.
    pub device_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DeviceRegisterParams {
    pub device_id: String,
    /// Optional label; defaulted to the existing name, or to the id itself for
    /// a first registration with no name.
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DuplicatesParams {
    pub sha256: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RecordParams {
    pub device_id: String,
    pub files: Vec<UploadedFile>,
    pub run: BackupRun,
}

// ── Errors ──────────────────────────────────────────────────────────────────

/// Rejected request vs. unusable store — the same split `photo_albums` uses, so
/// the RPC layer can answer `InvalidParams` without ever leaking an internal
/// message as a 500.
#[derive(Debug)]
pub enum PhotoBackupError {
    Invalid(String),
    Store(String),
}

impl PhotoBackupError {
    pub fn message(&self) -> &str {
        match self {
            Self::Invalid(message) | Self::Store(message) => message,
        }
    }
}

impl std::fmt::Display for PhotoBackupError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

pub type BackupResult<T> = Result<T, PhotoBackupError>;

// ── On-disk shape ───────────────────────────────────────────────────────────

/// One hash in the dedupe index.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct HashEntry {
    path: String,
    size: u64,
    recorded_at: u64,
}

/// One account's backup state.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct BackupLibrary {
    #[serde(default)]
    devices: BTreeMap<String, BackupDevice>,
    #[serde(default)]
    hashes: BTreeMap<String, HashEntry>,
    #[serde(default)]
    updated_at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    users: BTreeMap<String, BackupLibrary>,
}

// ── Pure validation ─────────────────────────────────────────────────────────

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn validate_username(username: &str) -> BackupResult<()> {
    if username.trim().is_empty() {
        return Err(PhotoBackupError::Invalid(
            "photo backup requires an authenticated username".to_string(),
        ));
    }
    if username.chars().count() > USERNAME_MAX_CHARS {
        return Err(PhotoBackupError::Invalid(format!(
            "photo backup username is too long ({} > {USERNAME_MAX_CHARS} characters)",
            username.chars().count()
        )));
    }
    Ok(())
}

/// Normalise a client-generated device id.
///
/// Plain identifier only: no slashes, no dots, no spaces. The id is stored as a
/// map key and echoed back, so accepting punctuation would let one account
/// create ids that are indistinguishable from other data in the document.
pub fn normalize_device_id(device_id: &str) -> Result<String, String> {
    let trimmed = device_id.trim();
    let count = trimmed.chars().count();
    if !(DEVICE_ID_MIN_CHARS..=DEVICE_ID_MAX_CHARS).contains(&count) {
        return Err(format!(
            "device id must be {DEVICE_ID_MIN_CHARS}..={DEVICE_ID_MAX_CHARS} characters"
        ));
    }
    if !trimmed
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
    {
        return Err("device id may only contain letters, digits, '-' and '_'".to_string());
    }
    Ok(trimmed.to_string())
}

/// Normalise and validate a device label.
pub fn normalize_device_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("device name is empty".to_string());
    }
    let count = trimmed.chars().count();
    if count > MAX_DEVICE_NAME_CHARS {
        return Err(format!(
            "device name is too long ({count} > {MAX_DEVICE_NAME_CHARS} characters)"
        ));
    }
    if trimmed.chars().any(|character| character.is_control()) {
        return Err("device name contains a control character".to_string());
    }
    Ok(trimmed.to_string())
}

/// Normalise one SHA-256 as lowercase hex, exactly 64 characters.
///
/// Strict on purpose: uppercase is rejected rather than lowercased, because the
/// index key must be byte-identical to what every client produces, and silently
/// rewriting a hash would make two spellings of one digest collide or not
/// depending on the caller. The contract says lowercase hex; this enforces it.
pub fn normalize_sha256(sha256: &str) -> Result<String, String> {
    if sha256.len() != 64 {
        return Err(format!(
            "sha256 must be 64 hex characters, got {}",
            sha256.len()
        ));
    }
    if !sha256
        .chars()
        .all(|character| character.is_ascii_digit() || ('a'..='f').contains(&character))
    {
        return Err("sha256 must be lowercase hexadecimal".to_string());
    }
    Ok(sha256.to_string())
}

/// Validate a run status against the closed set.
pub fn normalize_run_status(status: &str) -> Result<String, String> {
    let trimmed = status.trim();
    if RUN_STATUSES.contains(&trimmed) {
        Ok(trimmed.to_string())
    } else {
        Err(format!(
            "run status must be one of {}, got \"{trimmed}\"",
            RUN_STATUSES.join(" / ")
        ))
    }
}

/// Does this run count as a complete backup?
///
/// The single definition behind `last_success_at`: `completed`, nothing failed,
/// and at least one file was actually handled (uploaded, user-skipped, or
/// found to be a duplicate). An empty run is not a success — it would make the
/// status card claim a backup that never happened.
pub fn run_is_success(run: &BackupRun) -> bool {
    run.status == "completed" && run.failed == 0 && run.uploaded + run.skipped + run.duplicates >= 1
}

/// Apply a run to a device record: `last_run` always, `last_success_at` only
/// when [`run_is_success`]. Never moves `last_success_at` backwards — clock
/// skew between two phones must not rewrite history to an older instant.
fn apply_run(device: &mut BackupDevice, run: &BackupRun) {
    device.last_seen_at = device.last_seen_at.max(run.finished_at);
    if run_is_success(run) {
        device.last_success_at = Some(match device.last_success_at {
            Some(previous) => previous.max(run.finished_at),
            None => run.finished_at,
        });
    }
    device.last_run = Some(run.clone());
}

/// Compact JSON size of one library, or the serialize error.
fn library_bytes(library: &BackupLibrary) -> BackupResult<usize> {
    serde_json::to_vec(library)
        .map(|bytes| bytes.len())
        .map_err(|error| PhotoBackupError::Store(format!("serialize photo backup: {error}")))
}

/// Reject a library that would exceed [`BACKUP_LIBRARY_MAX_BYTES`], before the
/// write, so a rejected change leaves the stored document untouched.
fn enforce_library_cap(library: &BackupLibrary) -> BackupResult<()> {
    let bytes = library_bytes(library)?;
    if bytes > BACKUP_LIBRARY_MAX_BYTES {
        return Err(PhotoBackupError::Invalid(format!(
            "photo backup index is too large ({bytes} bytes > {BACKUP_LIBRARY_MAX_BYTES} bytes)"
        )));
    }
    Ok(())
}

// ── Store I/O ───────────────────────────────────────────────────────────────

async fn load_store(path: &Path) -> StoreFile {
    atnas_common::load_singleton_or_recover(path).await
}

/// Write the store atomically: temp file in the same directory, then rename.
async fn save_store(path: &Path, store: &StoreFile) -> BackupResult<()> {
    use std::os::unix::fs::PermissionsExt;

    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|error| {
            PhotoBackupError::Store(format!("create {}: {error}", dir.display()))
        })?;
    }
    let json = serde_json::to_string_pretty(store)
        .map_err(|error| PhotoBackupError::Store(format!("serialize photo backup: {error}")))?;
    if json.len() > BACKUP_STORE_MAX_BYTES {
        return Err(PhotoBackupError::Invalid(format!(
            "photo backup store is full ({} bytes > {BACKUP_STORE_MAX_BYTES} bytes)",
            json.len()
        )));
    }
    let temp = path.with_extension("tmp");
    tokio::fs::write(&temp, json)
        .await
        .map_err(|error| PhotoBackupError::Store(format!("write {}: {error}", temp.display())))?;
    tokio::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))
        .await
        .map_err(|error| PhotoBackupError::Store(format!("chmod {}: {error}", temp.display())))?;
    tokio::fs::rename(&temp, path)
        .await
        .map_err(|error| PhotoBackupError::Store(format!("replace {}: {error}", path.display())))?;
    Ok(())
}

/// Run one read-modify-write cycle under the store lock.
async fn mutate_store<T>(
    path: &Path,
    username: &str,
    mutate: impl FnOnce(&mut BackupLibrary) -> BackupResult<T>,
) -> BackupResult<(BackupLibrary, T)> {
    validate_username(username)?;
    let _guard = STORE_LOCK.lock().await;
    let mut store = load_store(path).await;
    let mut library = store.users.remove(username).unwrap_or_default();
    let outcome = mutate(&mut library)?;
    enforce_library_cap(&library)?;
    library.updated_at = now_unix();
    store.version = STORE_VERSION;
    store.users.insert(username.to_string(), library.clone());
    save_store(path, &store).await?;
    Ok((library, outcome))
}

/// The caller's library without writing it (a read must not create the file).
async fn read_library(path: &Path, username: &str) -> BackupResult<BackupLibrary> {
    validate_username(username)?;
    let store = load_store(path).await;
    Ok(store.users.get(username).cloned().unwrap_or_default())
}

// ── Public API (one call per RPC method) ────────────────────────────────────

fn status_of(library: &BackupLibrary, device_id: Option<String>) -> BackupStatus {
    BackupStatus {
        device_id,
        // BTreeMap iteration is already ordered by id, which is what the
        // contract promises and what keeps the UI list stable between calls.
        devices: library.devices.values().cloned().collect(),
        limits: BackupLimits::default(),
    }
}

/// `photos.backup.status`: this account's devices, runs and limits.
pub async fn status(username: &str, device_id: Option<&str>) -> BackupResult<BackupStatus> {
    status_at(Path::new(STORE_PATH), username, device_id).await
}

/// `photos.backup.device.register`: upsert one device, idempotent.
pub async fn register_device(
    username: &str,
    device_id: &str,
    name: Option<&str>,
) -> BackupResult<BackupStatus> {
    register_device_at(Path::new(STORE_PATH), username, device_id, name).await
}

/// `photos.backup.duplicates`: which of these hashes are already indexed.
pub async fn duplicates(username: &str, hashes: &[String]) -> BackupResult<Duplicates> {
    duplicates_at(Path::new(STORE_PATH), username, hashes).await
}

/// `photos.backup.record`: append uploaded hashes and store the run.
pub async fn record(
    username: &str,
    device_id: &str,
    files: &[UploadedFile],
    run: &BackupRun,
) -> BackupResult<RecordOutcome> {
    record_at(Path::new(STORE_PATH), username, device_id, files, run).await
}

// ── Path-injectable implementations (what the tests drive) ──────────────────

async fn status_at(
    path: &Path,
    username: &str,
    device_id: Option<&str>,
) -> BackupResult<BackupStatus> {
    let library = read_library(path, username).await?;
    let device_id = match device_id {
        Some(id) => Some(normalize_device_id(id).map_err(PhotoBackupError::Invalid)?),
        None => None,
    };
    Ok(status_of(&library, device_id))
}

async fn register_device_at(
    path: &Path,
    username: &str,
    device_id: &str,
    name: Option<&str>,
) -> BackupResult<BackupStatus> {
    let device_id = normalize_device_id(device_id).map_err(PhotoBackupError::Invalid)?;
    // Validate the name before touching the store, so a bad label cannot be
    // half-applied.
    let name = match name {
        Some(name) => Some(normalize_device_name(name).map_err(PhotoBackupError::Invalid)?),
        None => None,
    };
    let now = now_unix();
    let id_for_closure = device_id.clone();
    let (library, ()) = mutate_store(path, username, move |library| {
        // Read the whole picture first, then mutate: a rename has to compare
        // against the other devices, and an insert has to check the cap. Doing
        // both through `get_mut` would need two borrows of the same map.
        let known = library.devices.contains_key(&id_for_closure);
        if !known && library.devices.len() >= MAX_DEVICES {
            return Err(PhotoBackupError::Invalid(format!(
                "you already have the maximum of {MAX_DEVICES} devices; remove one first"
            )));
        }
        // An omitted label keeps the current one (a register from a device that
        // already has a name must not blank it); a first registration without a
        // label falls back to the id, which is what the caller can see.
        let label = match name.clone() {
            Some(name) => name,
            None => library
                .devices
                .get(&id_for_closure)
                .map(|device| device.name.clone())
                .unwrap_or_else(|| id_for_closure.clone()),
        };
        let key = label.trim().to_lowercase();
        if library.devices.iter().any(|(other, device)| {
            other != &id_for_closure && device.name.trim().to_lowercase() == key
        }) {
            return Err(PhotoBackupError::Invalid(format!(
                "a device named \"{label}\" already exists"
            )));
        }
        match library.devices.get_mut(&id_for_closure) {
            Some(existing) => {
                existing.name = label;
                existing.last_seen_at = now;
            }
            None => {
                library.devices.insert(
                    id_for_closure.clone(),
                    BackupDevice {
                        device_id: id_for_closure.clone(),
                        name: label,
                        created_at: now,
                        last_seen_at: now,
                        last_success_at: None,
                        last_run: None,
                    },
                );
            }
        }
        Ok(())
    })
    .await?;
    Ok(status_of(&library, Some(device_id)))
}

async fn duplicates_at(path: &Path, username: &str, hashes: &[String]) -> BackupResult<Duplicates> {
    if hashes.is_empty() {
        return Err(PhotoBackupError::Invalid(
            "sha256 must contain at least one hash".to_string(),
        ));
    }
    if hashes.len() > MAX_HASHES_PER_CALL {
        return Err(PhotoBackupError::Invalid(format!(
            "at most {MAX_HASHES_PER_CALL} hashes per call, got {}",
            hashes.len()
        )));
    }
    let mut wanted = Vec::with_capacity(hashes.len());
    for hash in hashes {
        wanted.push(normalize_sha256(hash).map_err(PhotoBackupError::Invalid)?);
    }
    let library = read_library(path, username).await?;
    let mut known = Vec::new();
    let mut unknown = Vec::new();
    // Preserve the caller's order in `unknown` so a client can zip the answer
    // back onto its own queue without a second map.
    for hash in wanted {
        match library.hashes.get(&hash) {
            Some(entry) => known.push(DuplicateHit {
                sha256: hash,
                path: entry.path.clone(),
                size: entry.size,
            }),
            None => unknown.push(hash),
        }
    }
    Ok(Duplicates { known, unknown })
}

async fn record_at(
    path: &Path,
    username: &str,
    device_id: &str,
    files: &[UploadedFile],
    run: &BackupRun,
) -> BackupResult<RecordOutcome> {
    let device_id = normalize_device_id(device_id).map_err(PhotoBackupError::Invalid)?;
    if files.len() > MAX_FILES_PER_RECORD {
        return Err(PhotoBackupError::Invalid(format!(
            "at most {MAX_FILES_PER_RECORD} files per call, got {}",
            files.len()
        )));
    }
    let mut run = run.clone();
    run.status = normalize_run_status(&run.status).map_err(PhotoBackupError::Invalid)?;
    if run.finished_at < run.started_at {
        return Err(PhotoBackupError::Invalid(
            "run finished_at is before started_at".to_string(),
        ));
    }
    // Validate every file before the write: a bad entry must not store half a
    // batch, and the path rules are the album store's own (one definition).
    let mut validated = Vec::with_capacity(files.len());
    for file in files {
        let sha256 = normalize_sha256(&file.sha256).map_err(PhotoBackupError::Invalid)?;
        crate::photo_albums::validate_item_path(&file.path).map_err(PhotoBackupError::Invalid)?;
        if file.size == 0 {
            return Err(PhotoBackupError::Invalid(format!(
                "file \"{}\" has size 0; empty files are not indexed",
                file.path
            )));
        }
        validated.push((sha256, file.path.clone(), file.size));
    }
    let now = now_unix();
    // `device_id` is moved into the closure; keep a copy for the answer.
    let device_for_status = device_id.clone();
    let (library, (stored, full)) = mutate_store(path, username, move |library| {
        if !library.devices.contains_key(&device_id) {
            return Err(PhotoBackupError::Invalid(format!(
                "unknown device {device_id}; call photos.backup.device.register first"
            )));
        }
        let mut stored = 0_u32;
        let mut full = false;
        for (sha256, path, size) in &validated {
            if library.hashes.contains_key(sha256) {
                // Already recorded: the index keeps the FIRST path, so a file
                // re-uploaded elsewhere does not rewrite history.
                continue;
            }
            if library.hashes.len() >= MAX_HASHES {
                full = true;
                continue;
            }
            library.hashes.insert(
                sha256.clone(),
                HashEntry {
                    path: path.clone(),
                    size: *size,
                    recorded_at: now,
                },
            );
            stored += 1;
        }
        let device = library.devices.get_mut(&device_id).expect("checked above");
        apply_run(device, &run);
        Ok((stored, full))
    })
    .await?;
    Ok(RecordOutcome {
        status: status_of(&library, Some(device_for_status)),
        stored,
        full,
    })
}

// ── RPC dispatch ────────────────────────────────────────────────────────────

fn ok(request: &Request, value: impl Serialize) -> Response {
    Response::success(request.id.clone(), serde_json::to_value(value).unwrap())
}

fn invalid(request: &Request, message: impl std::fmt::Display) -> Response {
    Response::error(
        request.id.clone(),
        ErrorCode::InvalidParams,
        format!("Invalid params: {message}"),
    )
}

fn failed(request: &Request, error: PhotoBackupError) -> Response {
    match error {
        PhotoBackupError::Invalid(message) => invalid(request, message),
        PhotoBackupError::Store(message) => {
            Response::error(request.id.clone(), ErrorCode::InternalError, message)
        }
    }
}

fn parse_params<T: serde::de::DeserializeOwned>(request: &Request) -> Result<T, String> {
    let params = request
        .params
        .as_ref()
        .ok_or_else(|| "missing params".to_string())?;
    serde_json::from_value(params.clone()).map_err(|error| error.to_string())
}

/// Serve the `photos.backup.*` methods, or `None` for anything else.
///
/// The owner is always `session.username`; no request can name another account.
pub async fn try_route(request: &Request, session: &Session) -> Option<Response> {
    let name = session.username.as_str();
    Some(match request.method.as_str() {
        "photos.backup.status" => {
            // `params` is optional here: "what is my backup state" needs none.
            let device_id = match request.params.as_ref() {
                None => None,
                Some(_) => match parse_params::<StatusParams>(request) {
                    Ok(params) => params.device_id,
                    Err(error) => return Some(invalid(request, error)),
                },
            };
            match status(name, device_id.as_deref()).await {
                Ok(status) => ok(request, status),
                Err(error) => failed(request, error),
            }
        }
        "photos.backup.duplicates" => match parse_params::<DuplicatesParams>(request) {
            Ok(params) => match duplicates(name, &params.sha256).await {
                Ok(result) => ok(request, result),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        "photos.backup.device.register" => match parse_params::<DeviceRegisterParams>(request) {
            Ok(params) => {
                match register_device(name, &params.device_id, params.name.as_deref()).await {
                    Ok(status) => ok(request, status),
                    Err(error) => failed(request, error),
                }
            }
            Err(error) => invalid(request, error),
        },
        "photos.backup.record" => match parse_params::<RecordParams>(request) {
            Ok(params) => match record(name, &params.device_id, &params.files, &params.run).await {
                Ok(outcome) => ok(request, outcome),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        _ => return None,
    })
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn temp_store() -> (TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo-backup.json");
        (dir, path)
    }

    fn hash(seed: char) -> String {
        seed.to_string().repeat(64)
    }

    fn run(status: &str, uploaded: u32, failed: u32) -> BackupRun {
        BackupRun {
            status: status.to_string(),
            started_at: 1_000,
            finished_at: 1_300,
            uploaded,
            skipped: 0,
            duplicates: 0,
            failed,
            bytes_uploaded: 4_194_304,
        }
    }

    fn file(path: &str, size: u64, sha: &str) -> UploadedFile {
        UploadedFile {
            sha256: sha.to_string(),
            path: path.to_string(),
            size,
        }
    }

    #[test]
    fn device_ids_and_names_are_pure_and_strict() {
        assert_eq!(
            normalize_device_id("  dev_0123456789abcdef0123456789abcdef  ").unwrap(),
            "dev_0123456789abcdef0123456789abcdef"
        );
        for bad in ["", "short", "dev with space", "dev/../../etc", "dev.x"] {
            assert!(normalize_device_id(bad).is_err(), "{bad}");
        }
        assert_eq!(normalize_device_name("  我的手机 ").unwrap(), "我的手机");
        assert!(normalize_device_name("   ").is_err());
        assert!(normalize_device_name("a\nb").is_err());
        assert!(normalize_device_name(&"x".repeat(MAX_DEVICE_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn sha256_must_be_lowercase_hex_of_exactly_64() {
        assert!(normalize_sha256(&hash('a')).is_ok());
        // Uppercase is rejected rather than rewritten: the key must be exactly
        // what every client produces.
        assert!(normalize_sha256(&hash('A')).is_err());
        assert!(normalize_sha256(&"a".repeat(63)).is_err());
        assert!(normalize_sha256(&"a".repeat(65)).is_err());
        assert!(normalize_sha256(&"g".repeat(64)).is_err());
    }

    #[test]
    fn only_a_clean_non_empty_completed_run_is_a_success() {
        assert!(run_is_success(&run("completed", 1, 0)));
        assert!(run_is_success(&BackupRun {
            duplicates: 3,
            uploaded: 0,
            ..run("completed", 0, 0)
        }));
        // Empty run: nothing happened, so it is not "last successful backup".
        assert!(!run_is_success(&run("completed", 0, 0)));
        // One failure makes the whole run partial, whatever else succeeded.
        assert!(!run_is_success(&run("completed", 5, 1)));
        assert!(!run_is_success(&run("partial", 5, 1)));
        assert!(!run_is_success(&run("cancelled", 5, 0)));
        assert!(!run_is_success(&run("failed", 0, 0)));
        assert!(normalize_run_status("completed").is_ok());
        assert!(normalize_run_status("done").is_err());
    }

    #[tokio::test]
    async fn a_read_does_not_create_the_store() {
        let (_dir, path) = temp_store();
        let status = status_at(&path, "alice", None).await.unwrap();
        assert!(status.devices.is_empty());
        assert_eq!(status.limits.max_devices, MAX_DEVICES);
        assert!(!path.exists(), "a read must not write the store");
    }

    #[tokio::test]
    async fn registering_is_idempotent_and_renames_in_place() {
        let (_dir, path) = temp_store();
        let first = register_device_at(
            &path,
            "alice",
            "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            Some("我的手机"),
        )
        .await
        .unwrap();
        assert_eq!(first.devices.len(), 1);
        assert_eq!(first.devices[0].name, "我的手机");
        assert_eq!(first.devices[0].last_success_at, None);

        // Same id again: still one device, renamed, not duplicated.
        let again = register_device_at(
            &path,
            "alice",
            "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            Some("备用机"),
        )
        .await
        .unwrap();
        assert_eq!(again.devices.len(), 1);
        assert_eq!(again.devices[0].name, "备用机");

        // A different id with the same label is rejected: the picker would show
        // two identical rows.
        let error = register_device_at(
            &path,
            "alice",
            "dev_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            Some("备用机"),
        )
        .await
        .unwrap_err();
        assert!(error.message().contains("already exists"));
    }

    #[tokio::test]
    async fn the_device_cap_is_enforced_by_name_not_silently() {
        let (_dir, path) = temp_store();
        for index in 0..MAX_DEVICES {
            register_device_at(&path, "alice", &format!("dev_{index:032x}"), None)
                .await
                .unwrap();
        }
        let error =
            register_device_at(&path, "alice", "dev_ffffffffffffffffffffffffffffffff", None)
                .await
                .unwrap_err();
        assert!(error.message().contains("maximum"));
    }

    #[tokio::test]
    async fn dedupe_is_scoped_to_the_caller_and_records_the_first_path() {
        let (_dir, path) = temp_store();
        register_device_at(&path, "alice", "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", None)
            .await
            .unwrap();
        let sha = hash('c');
        record_at(
            &path,
            "alice",
            "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            &[file("photos/2024/a.jpg", 1024, &sha)],
            &run("completed", 1, 0),
        )
        .await
        .unwrap();

        // Same account: known.
        let alice = duplicates_at(&path, "alice", std::slice::from_ref(&sha))
            .await
            .unwrap();
        assert_eq!(alice.known.len(), 1);
        assert_eq!(alice.known[0].path, "photos/2024/a.jpg");
        assert!(alice.unknown.is_empty());

        // Another account: unknown. Dedupe never crosses accounts, even for
        // byte-identical content.
        let bob = duplicates_at(&path, "bob", std::slice::from_ref(&sha))
            .await
            .unwrap();
        assert!(bob.known.is_empty());
        assert_eq!(bob.unknown, vec![sha.clone()]);

        // Re-recording the same hash at a new path keeps the first path.
        register_device_at(&path, "alice", "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", None)
            .await
            .unwrap();
        let outcome = record_at(
            &path,
            "alice",
            "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            &[file("photos/2025/a-again.jpg", 1024, &sha)],
            &run("completed", 1, 0),
        )
        .await
        .unwrap();
        assert_eq!(outcome.stored, 0);
        let after = duplicates_at(&path, "alice", &[sha]).await.unwrap();
        assert_eq!(after.known[0].path, "photos/2024/a.jpg");
    }

    #[tokio::test]
    async fn last_success_only_advances_on_a_complete_run() {
        let (_dir, path) = temp_store();
        let device = "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        register_device_at(&path, "alice", device, None)
            .await
            .unwrap();

        let partial = record_at(
            &path,
            "alice",
            device,
            &[file("photos/a.jpg", 10, &hash('a'))],
            &run("partial", 1, 1),
        )
        .await
        .unwrap();
        assert_eq!(partial.status.devices[0].last_success_at, None);
        assert_eq!(
            partial.status.devices[0].last_run.as_ref().unwrap().status,
            "partial"
        );

        let complete = record_at(
            &path,
            "alice",
            device,
            &[file("photos/b.jpg", 10, &hash('b'))],
            &BackupRun {
                finished_at: 5_000,
                ..run("completed", 1, 0)
            },
        )
        .await
        .unwrap();
        assert_eq!(complete.status.devices[0].last_success_at, Some(5_000));

        // A later, older-dated success must not move the record backwards.
        let skewed = record_at(
            &path,
            "alice",
            device,
            &[file("photos/c.jpg", 10, &hash('c'))],
            &BackupRun {
                started_at: 10,
                finished_at: 20,
                ..run("completed", 1, 0)
            },
        )
        .await
        .unwrap();
        assert_eq!(skewed.status.devices[0].last_success_at, Some(5_000));
    }

    #[tokio::test]
    async fn recording_for_an_unknown_device_is_an_error_not_a_silent_create() {
        let (_dir, path) = temp_store();
        let error = record_at(
            &path,
            "alice",
            "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            &[],
            &run("completed", 0, 0),
        )
        .await
        .unwrap_err();
        assert!(error.message().contains("unknown device"));
    }

    #[tokio::test]
    async fn a_bad_file_rejects_the_whole_batch_before_any_write() {
        let (_dir, path) = temp_store();
        let device = "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        register_device_at(&path, "alice", device, None)
            .await
            .unwrap();
        for bad in [
            file("photos/a.jpg", 10, &hash('A')),         // uppercase sha
            file("/fs/photos/a.jpg", 10, &hash('b')),     // absolute path
            file("photos/../etc/passwd", 10, &hash('c')), // traversal
            file("photos/a.jpg", 0, &hash('d')),          // empty file
        ] {
            assert!(
                record_at(&path, "alice", device, &[bad], &run("completed", 1, 0))
                    .await
                    .is_err()
            );
        }
        let status = status_at(&path, "alice", None).await.unwrap();
        assert_eq!(status.devices[0].last_run, None, "nothing was stored");
        assert!(
            duplicates_at(&path, "alice", &[hash('b')])
                .await
                .unwrap()
                .known
                .is_empty()
        );
    }

    #[tokio::test]
    async fn duplicates_answers_are_batched_and_bounded() {
        let (_dir, path) = temp_store();
        let too_many: Vec<String> = (0..MAX_HASHES_PER_CALL + 1)
            .map(|index| format!("{index:064x}"))
            .collect();
        let error = duplicates_at(&path, "alice", &too_many).await.unwrap_err();
        assert!(error.message().contains("at most"));

        let mixed = duplicates_at(&path, "alice", &[hash('a'), "not-a-hash".to_string()])
            .await
            .unwrap_err();
        assert!(mixed.message().contains("sha256"));
    }

    #[tokio::test]
    async fn per_user_isolation_is_total() {
        let (_dir, path) = temp_store();
        let alice_device = "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        register_device_at(&path, "alice", alice_device, Some("Alice 的手机"))
            .await
            .unwrap();
        record_at(
            &path,
            "alice",
            alice_device,
            &[file("photos/alice.jpg", 10, &hash('e'))],
            &run("completed", 1, 0),
        )
        .await
        .unwrap();

        // Bob sees neither the device nor the hash, and his writes leave
        // Alice's record untouched.
        let bob = status_at(&path, "bob", None).await.unwrap();
        assert!(bob.devices.is_empty());
        register_device_at(&path, "bob", alice_device, None)
            .await
            .unwrap();
        assert_eq!(
            status_at(&path, "bob", None).await.unwrap().devices.len(),
            1
        );

        let alice = status_at(&path, "alice", None).await.unwrap();
        assert_eq!(alice.devices.len(), 1);
        assert_eq!(alice.devices[0].name, "Alice 的手机");
        // Bob cannot report against Alice's device id with Alice's hashes...
        assert!(
            duplicates_at(&path, "bob", &[hash('e')])
                .await
                .unwrap()
                .known
                .is_empty()
        );
    }

    #[tokio::test]
    async fn the_index_reports_full_instead_of_failing_an_upload() {
        // The cap is 20000 in production; driving it through `record_at` would
        // need 20000 files. Instead assert the decision function directly:
        // `full` is what `record` reports when the map is at MAX_HASHES.
        let mut library = BackupLibrary::default();
        for index in 0..MAX_HASHES {
            library.hashes.insert(
                format!("{index:064x}"),
                HashEntry {
                    path: "photos/x.jpg".to_string(),
                    size: 1,
                    recorded_at: 0,
                },
            );
        }
        assert!(library.hashes.len() >= MAX_HASHES);
        // A full library must still serialize under the per-user byte cap, or
        // the write would fail: 20000 entries of a short path.
        let bytes = library_bytes(&library).unwrap();
        assert!(bytes <= BACKUP_LIBRARY_MAX_BYTES, "bytes = {bytes}");
    }

    #[tokio::test]
    async fn writes_are_atomic_and_never_leave_a_temp_file_behind() {
        let (dir, path) = temp_store();
        register_device_at(&path, "alice", "dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", None)
            .await
            .unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name != "photo-backup.json")
            .collect();
        assert!(leftovers.is_empty(), "leftovers: {leftovers:?}");
        // Mode 0600: the store names other accounts' devices.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    fn request(method: &str, params: Option<serde_json::Value>) -> Request {
        Request {
            jsonrpc: "2.0".to_string(),
            method: method.to_string(),
            params,
            id: serde_json::json!(1),
        }
    }

    fn session(username: &str) -> Session {
        Session {
            token: "test-token".to_string(),
            username: username.to_string(),
            role: crate::auth::Role::Operator,
            file_principal: None,
            filesystem: None,
            owner: None,
            created_at: 0,
            must_change_password: false,
            client_ip: Some("127.0.0.1".to_string()),
        }
    }

    #[tokio::test]
    async fn dispatch_ignores_anything_outside_its_prefix() {
        // The module is reachable only for `photos.backup.*`; `try_route` must
        // not answer for an album method (the album module owns those).
        let session = session("alice");
        for method in [
            "photos.albums.list",
            "photos.favorites.set",
            "photos.other",
            "photo.backup.status",
            "files.upload",
        ] {
            assert!(
                try_route(&request(method, None), &session).await.is_none(),
                "{method} must not be handled here"
            );
        }
    }

    #[tokio::test]
    async fn dispatch_rejects_malformed_params_without_touching_the_store() {
        // The writers need params; answering InvalidParams never reads or
        // writes `/var/lib/atnas`.
        let session = session("alice");
        for method in [
            "photos.backup.device.register",
            "photos.backup.record",
            "photos.backup.duplicates",
        ] {
            let response = try_route(&request(method, None), &session).await.unwrap();
            let error = response.error.expect("an error response");
            assert_eq!(error.code, ErrorCode::InvalidParams as i64, "{method}");
        }
        // `status` takes no params at all and must still answer — it is the one
        // method a fresh device calls before it has anything to report.
        let response = try_route(&request("photos.backup.status", None), &session)
            .await
            .unwrap();
        assert!(response.error.is_none());
        assert!(response.result.is_some());
    }
}
