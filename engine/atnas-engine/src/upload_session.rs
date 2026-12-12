//! Resumable chunked upload sessions — the sibling of `POST /api/files/upload`.
//!
//! A phone on a flaky connection cannot send a 200 MiB video in one multipart
//! request: the handler streams the whole body or nothing, so a drop at 90 %
//! restarts at 0. This module adds the smallest thing that makes progress
//! durable: an upload *session* (a temp file plus a byte offset) that survives
//! a dropped connection and a browser reload.
//!
//! Every byte still lands through the machinery the single-shot upload already
//! uses — `crate::safe_path_for_request` for the scope rules,
//! `crate::file_boundary::pin_directory` so a swapped symlink cannot redirect
//! the write, and `crate::publish_upload` so the destination appears atomically
//! (hard link, never a half-written file at the final name). This is an
//! extension of that path, not a second upload subsystem.
//!
//! Contract: `atnas/PHOTO-BACKUP.md` §6 (FROZEN v1). Endpoints:
//!
//! | method | path | meaning |
//! |---|---|---|
//! | POST   | `/api/files/upload/session`               | open (declare dir, name, size) |
//! | GET    | `/api/files/upload/session/{id}`           | how many bytes are accepted |
//! | PUT    | `/api/files/upload/session/{id}?offset=N`  | append bytes from `N` |
//! | POST   | `/api/files/upload/session/{id}/commit`    | publish atomically |
//! | DELETE | `/api/files/upload/session/{id}`           | cancel and delete the temp |
//!
//! ## Why the offset is authoritative, and why each append truncates
//!
//! The session's `offset` is "bytes the client sent that the engine
//! acknowledged". A request can die mid-body, leaving *more* bytes on disk than
//! the offset; a naive append would then duplicate the tail. So every append
//! opens the temp file, `set_len(offset)` (discarding any unacknowledged tail),
//! seeks to `offset`, and writes from there. A failed chunk therefore heals on
//! the next attempt instead of corrupting the file, and `GET` never has to
//! guess.
//!
//! ## Bounds
//!
//! | bound | value | constant |
//! |---|---|---|
//! | one session's declared size | 10 GiB | [`MAX_FILE_BYTES`] (same cap as `POST /api/files/upload`) |
//! | one PUT body | 8 MiB | [`MAX_CHUNK_BYTES`] |
//! | advisory chunk size | 4 MiB | [`CHUNK_SIZE`] |
//! | sessions alive at once | 128 | [`MAX_SESSIONS`] |
//! | session lifetime | 24 h | [`SESSION_TTL_SECS`] |
//!
//! ## What happens across an engine restart
//!
//! The session table is in memory, so a restart loses every session: the client
//! gets `session_unknown` and restarts that one file from 0. Persisting it would
//! turn "resume" into cross-restart distributed state, which the contract
//! deliberately excludes (§6.6, §9). The temp files of a crashed engine are left
//! behind, exactly as they are for the single-shot handler (whose guard also only
//! runs at request end).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Mutex;

use crate::auth::EndpointAccess;
use crate::{AppState, UploadPublish, publish_upload};

// ── Bounds ─────────────────────────────────────────────────────────────────

/// Largest file a session may declare. Same number as `upload_body_limit()`'s
/// 10 GiB so the two upload paths cannot disagree about what "too big" means.
pub const MAX_FILE_BYTES: u64 = 10_737_418_240;

/// Largest body one PUT may carry. Larger than [`CHUNK_SIZE`] so a client that
/// chooses its own chunking has room, small enough that a hostile body is
/// bounded.
pub const MAX_CHUNK_BYTES: usize = 8 * 1024 * 1024;

/// Advisory chunk size reported to the client. 4 MiB is about one phone photo
/// per chunk and short enough that a pause lands within a second or two.
pub const CHUNK_SIZE: u64 = 4 * 1024 * 1024;

/// Sessions alive at once. Past this the oldest is evicted (its client then sees
/// `session_unknown`, already a documented answer) rather than a new error code
/// being invented.
pub const MAX_SESSIONS: usize = 128;

/// Session lifetime.
pub const SESSION_TTL_SECS: u64 = 24 * 3600;

/// Longest accepted filename, in bytes (the limit every Linux filesystem has).
const MAX_NAME_BYTES: usize = 255;

/// Session table. `tokio::sync::Mutex` because a handler holds it across no
/// await point except its own short critical sections; the chunk write happens
/// outside the lock with the session flagged `busy`.
static SESSIONS: Mutex<BTreeMap<String, Session>> = Mutex::const_new(BTreeMap::new());

// ── Session ────────────────────────────────────────────────────────────────

#[derive(Debug)]
struct Session {
    /// Owning account. A request from another account gets 404, not 403: the
    /// existence of someone else's session is not disclosed.
    owner: String,
    /// Canonical destination directory (already scope-checked at open). Re-pinned
    /// per request, so the stored value is a path, never an `OwnedFd`.
    dir: PathBuf,
    /// File name inside `dir`.
    name: String,
    /// Declared total size in bytes.
    size: u64,
    /// Acknowledged bytes.
    offset: u64,
    /// Publish over an existing file at commit?
    overwrite: bool,
    created_at: u64,
    /// One append in flight. A second PUT for the same session gets
    /// `session_busy` instead of interleaving bytes.
    busy: bool,
}

impl Session {
    /// Temp filename for a session id. The id is validated to be
    /// identifier-safe, so it cannot inject a path separator.
    fn temp_name_for(id: &str) -> String {
        format!(".atnas-upload-session-{id}")
    }

    fn expired(&self, now: u64) -> bool {
        now.saturating_sub(self.created_at) > SESSION_TTL_SECS
    }
}

// ── Pure validation (what the tests drive without a filesystem) ─────────────

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// A session id is `uuid::Uuid::new_v4().to_string()`; anything else is rejected
/// before it can become part of a file name.
///
/// Exactly two shapes are accepted — hyphenated 8-4-4-4-12 and the 32-character
/// compact form — because a *length range* would also accept a truncated UUID,
/// and two different ids must never collapse onto the same temp file.
pub fn validate_session_id(id: &str) -> Result<(), String> {
    let bytes = id.as_bytes();
    let hex_only = |slice: &[u8]| slice.iter().all(u8::is_ascii_hexdigit);
    let valid = match bytes.len() {
        32 => hex_only(bytes),
        36 => {
            [(0..8), (9..13), (14..18), (19..23), (24..36)]
                .iter()
                .all(|range| hex_only(&bytes[range.clone()]))
                && bytes[8] == b'-'
                && bytes[13] == b'-'
                && bytes[18] == b'-'
                && bytes[23] == b'-'
        }
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err("invalid session id".to_string())
    }
}

/// Validate a declared filename, keeping only its final component.
///
/// Mirrors `files_upload_handler`'s rule: the multipart filename can carry a
/// path, so only the basename is kept. Here the name arrives as JSON, so a
/// name with a separator is rejected outright instead of silently reduced — the
/// caller is our own client and a separator is a bug worth surfacing.
pub fn validate_upload_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Invalid filename".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("Invalid filename".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Invalid filename".to_string());
    }
    if trimmed
        .chars()
        .any(|character| character.is_control() || character == '\0')
    {
        return Err("Invalid filename".to_string());
    }
    if trimmed.len() > MAX_NAME_BYTES {
        return Err(format!(
            "filename is too long ({} > {MAX_NAME_BYTES} bytes)",
            trimmed.len()
        ));
    }
    Ok(trimmed.to_string())
}

/// A declared size must be non-zero and at most [`MAX_FILE_BYTES`].
pub fn validate_size(size: u64) -> Result<u64, String> {
    if size == 0 {
        return Err("invalid size: 0 bytes".to_string());
    }
    if size > MAX_FILE_BYTES {
        return Err(format!("invalid size: more than {MAX_FILE_BYTES} bytes"));
    }
    Ok(size)
}

/// Does an append at `requested` match the acknowledged `current`?
///
/// `Err(current)` is what the 409 body reports, so the client can resume from the
/// server's number without a second GET.
pub fn check_chunk_offset(requested: u64, current: u64) -> Result<(), u64> {
    if requested == current {
        Ok(())
    } else {
        Err(current)
    }
}

/// Would `len` more bytes at `offset` fit inside the declared `size`?
pub fn chunk_fits(offset: u64, len: usize, size: u64) -> bool {
    offset.saturating_add(len as u64) <= size
}

/// Drop expired sessions, returning the ids that were removed so the caller can
/// delete their temp files.
fn prune_expired(sessions: &mut BTreeMap<String, Session>, now: u64) -> Vec<String> {
    let expired: Vec<String> = sessions
        .iter()
        .filter(|(_, session)| session.expired(now))
        .map(|(id, _)| id.clone())
        .collect();
    for id in &expired {
        sessions.remove(id);
    }
    expired
}

/// Remove the oldest session (by creation time, then id for determinism) when
/// the table is at [`MAX_SESSIONS`].
fn evict_oldest(sessions: &mut BTreeMap<String, Session>) -> Option<String> {
    let oldest = sessions
        .iter()
        .min_by_key(|(id, session)| (session.created_at, (*id).clone()))
        .map(|(id, _)| id.clone())?;
    sessions.remove(&oldest);
    Some(oldest)
}

// ── Response helpers ───────────────────────────────────────────────────────

/// `{code, error}` — the whole error surface of this module.
///
/// Every error is machine-readable by `code`; `error` stays a human English
/// sentence so a caller that only prints `error` still says something true. The
/// WebUI maps `code` to a translated sentence and never re-parses the English.
fn failure(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({"code": code, "error": message}))).into_response()
}

fn unknown_session() -> Response {
    failure(
        StatusCode::NOT_FOUND,
        "session_unknown",
        "Unknown upload session",
    )
}

fn destination_exists() -> Response {
    // The `error` literal is the same one `files_upload_handler` uses, so
    // `restMessages.ts` already translates it and the two paths read alike.
    (
        StatusCode::CONFLICT,
        Json(json!({
            "code": "destination_exists",
            "error": "Destination already exists",
            "overwrite_allowed": true,
        })),
    )
        .into_response()
}

// ── Handlers ───────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct StartRequest {
    /// Destination directory, as `/api/files/browse` names it (relative to `/fs`).
    pub path: String,
    /// Final filename, basename only.
    pub name: String,
    /// Declared total size in bytes.
    pub size: u64,
    /// Publish over an existing file? Defaults to `false`, like the single-shot
    /// endpoint.
    #[serde(default)]
    pub overwrite: bool,
}

/// `POST /api/files/upload/session`
pub async fn start_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(body): Json<StartRequest>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Mutation,
        "files.upload.session.start",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(e) => return e.into_response(),
    };

    let name = match validate_upload_name(&body.name) {
        Ok(name) => name,
        Err(message) => return failure(StatusCode::BAD_REQUEST, "invalid_name", &message),
    };
    let size = match validate_size(body.size) {
        Ok(size) => size,
        Err(message) => return failure(StatusCode::BAD_REQUEST, "invalid_size", &message),
    };

    let dir = match crate::safe_path_for_request(
        &body.path,
        &authenticated,
        "files.upload.session.start",
    ) {
        Ok(dir) => dir,
        Err(status) => return failure(status, "invalid_path", "Invalid path"),
    };
    if !dir.is_dir() {
        return failure(
            StatusCode::BAD_REQUEST,
            "invalid_path",
            "Target is not a directory",
        );
    }
    if crate::is_inside_block_subvolume(&dir) {
        return failure(
            StatusCode::FORBIDDEN,
            "invalid_path",
            "Cannot upload into block subvolume — manage via the Subvolumes page",
        );
    }

    // Pin the directory once here: the temp file must be created inside the
    // directory the checks above approved, not one swapped in afterwards.
    let pinned = match crate::file_boundary::pin_directory(&dir) {
        Ok(pinned) => pinned,
        Err(_) => {
            return failure(
                StatusCode::CONFLICT,
                "invalid_path",
                "Target directory changed; try again",
            );
        }
    };
    let dest = pinned.join(std::ffi::OsStr::new(&name));
    match tokio::fs::symlink_metadata(&dest).await {
        Ok(meta) => {
            if meta.is_dir() {
                return failure(
                    StatusCode::CONFLICT,
                    "destination_exists",
                    "Destination is a directory",
                );
            }
            if !body.overwrite {
                return destination_exists();
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return failure(
                StatusCode::INTERNAL_SERVER_ERROR,
                "write_failed",
                &error.to_string(),
            );
        }
    }

    let session_id = uuid::Uuid::new_v4().to_string();
    let temp = pinned.join(std::ffi::OsStr::new(&Session::temp_name_for(&session_id)));
    if let Err(error) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
    {
        return failure(
            StatusCode::INTERNAL_SERVER_ERROR,
            "write_failed",
            &error.to_string(),
        );
    }

    let now = now_unix();
    let doomed = {
        let mut sessions = SESSIONS.lock().await;
        let mut doomed = prune_expired(&mut sessions, now);
        if sessions.len() >= MAX_SESSIONS
            && let Some(evicted) = evict_oldest(&mut sessions)
        {
            doomed.push(evicted);
        }
        sessions.insert(
            session_id.clone(),
            Session {
                owner: authenticated.session.username.clone(),
                dir: dir.clone(),
                name: name.clone(),
                size,
                offset: 0,
                overwrite: body.overwrite,
                created_at: now,
                busy: false,
            },
        );
        doomed
    };
    // Temp files of pruned sessions are removed outside the lock; a failure here
    // is a leaked temp file, not a failed request (same exposure as a crashed
    // single-shot upload).
    for id in doomed {
        let _ = tokio::fs::remove_file(temp_path(&dir, &id)).await;
    }

    (
        StatusCode::OK,
        Json(json!({
            "session_id": session_id,
            "path": body.path,
            "name": name,
            "size": size,
            "offset": 0,
            "chunk_size": CHUNK_SIZE,
            "expires_at": now + SESSION_TTL_SECS,
        })),
    )
        .into_response()
}

fn temp_path(dir: &StdPath, session_id: &str) -> PathBuf {
    dir.join(Session::temp_name_for(session_id))
}

/// `GET /api/files/upload/session/{id}`
pub async fn status_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Mutation,
        "files.upload.session.status",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(e) => return e.into_response(),
    };
    if validate_session_id(&id).is_err() {
        return unknown_session();
    }
    let sessions = SESSIONS.lock().await;
    let Some(session) = sessions.get(&id) else {
        return unknown_session();
    };
    if session.owner != authenticated.session.username {
        return unknown_session();
    }
    (
        StatusCode::OK,
        Json(json!({
            "session_id": id,
            "path": files_display_path(&session.dir),
            "name": session.name,
            "size": session.size,
            "offset": session.offset,
            "chunk_size": CHUNK_SIZE,
            "expires_at": session.created_at + SESSION_TTL_SECS,
            "state": "open",
        })),
    )
        .into_response()
}

/// `PUT /api/files/upload/session/{id}?offset=N` — raw body bytes.
pub async fn chunk_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Mutation,
        "files.upload.session.chunk",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(e) => return e.into_response(),
    };
    if validate_session_id(&id).is_err() {
        return unknown_session();
    }
    let Some(offset) = params
        .get("offset")
        .and_then(|value| value.parse::<u64>().ok())
    else {
        return failure(
            StatusCode::BAD_REQUEST,
            "invalid_offset",
            "offset is required and must be a number",
        );
    };

    // The critical section returns what the write needs, so the session lock is
    // never held across the (potentially slow) body write.
    let (dir, size, acknowledged) = {
        let mut sessions = SESSIONS.lock().await;
        let Some(session) = sessions.get_mut(&id) else {
            return unknown_session();
        };
        if session.owner != authenticated.session.username {
            return unknown_session();
        }
        if session.busy {
            return failure(
                StatusCode::CONFLICT,
                "session_busy",
                "Upload session is busy",
            );
        }
        if let Err(current) = check_chunk_offset(offset, session.offset) {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "code": "offset_mismatch",
                    "error": "Offset mismatch",
                    "offset": current,
                    "size": session.size,
                })),
            )
                .into_response();
        }
        if !chunk_fits(offset, body.len(), session.size) {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "code": "size_overflow",
                    "error": "Chunk exceeds the declared size",
                    "offset": session.offset,
                    "size": session.size,
                })),
            )
                .into_response();
        }
        session.busy = true;
        (session.dir.clone(), session.size, session.offset)
    };

    let written = body.len() as u64;
    let write_result = append_at(&dir, &id, acknowledged, &body).await;

    // Whether or not the write landed, release the session and record what the
    // client may assume. On failure the offset is unchanged, and the next append
    // truncates whatever partial tail reached the disk.
    let mut sessions = SESSIONS.lock().await;
    let Some(session) = sessions.get_mut(&id) else {
        // Cancelled while the chunk was in flight: the temp file is gone, so
        // report the session as unknown rather than claiming progress.
        return unknown_session();
    };
    session.busy = false;
    match write_result {
        Ok(()) => {
            session.offset = acknowledged + written;
            let offset = session.offset;
            (
                StatusCode::OK,
                Json(json!({"offset": offset, "size": size})),
            )
                .into_response()
        }
        Err(message) => failure(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", &message),
    }
}

/// Truncate any unacknowledged tail, then append `body` at `offset`.
///
/// The `set_len` is what makes a half-written chunk harmless: the acknowledged
/// offset, not the file's length, is the truth, so bytes past it are garbage and
/// are discarded before the retry.
async fn append_at(
    dir: &StdPath,
    session_id: &str,
    offset: u64,
    body: &[u8],
) -> Result<(), String> {
    let pinned = crate::file_boundary::pin_directory(dir).map_err(|error| error.to_string())?;
    let temp = pinned.join(std::ffi::OsStr::new(&Session::temp_name_for(session_id)));
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(&temp)
        .await
        .map_err(|error| error.to_string())?;
    file.set_len(offset)
        .await
        .map_err(|error| error.to_string())?;
    file.seek(std::io::SeekFrom::Start(offset))
        .await
        .map_err(|error| error.to_string())?;
    file.write_all(body)
        .await
        .map_err(|error| error.to_string())?;
    // tokio::fs::File keeps its own user-space buffer and does not guarantee
    // that a small write has reached the file when it is dropped. Without this
    // flush the handler can answer 200 while the tail chunk is still buffered,
    // and the very next commit() then renames a file that is short by one
    // chunk. CI caught it as a flake (`an_append_at_a_stale_offset_overwrites_
    // the_unacknowledged_tail`: 4 bytes read back instead of 8); it is a data
    // integrity bug, not a test bug.
    file.flush().await.map_err(|error| error.to_string())?;
    Ok(())
}

/// `POST /api/files/upload/session/{id}/commit`
pub async fn commit_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Mutation,
        "files.upload.session.commit",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(e) => return e.into_response(),
    };
    if validate_session_id(&id).is_err() {
        return unknown_session();
    }

    let (dir, name, size, overwrite) = {
        let mut sessions = SESSIONS.lock().await;
        let Some(session) = sessions.get_mut(&id) else {
            return unknown_session();
        };
        if session.owner != authenticated.session.username {
            return unknown_session();
        }
        if session.busy {
            return failure(
                StatusCode::CONFLICT,
                "session_busy",
                "Upload session is busy",
            );
        }
        if session.offset != session.size {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "code": "size_mismatch",
                    "error": "Upload is incomplete",
                    "offset": session.offset,
                    "size": session.size,
                })),
            )
                .into_response();
        }
        session.busy = true;
        (
            session.dir.clone(),
            session.name.clone(),
            session.size,
            session.overwrite,
        )
    };

    let result = commit_session(&dir, &id, &name, size, overwrite).await;

    let mut sessions = SESSIONS.lock().await;
    let remove = match &result {
        // Published: the session is finished.
        Ok(_) => true,
        // `publish_upload` deletes the temp file on a conflict, so the session's
        // bytes are gone; dropping the session is the honest state.
        Err(CommitFailure::Conflict) => true,
        // Anything else (sync/open failure) keeps the session so a retry can
        // still succeed without re-sending bytes.
        Err(CommitFailure::Engine(_)) => false,
    };
    if remove {
        sessions.remove(&id);
    } else if let Some(session) = sessions.get_mut(&id) {
        session.busy = false;
    }

    match result {
        Ok(path) => {
            crate::auth::audit(
                "files.upload",
                &authenticated.session.username,
                &authenticated.client_ip,
                &format!("path={path} bytes={size} overwrite={overwrite} session=chunked"),
            );
            let _ = state.events.send("files".to_string());
            (
                StatusCode::OK,
                Json(json!({"name": name, "path": path, "size": size})),
            )
                .into_response()
        }
        Err(CommitFailure::Conflict) => destination_exists(),
        Err(CommitFailure::Engine(message)) => {
            failure(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", &message)
        }
    }
}

enum CommitFailure {
    /// The destination appeared while the bytes were in flight.
    Conflict,
    /// Sync/publish failed for a reason that is not a conflict.
    Engine(String),
}

/// Flush the temp file and publish it under its final name.
async fn commit_session(
    dir: &StdPath,
    session_id: &str,
    name: &str,
    _size: u64,
    overwrite: bool,
) -> Result<String, CommitFailure> {
    let pinned = crate::file_boundary::pin_directory(dir)
        .map_err(|error| CommitFailure::Engine(error.to_string()))?;
    let temp = pinned.join(std::ffi::OsStr::new(&Session::temp_name_for(session_id)));
    let dest = pinned.join(std::ffi::OsStr::new(name));

    // fsync before the link, so the published name never refers to bytes that
    // are still only in the page cache.
    {
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&temp)
            .await
            .map_err(|error| CommitFailure::Engine(error.to_string()))?;
        file.sync_all()
            .await
            .map_err(|error| CommitFailure::Engine(error.to_string()))?;
    }

    // Ask before publishing: `publish_upload` removes the temp file when it
    // hits a conflict, which would throw away bytes the client already sent.
    // A file created between this check and the link is the residual race; the
    // client then sees `destination_exists` and starts this one file over.
    match tokio::fs::symlink_metadata(&dest).await {
        Ok(_) if !overwrite => return Err(CommitFailure::Conflict),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(CommitFailure::Engine(error.to_string())),
    }

    match publish_upload(&temp, &dest, overwrite).await {
        Ok(UploadPublish::Published) => Ok(dest.to_string_lossy().to_string()),
        Ok(UploadPublish::Conflict) => Err(CommitFailure::Conflict),
        Err(error) => Err(CommitFailure::Engine(error.to_string())),
    }
}

/// `DELETE /api/files/upload/session/{id}`
pub async fn cancel_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Mutation,
        "files.upload.session.cancel",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(e) => return e.into_response(),
    };
    if validate_session_id(&id).is_err() {
        // Idempotent and non-disclosing: an id that cannot exist is simply not
        // cancelled.
        return (StatusCode::OK, Json(json!({"cancelled": false}))).into_response();
    }

    let removed = {
        let mut sessions = SESSIONS.lock().await;
        match sessions.get(&id) {
            Some(session) if session.owner == authenticated.session.username => {
                let dir = session.dir.clone();
                sessions.remove(&id);
                Some(dir)
            }
            _ => None,
        }
    };

    if let Some(dir) = removed {
        // Best effort: a failure here leaves a dot-file in the destination
        // directory, which is the same exposure a crashed upload already has.
        let _ = tokio::fs::remove_file(temp_path(&dir, &id)).await;
        return (StatusCode::OK, Json(json!({"cancelled": true}))).into_response();
    }
    (StatusCode::OK, Json(json!({"cancelled": false}))).into_response()
}

/// How the Files page names a directory: relative to `/fs`, `''` for the root.
///
/// `status` echoes it back so a resumed client can re-render its queue row
/// without remembering what it asked for.
fn files_display_path(dir: &StdPath) -> String {
    dir.strip_prefix(crate::FILES_ROOT)
        .unwrap_or(dir)
        .to_string_lossy()
        .to_string()
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn session(owner: &str, dir: &str, created_at: u64) -> Session {
        Session {
            owner: owner.to_string(),
            dir: PathBuf::from(dir),
            name: "IMG_0001.HEIC".to_string(),
            size: 10,
            offset: 0,
            overwrite: false,
            created_at,
            busy: false,
        }
    }

    fn table() -> BTreeMap<String, Session> {
        BTreeMap::new()
    }

    #[test]
    fn session_ids_are_validated_before_they_become_filenames() {
        let good = uuid::Uuid::new_v4().to_string();
        assert!(validate_session_id(&good).is_ok());
        // The compact form is the same id without hyphens.
        assert!(validate_session_id(&good.replace('-', "")).is_ok());
        for bad in [
            "",
            "abc",
            "../../etc/passwd",
            // A truncated UUID: 35 characters used to pass a length range, which
            // meant two different ids could share one temp file.
            "8f1c2b3a-0000-4000-8000-00000000000",
            "8f1c2b3a_0000_4000_8000_0000000000000000",
            "8f1c2b3a-0000-4000-8000-00000000000z",
            "8f1c2b3a-0000-4000-8000-0000000000000",
        ] {
            assert!(validate_session_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn names_are_reduced_to_a_safe_basename() {
        assert_eq!(
            validate_upload_name(" IMG_0001.HEIC ").unwrap(),
            "IMG_0001.HEIC"
        );
        for bad in [
            "",
            "  ",
            ".",
            "..",
            "photos/IMG.jpg",
            "C:\\IMG.jpg",
            "a\u{0}b",
            "a\nb",
        ] {
            assert!(validate_upload_name(bad).is_err(), "{bad:?}");
        }
        assert!(validate_upload_name(&"x".repeat(MAX_NAME_BYTES + 1)).is_err());
        // 255 bytes of a multi-byte name is rejected by bytes, not characters.
        assert!(validate_upload_name(&"照".repeat(90)).is_err());
    }

    #[test]
    fn sizes_are_bounded_at_both_ends() {
        assert_eq!(validate_size(1).unwrap(), 1);
        assert_eq!(validate_size(MAX_FILE_BYTES).unwrap(), MAX_FILE_BYTES);
        assert!(validate_size(0).is_err());
        assert!(validate_size(MAX_FILE_BYTES + 1).is_err());
    }

    #[test]
    fn offsets_must_match_exactly_and_overflow_is_refused() {
        assert!(check_chunk_offset(0, 0).is_ok());
        assert!(check_chunk_offset(4_194_304, 4_194_304).is_ok());
        // Both directions are a mismatch: the caller must use the server's number.
        assert_eq!(check_chunk_offset(0, 10), Err(10));
        assert_eq!(check_chunk_offset(20, 10), Err(10));

        assert!(chunk_fits(0, 10, 10));
        assert!(chunk_fits(5, 5, 10));
        assert!(!chunk_fits(5, 6, 10));
        // A saturating add must not wrap into "fits".
        assert!(!chunk_fits(u64::MAX - 1, 4, 10));
    }

    #[test]
    fn expired_and_oldest_sessions_are_bounded() {
        let mut sessions = table();
        sessions.insert("a".to_string(), session("alice", "/fs/tank", 1_000));
        sessions.insert(
            "b".to_string(),
            session("alice", "/fs/tank", 1_000 + SESSION_TTL_SECS),
        );
        // At 1000 + TTL the first is expired (strictly older), the second is not.
        let now = 1_000 + SESSION_TTL_SECS + 1;
        let pruned = prune_expired(&mut sessions, now);
        assert_eq!(pruned, vec!["a".to_string()]);
        assert_eq!(sessions.len(), 1);

        // Eviction is deterministic: oldest creation time wins, id breaks a tie.
        sessions.insert("c".to_string(), session("bob", "/fs/tank", 500));
        assert_eq!(evict_oldest(&mut sessions), Some("c".to_string()));
        assert!(evict_oldest(&mut sessions).is_some());
        assert_eq!(evict_oldest(&mut sessions), None);
    }

    #[test]
    fn the_temp_name_cannot_escape_the_destination_directory() {
        let id = uuid::Uuid::new_v4().to_string();
        let name = Session::temp_name_for(&id);
        assert!(name.starts_with(".atnas-upload-session-"));
        assert!(!name.contains('/'), "{name}");
        assert_eq!(
            temp_path(StdPath::new("/fs/tank/photos"), &id),
            PathBuf::from(format!("/fs/tank/photos/{name}"))
        );
    }

    #[test]
    fn every_session_carries_its_owner() {
        // The disclosure rule is enforced by comparing this field on every
        // request; a session without an owner would be reachable by anyone.
        let session = session("alice", "/fs/tank", 0);
        assert_eq!(session.owner, "alice");
        assert!(!session.busy);
        assert_eq!(session.offset, 0);
    }

    #[tokio::test]
    async fn an_append_at_a_stale_offset_overwrites_the_unacknowledged_tail() {
        // The self-healing property, exercised on a real file: a body that died
        // mid-write leaves extra bytes, and the next append at the acknowledged
        // offset must discard them instead of duplicating them.
        let dir = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let temp = temp_path(dir.path(), &id);
        std::fs::write(&temp, b"0123456789").unwrap();

        // Acknowledged offset 4; the file holds 10 bytes (6 unacknowledged).
        append_at(dir.path(), &id, 4, b"abcd").await.unwrap();
        assert_eq!(std::fs::read(&temp).unwrap(), b"0123abcd");
    }

    #[tokio::test]
    async fn appending_past_the_declared_size_is_refused_by_the_pure_check() {
        // The handler answers 400 before writing; this pins the arithmetic it
        // relies on, including the saturating add.
        assert!(chunk_fits(0, MAX_CHUNK_BYTES, MAX_FILE_BYTES));
        assert!(!chunk_fits(MAX_FILE_BYTES, 1, MAX_FILE_BYTES));
    }
}
