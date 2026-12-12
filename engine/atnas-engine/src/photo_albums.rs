//! Per-user photo albums and favourites (`photos.albums.*`, `photos.favorites.*`).
//!
//! The Photos wall is a bounded, read-only sample of a folder tree: it can show
//! a library but cannot let a family *organise* one. DSM Photos and fnOS both
//! let you put photos in albums and star the ones you like, so this module adds
//! that curation layer to the wall — one album list and one favourite set per
//! account, persisted on the appliance instead of in `localStorage`.
//!
//! ## What identifies a photo
//!
//! **The display path**, exactly what `photoPath()` in `webui/src/lib/photos.ts`
//! produces and what `/api/files/browse`, `/api/files/thumbnail` and
//! `/api/files/content` already take: `"<dir>/<name>"` relative to `/fs` (or
//! `"@external/<drive>/…"` for an external drive).
//!
//! This is a deliberate, honest choice, not an oversight. The alternative — a
//! content hash, or an inode/`(device, inode)` pair — would survive a rename,
//! but nothing else in this engine has an index of the library to key it on:
//! the wall walks directories per request, there is no database, and hashing
//! every photo would cost a read of every file (plus a re-read whenever mtime
//! changes). A path is what the existing routes already understand, so an album
//! costs one JSON document and zero filesystem I/O.
//!
//! **What breaks on a rename:** a photo that is renamed or moved — inside this
//! WebUI or by any other tool — no longer matches the path stored in an album,
//! so it drops out of that album while the old path stays behind. The engine
//! neither probes nor rewrites: it *cannot* tell "deleted" from "renamed out of
//! the album" without an index. The album view therefore reports how many of its
//! items it could not find in the current scan (see the UI copy), and the paths
//! stay in the album so a rename back is picked up again.
//!
//! ## Where this lives, and why not a real directory
//!
//! The store is a single JSON document at
//! [`STORE_PATH`], one envelope keyed by username, following
//! `atnas_system::dashboard_layout` (the closest precedent: per-user, bounded,
//! atomic, recoverable). An album is **not** a directory of hardlinks or
//! symlinks: links break on rename and move, they confuse every other view of
//! `/fs` (the Files page, a SMB client, `du`), a hardlink needs the same
//! filesystem, and a symlink into `/fs` would silently proxy a file the user
//! cannot otherwise read. A JSON list of paths is honest about being a
//! curated *index*, and deleting an album cannot delete the photos.
//!
//! ## Who may do what
//!
//! Per-user data, so **any authenticated management role manages its own** —
//! the same reasoning and the same gate as `dashboard.layout.set`
//! (`router/mod.rs::is_universally_allowed`): the username comes from the
//! authenticated [`Session`], never from a parameter, so one account can never
//! read or rewrite another's albums. Standard `Role::User` portal sessions are
//! not granted these methods, exactly like the dashboard layout pair — the whole
//! `/photos` page is a management surface in the navigation (`PAGE_POLICY`).
//!
//! ## Bounds
//!
//! | bound | value | constant |
//! |---|---|---|
//! | albums per user | 100 | [`MAX_ALBUMS`] |
//! | paths per album | 500 | [`MAX_ALBUM_ITEMS`] |
//! | favourite paths per user | 1000 | [`MAX_FAVORITES`] |
//! | album name | 64 characters | [`MAX_ALBUM_NAME_CHARS`] |
//! | one path | 4096 characters | [`MAX_PATH_CHARS`] |
//! | one user's serialized library | 256 KiB | [`PHOTO_LIBRARY_MAX_BYTES`] |
//! | the whole store file | 8 MiB | [`PHOTO_STORE_MAX_BYTES`] |
//!
//! The counts are the cheap bound a caller can reason about; the byte cap is the
//! binding one (it is measured on the compact JSON the engine would write, so
//! whitespace cannot smuggle a larger document past it) and it is what keeps one
//! account from filling the state directory. A rejected write stores nothing, so
//! the previous library is never truncated.
//!
//! ## Crash safety and concurrency
//!
//! Reads go through [`atnas_common::load_singleton_or_recover`]: a corrupt store
//! is moved aside as `<name>.corrupt.<ts>` and logged, and curation degrades to
//! "no albums" instead of failing the request — the same recovery every other
//! engine singleton uses. Writes are temp-file-plus-rename with mode 0600, and
//! a process-wide [`STORE_LOCK`] serialises the whole read-modify-write cycle, so
//! two browser tabs adding a photo to the same album at the same moment both
//! land instead of the second write dropping the first.

use atnas_common::{ErrorCode, Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use tokio::sync::Mutex;

use crate::auth::Session;

/// Hard cap on one user's serialized library (`albums` + `favorites`),
/// measured on the compact JSON the engine would write.
///
/// A curated family library — a few dozen albums of a few dozen photos, plus a
/// few hundred favourites — is tens of kilobytes, so this leaves comfortable
/// headroom while keeping the file trivially small.
pub const PHOTO_LIBRARY_MAX_BYTES: usize = 256 * 1024;

/// Hard cap on the whole store file, so N accounts cannot grow it without
/// bound. At [`PHOTO_LIBRARY_MAX_BYTES`] per account this is 32 full libraries.
pub const PHOTO_STORE_MAX_BYTES: usize = 8 * 1024 * 1024;

/// Albums one account may have.
pub const MAX_ALBUMS: usize = 100;

/// Paths one album may hold.
pub const MAX_ALBUM_ITEMS: usize = 500;

/// Favourite paths one account may have.
pub const MAX_FAVORITES: usize = 1000;

/// Longest album name, in characters (not bytes).
pub const MAX_ALBUM_NAME_CHARS: usize = 64;

/// Longest accepted path, in characters. A real path under `/fs` is a few
/// hundred characters; this bounds one item so a single string cannot dominate
/// the document.
pub const MAX_PATH_CHARS: usize = 4096;

/// Longest username accepted as a store key. Usernames are validated at account
/// creation; this only bounds the key so a malformed session cannot grow the
/// map without limit.
const USERNAME_MAX_CHARS: usize = 128;

/// Path of the per-user album store, alongside the other engine singletons.
const STORE_PATH: &str = "/var/lib/atnas/photo-albums.json";

/// Schema version of the store *envelope*. Bumped only if the shape below
/// changes.
const STORE_VERSION: u32 = 1;

/// Serialises the read-modify-write cycle on the store file. Two tabs adding to
/// an album at once would otherwise both read the same snapshot and the second
/// would drop the first one's item.
static STORE_LOCK: Mutex<()> = Mutex::const_new(());

// ── Wire types ──────────────────────────────────────────────────────────────

/// One album: a named, ordered list of photo paths, private to its owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PhotoAlbum {
    /// Stable identifier, assigned at creation and never reused. A rename
    /// changes `name`, not `id`, so the UI can key a list on it.
    pub id: String,
    /// Display name, trimmed. Unique per user, case-insensitively.
    pub name: String,
    /// Display paths in the order they were added; the first one is the cover.
    /// A path that no longer exists stays here — see the module comment.
    pub items: Vec<String>,
    /// Unix seconds when the album was created.
    pub created_at: u64,
    /// Unix seconds of the last change to this album.
    pub updated_at: u64,
}

/// The limits the engine actually enforces, published so the UI can say
/// "this album is full" with the real number instead of a guess.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AlbumLimits {
    /// [`MAX_ALBUMS`].
    pub max_albums: usize,
    /// [`MAX_ALBUM_ITEMS`].
    pub max_album_items: usize,
    /// [`MAX_FAVORITES`].
    pub max_favorites: usize,
    /// [`PHOTO_LIBRARY_MAX_BYTES`].
    pub max_bytes: usize,
}

impl Default for AlbumLimits {
    fn default() -> Self {
        Self {
            max_albums: MAX_ALBUMS,
            max_album_items: MAX_ALBUM_ITEMS,
            max_favorites: MAX_FAVORITES,
            max_bytes: PHOTO_LIBRARY_MAX_BYTES,
        }
    }
}

/// Result of `photos.albums.list` and of every album mutation: the caller's
/// complete album list plus the bounds that applied.
///
/// The full list is returned rather than a delta because it is bounded
/// ([`MAX_ALBUMS`] entries, [`PHOTO_LIBRARY_MAX_BYTES`] in total), and because a
/// client that replaces its list cannot end up half-updated when two mutations
/// race.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AlbumList {
    /// The caller's albums, in creation order.
    pub albums: Vec<PhotoAlbum>,
    /// The engine's limits for this list.
    pub limits: AlbumLimits,
    /// The album this call created, renamed, changed or deleted (`None` for a
    /// delete), so the client can open the right one without guessing by name.
    pub album_id: Option<String>,
}

/// Params for `photos.albums.create` and `photos.albums.rename`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct AlbumNameParams {
    /// Album id. Ignored by `create`, required by `rename`.
    #[serde(default)]
    pub id: Option<String>,
    /// The album name: trimmed, 1–[`MAX_ALBUM_NAME_CHARS`] characters,
    /// unique per user (case-insensitively).
    pub name: String,
}

/// Params for `photos.albums.delete`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct AlbumIdParams {
    /// Album id from `photos.albums.list`.
    pub id: String,
}

/// Params for `photos.albums.add_items` and `photos.albums.remove_items`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct AlbumItemsParams {
    /// Album id from `photos.albums.list`.
    pub id: String,
    /// Display paths (what `photoPath()` in `webui/src/lib/photos.ts` produces).
    /// `add_items` appends the ones that are not already in the album and
    /// ignores duplicates; `remove_items` drops the ones that are.
    pub paths: Vec<String>,
}

/// Result of `photos.favorites.list` and `photos.favorites.set`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct FavoriteList {
    /// Favourite display paths, in the order they were starred.
    pub paths: Vec<String>,
    /// The engine's limit ([`MAX_FAVORITES`]).
    pub limit: usize,
}

/// Params for `photos.favorites.set`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct FavoriteSetParams {
    /// Display path of the photo.
    pub path: String,
    /// `true` stars it, `false` unstars it. Both are idempotent.
    pub favorite: bool,
}

// ── Errors ──────────────────────────────────────────────────────────────────

/// Why a curation call failed.
///
/// The distinction is the RPC error code: a bad name or an unknown album id is
/// the caller's mistake (`InvalidParams`), while an unwritable state file is the
/// appliance's (`InternalError`). Collapsing them would make "your album name is
/// empty" look like an engine fault.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PhotoAlbumError {
    /// The request itself is wrong (name, path, limits, unknown id).
    Invalid(String),
    /// The store could not be read or written.
    Store(String),
}

impl PhotoAlbumError {
    /// The message as the RPC layer should send it.
    pub fn message(&self) -> &str {
        match self {
            Self::Invalid(message) | Self::Store(message) => message,
        }
    }
}

impl std::fmt::Display for PhotoAlbumError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

/// Shorthand used throughout the store.
pub type AlbumResult<T> = Result<T, PhotoAlbumError>;

// ── On-disk shape ───────────────────────────────────────────────────────────

/// One account's curation: albums plus favourites.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct PhotoLibrary {
    /// Albums in creation order.
    #[serde(default)]
    albums: Vec<PhotoAlbum>,
    /// Favourite display paths in the order they were starred.
    #[serde(default)]
    favorites: Vec<String>,
    /// Unix seconds of the last change to this library.
    #[serde(default)]
    updated_at: u64,
}

/// On-disk envelope: one library per username.
#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    /// Envelope version; tolerated missing/unknown on read so an older file
    /// still loads and is rewritten at the current version on the next save.
    #[serde(default)]
    version: u32,
    #[serde(default)]
    libraries: BTreeMap<String, PhotoLibrary>,
}

// ── Pure validation ─────────────────────────────────────────────────────────

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn validate_username(username: &str) -> AlbumResult<()> {
    if username.trim().is_empty() {
        return Err(PhotoAlbumError::Invalid(
            "photo albums require an authenticated username".to_string(),
        ));
    }
    if username.chars().count() > USERNAME_MAX_CHARS {
        return Err(PhotoAlbumError::Invalid(format!(
            "photo albums username is too long ({} > {USERNAME_MAX_CHARS} characters)",
            username.chars().count()
        )));
    }
    Ok(())
}

/// Normalise and validate an album name.
///
/// Pure, so the trimming, the length rule and the "no control characters" rule
/// are asserted without a filesystem. A name is user-chosen text that is
/// rendered back verbatim, so it may not smuggle a newline or a tab into the
/// UI, and it may not be blank.
pub fn normalize_album_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("album name is empty".to_string());
    }
    if trimmed.chars().count() > MAX_ALBUM_NAME_CHARS {
        return Err(format!(
            "album name is too long ({} > {MAX_ALBUM_NAME_CHARS} characters)",
            trimmed.chars().count()
        ));
    }
    if trimmed.chars().any(|character| character.is_control()) {
        return Err("album name contains a control character".to_string());
    }
    Ok(trimmed.to_string())
}

/// Validate one stored display path.
///
/// The store never touches the disk, so this is about keeping the document
/// clean rather than about filesystem safety (the thumbnail/content routes
/// canonicalise and scope every path themselves). It rejects the empty string,
/// a NUL or any other control character, an absolute path (the wall speaks
/// paths relative to `/fs`, plus `@external/…`), and any `..` component — a
/// stored path that climbs is a bug in the caller, and failing loudly here beats
/// storing something that can never resolve.
pub fn validate_item_path(path: &str) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("photo path is empty".to_string());
    }
    if path.chars().count() > MAX_PATH_CHARS {
        return Err(format!(
            "photo path is too long ({} > {MAX_PATH_CHARS} characters)",
            path.chars().count()
        ));
    }
    if path.chars().any(|character| character.is_control()) {
        return Err("photo path contains a control character".to_string());
    }
    if path.starts_with('/') {
        return Err(format!(
            "photo path must be relative to /fs, not absolute: {path}"
        ));
    }
    if path.split('/').any(|component| component == "..") {
        return Err(format!("photo path may not contain '..': {path}"));
    }
    Ok(())
}

/// Compact JSON size of one library, or the serialize error.
fn library_bytes(library: &PhotoLibrary) -> AlbumResult<usize> {
    serde_json::to_vec(library)
        .map(|bytes| bytes.len())
        .map_err(|error| PhotoAlbumError::Store(format!("serialize photo library: {error}")))
}

/// Reject a library that would exceed [`PHOTO_LIBRARY_MAX_BYTES`].
///
/// Checked after the mutation and before the write, so a rejected change leaves
/// the stored document byte-for-byte as it was.
fn enforce_library_cap(library: &PhotoLibrary) -> AlbumResult<()> {
    let bytes = library_bytes(library)?;
    if bytes > PHOTO_LIBRARY_MAX_BYTES {
        return Err(PhotoAlbumError::Invalid(format!(
            "photo library is too large ({bytes} bytes > {PHOTO_LIBRARY_MAX_BYTES} bytes); \
             remove some albums or favourites"
        )));
    }
    Ok(())
}

/// Case-insensitive, whitespace-normalised form used for the duplicate-name
/// check. Two albums called "Holiday" and "holiday " would be indistinguishable
/// in a picker, so they are rejected up front.
fn name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

// ── Store I/O ───────────────────────────────────────────────────────────────

async fn load_store(path: &Path) -> StoreFile {
    atnas_common::load_singleton_or_recover(path).await
}

/// Write the store atomically: temp file in the same directory, then rename.
/// A crash mid-write leaves the previous version intact.
async fn save_store(path: &Path, store: &StoreFile) -> AlbumResult<()> {
    use std::os::unix::fs::PermissionsExt;

    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|error| {
            PhotoAlbumError::Store(format!("create {}: {error}", dir.display()))
        })?;
    }
    let json = serde_json::to_string_pretty(store)
        .map_err(|error| PhotoAlbumError::Store(format!("serialize photo albums: {error}")))?;
    if json.len() > PHOTO_STORE_MAX_BYTES {
        return Err(PhotoAlbumError::Invalid(format!(
            "photo album store is full ({} bytes > {PHOTO_STORE_MAX_BYTES} bytes)",
            json.len()
        )));
    }
    let temp = path.with_extension("tmp");
    tokio::fs::write(&temp, json)
        .await
        .map_err(|error| PhotoAlbumError::Store(format!("write {}: {error}", temp.display())))?;
    tokio::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))
        .await
        .map_err(|error| PhotoAlbumError::Store(format!("chmod {}: {error}", temp.display())))?;
    tokio::fs::rename(&temp, path)
        .await
        .map_err(|error| PhotoAlbumError::Store(format!("replace {}: {error}", path.display())))?;
    Ok(())
}

/// Run one read-modify-write cycle under the store lock.
///
/// The closure gets the caller's library (created empty and inserted on first
/// use) and mutates it, returning whatever the RPC needs besides the library
/// itself. The envelope is written back only when the closure returns `Ok`
/// *and* the result passes the byte cap, so a rejected change never touches the
/// file. The post-write library is handed back so a caller can answer with the
/// state that was actually stored rather than a second, racy read.
async fn mutate_store<T>(
    path: &Path,
    username: &str,
    mutate: impl FnOnce(&mut PhotoLibrary) -> AlbumResult<T>,
) -> AlbumResult<(PhotoLibrary, T)> {
    validate_username(username)?;
    let _guard = STORE_LOCK.lock().await;
    let mut store = load_store(path).await;
    let mut library = store.libraries.remove(username).unwrap_or_default();
    let outcome = mutate(&mut library)?;
    enforce_library_cap(&library)?;
    library.updated_at = now_unix();
    store.version = STORE_VERSION;
    store
        .libraries
        .insert(username.to_string(), library.clone());
    save_store(path, &store).await?;
    Ok((library, outcome))
}

/// The caller's library without writing it (a read must not create the file).
async fn read_library(path: &Path, username: &str) -> AlbumResult<PhotoLibrary> {
    validate_username(username)?;
    let store = load_store(path).await;
    Ok(store.libraries.get(username).cloned().unwrap_or_default())
}

// ── Public API (one call per RPC method) ────────────────────────────────────

fn album_list(library: &PhotoLibrary, album_id: Option<String>) -> AlbumList {
    AlbumList {
        albums: library.albums.clone(),
        limits: AlbumLimits::default(),
        album_id,
    }
}

/// `photos.albums.list`: the caller's albums and the engine's limits.
pub async fn list(username: &str) -> AlbumResult<AlbumList> {
    list_at(Path::new(STORE_PATH), username).await
}

/// `photos.albums.create`: a new, empty album owned by the caller.
pub async fn create(username: &str, name: &str) -> AlbumResult<AlbumList> {
    create_at(Path::new(STORE_PATH), username, name).await
}

/// `photos.albums.rename`: rename one of the caller's albums.
pub async fn rename(username: &str, id: &str, name: &str) -> AlbumResult<AlbumList> {
    rename_at(Path::new(STORE_PATH), username, id, name).await
}

/// `photos.albums.delete`: drop one of the caller's albums.
pub async fn delete(username: &str, id: &str) -> AlbumResult<AlbumList> {
    delete_at(Path::new(STORE_PATH), username, id).await
}

/// `photos.albums.add_items`: append paths to one of the caller's albums.
pub async fn add_items(username: &str, id: &str, paths: &[String]) -> AlbumResult<AlbumList> {
    add_items_at(Path::new(STORE_PATH), username, id, paths).await
}

/// `photos.albums.remove_items`: drop paths from one of the caller's albums.
pub async fn remove_items(username: &str, id: &str, paths: &[String]) -> AlbumResult<AlbumList> {
    remove_items_at(Path::new(STORE_PATH), username, id, paths).await
}

/// `photos.favorites.list`: the caller's starred paths.
pub async fn favorites(username: &str) -> AlbumResult<FavoriteList> {
    favorites_at(Path::new(STORE_PATH), username).await
}

/// `photos.favorites.set`: star or unstar one path for the caller.
pub async fn set_favorite(username: &str, path: &str, favorite: bool) -> AlbumResult<FavoriteList> {
    set_favorite_at(Path::new(STORE_PATH), username, path, favorite).await
}

// ── Path-injectable implementations (what the tests drive) ──────────────────

async fn list_at(path: &Path, username: &str) -> AlbumResult<AlbumList> {
    let library = read_library(path, username).await?;
    Ok(album_list(&library, None))
}

async fn create_at(path: &Path, username: &str, name: &str) -> AlbumResult<AlbumList> {
    let name = normalize_album_name(name).map_err(PhotoAlbumError::Invalid)?;
    let (library, id) = mutate_store(path, username, move |library| {
        if library.albums.len() >= MAX_ALBUMS {
            return Err(PhotoAlbumError::Invalid(format!(
                "you already have the maximum of {MAX_ALBUMS} albums"
            )));
        }
        let key = name_key(&name);
        if library
            .albums
            .iter()
            .any(|album| name_key(&album.name) == key)
        {
            return Err(PhotoAlbumError::Invalid(format!(
                "an album named \"{name}\" already exists"
            )));
        }
        let now = now_unix();
        let album = PhotoAlbum {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            items: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        let id = album.id.clone();
        library.albums.push(album);
        Ok(id)
    })
    .await?;
    Ok(album_list(&library, Some(id)))
}

async fn rename_at(path: &Path, username: &str, id: &str, name: &str) -> AlbumResult<AlbumList> {
    let name = normalize_album_name(name).map_err(PhotoAlbumError::Invalid)?;
    let id = id.to_string();
    let (library, ()) = mutate_store(path, username, |library| {
        let index = album_index(library, &id)?;
        let key = name_key(&name);
        if library
            .albums
            .iter()
            .enumerate()
            .any(|(other, album)| other != index && name_key(&album.name) == key)
        {
            return Err(PhotoAlbumError::Invalid(format!(
                "an album named \"{name}\" already exists"
            )));
        }
        let album = &mut library.albums[index];
        album.name = name;
        album.updated_at = now_unix();
        Ok(())
    })
    .await?;
    Ok(album_list(&library, Some(id)))
}

async fn delete_at(path: &Path, username: &str, id: &str) -> AlbumResult<AlbumList> {
    let id = id.to_string();
    let (library, ()) = mutate_store(path, username, |library| {
        let index = album_index(library, &id)?;
        library.albums.remove(index);
        Ok(())
    })
    .await?;
    Ok(album_list(&library, None))
}

async fn add_items_at(
    path: &Path,
    username: &str,
    id: &str,
    paths: &[String],
) -> AlbumResult<AlbumList> {
    for item in paths {
        validate_item_path(item).map_err(PhotoAlbumError::Invalid)?;
    }
    let id = id.to_string();
    let (library, ()) = mutate_store(path, username, |library| {
        let index = album_index(library, &id)?;
        let album = &mut library.albums[index];
        let mut added = 0;
        for candidate in paths {
            if album.items.iter().any(|item| item == candidate) {
                continue;
            }
            if album.items.len() >= MAX_ALBUM_ITEMS {
                return Err(PhotoAlbumError::Invalid(format!(
                    "album \"{}\" already holds the maximum of {MAX_ALBUM_ITEMS} photos",
                    album.name
                )));
            }
            album.items.push(candidate.clone());
            added += 1;
        }
        if added > 0 {
            album.updated_at = now_unix();
        }
        Ok(())
    })
    .await?;
    Ok(album_list(&library, Some(id)))
}

async fn remove_items_at(
    path: &Path,
    username: &str,
    id: &str,
    paths: &[String],
) -> AlbumResult<AlbumList> {
    // Removals are matched exactly and never validated beyond what this store
    // wrote: rejecting an unusable path would make "remove the item the engine
    // just listed" fail instead of removing nothing.
    let id = id.to_string();
    let (library, ()) = mutate_store(path, username, |library| {
        let index = album_index(library, &id)?;
        let album = &mut library.albums[index];
        let before = album.items.len();
        album
            .items
            .retain(|item| !paths.iter().any(|candidate| candidate == item));
        if album.items.len() != before {
            album.updated_at = now_unix();
        }
        Ok(())
    })
    .await?;
    Ok(album_list(&library, Some(id)))
}

async fn favorites_at(path: &Path, username: &str) -> AlbumResult<FavoriteList> {
    let library = read_library(path, username).await?;
    Ok(FavoriteList {
        paths: library.favorites,
        limit: MAX_FAVORITES,
    })
}

async fn set_favorite_at(
    path: &Path,
    username: &str,
    item: &str,
    favorite: bool,
) -> AlbumResult<FavoriteList> {
    if favorite {
        validate_item_path(item).map_err(PhotoAlbumError::Invalid)?;
    }
    let item = item.to_string();
    let (_, favorites) = mutate_store(path, username, |library| {
        let present = library.favorites.iter().any(|path| path == &item);
        if favorite {
            if !present {
                if library.favorites.len() >= MAX_FAVORITES {
                    return Err(PhotoAlbumError::Invalid(format!(
                        "you already have the maximum of {MAX_FAVORITES} favourites"
                    )));
                }
                library.favorites.push(item);
            }
        } else {
            library.favorites.retain(|path| path != &item);
        }
        Ok(library.favorites.clone())
    })
    .await?;
    Ok(FavoriteList {
        paths: favorites,
        limit: MAX_FAVORITES,
    })
}

fn album_index(library: &PhotoLibrary, id: &str) -> AlbumResult<usize> {
    library
        .albums
        .iter()
        .position(|album| album.id == id)
        .ok_or_else(|| PhotoAlbumError::Invalid(format!("album not found: {id}")))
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

fn failed(request: &Request, error: PhotoAlbumError) -> Response {
    match error {
        PhotoAlbumError::Invalid(message) => invalid(request, message),
        PhotoAlbumError::Store(message) => {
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

/// Serve the `photos.*` curation methods, or `None` for anything else.
///
/// The router arm is one line (`router/mod.rs`), and every method here reads its
/// owner from `session` — no request can name another account.
pub async fn try_route(request: &Request, session: &Session) -> Option<Response> {
    let name = session.username.as_str();
    Some(match request.method.as_str() {
        "photos.albums.list" => match list(name).await {
            Ok(albums) => ok(request, albums),
            Err(error) => failed(request, error),
        },
        "photos.albums.create" => match parse_params::<AlbumNameParams>(request) {
            Ok(params) => match create(name, &params.name).await {
                Ok(albums) => ok(request, albums),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        "photos.albums.rename" => match parse_params::<AlbumNameParams>(request) {
            Ok(params) => match params.id {
                Some(id) => match rename(name, &id, &params.name).await {
                    Ok(albums) => ok(request, albums),
                    Err(error) => failed(request, error),
                },
                None => invalid(request, "rename requires an album id"),
            },
            Err(error) => invalid(request, error),
        },
        "photos.albums.delete" => match parse_params::<AlbumIdParams>(request) {
            Ok(params) => match delete(name, &params.id).await {
                Ok(albums) => ok(request, albums),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        "photos.albums.add_items" => match parse_params::<AlbumItemsParams>(request) {
            Ok(params) => match add_items(name, &params.id, &params.paths).await {
                Ok(albums) => ok(request, albums),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        "photos.albums.remove_items" => match parse_params::<AlbumItemsParams>(request) {
            Ok(params) => match remove_items(name, &params.id, &params.paths).await {
                Ok(albums) => ok(request, albums),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        "photos.favorites.list" => match favorites(name).await {
            Ok(list) => ok(request, list),
            Err(error) => failed(request, error),
        },
        "photos.favorites.set" => match parse_params::<FavoriteSetParams>(request) {
            Ok(params) => match set_favorite(name, &params.path, params.favorite).await {
                Ok(list) => ok(request, list),
                Err(error) => failed(request, error),
            },
            Err(error) => invalid(request, error),
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn temp_store() -> (TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo-albums.json");
        (dir, path)
    }

    fn paths(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    fn only_id(list: &AlbumList) -> String {
        list.album_id.clone().expect("a mutation names its album")
    }

    #[tokio::test]
    async fn missing_store_has_no_albums_and_no_favourites() {
        let (_dir, path) = temp_store();
        let list = list_at(&path, "alice").await.unwrap();
        assert!(list.albums.is_empty());
        assert_eq!(list.album_id, None);
        // A read must not create the store file: nothing has been curated yet.
        assert!(!path.exists());
        let favorites = favorites_at(&path, "alice").await.unwrap();
        assert!(favorites.paths.is_empty());
        assert_eq!(favorites.limit, MAX_FAVORITES);
    }

    #[tokio::test]
    async fn create_rename_and_delete_round_trip() {
        let (_dir, path) = temp_store();
        let created = create_at(&path, "alice", "  Holiday  ").await.unwrap();
        assert_eq!(created.albums.len(), 1);
        let id = only_id(&created);
        // The name is trimmed, and the id is a stable opaque identifier.
        assert_eq!(created.albums[0].name, "Holiday");
        assert!(!id.is_empty());
        assert_eq!(created.albums[0].items.len(), 0);

        let renamed = rename_at(&path, "alice", &id, "Summer 2024").await.unwrap();
        assert_eq!(renamed.albums[0].name, "Summer 2024");
        // A rename keeps the identity and the creation time.
        assert_eq!(renamed.albums[0].id, id);
        assert_eq!(renamed.albums[0].created_at, created.albums[0].created_at);

        let deleted = delete_at(&path, "alice", &id).await.unwrap();
        assert!(deleted.albums.is_empty());
        assert_eq!(deleted.album_id, None);
        // It survived the round trip on disk, not just in memory.
        assert!(list_at(&path, "alice").await.unwrap().albums.is_empty());
    }

    #[tokio::test]
    async fn add_and_remove_items_keep_order_and_are_idempotent() {
        let (_dir, path) = temp_store();
        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());

        let added = add_items_at(&path, "alice", &id, &paths(&["tank/a.jpg", "tank/b.jpg"]))
            .await
            .unwrap();
        assert_eq!(added.albums[0].items, paths(&["tank/a.jpg", "tank/b.jpg"]));
        assert_eq!(only_id(&added), id);

        // Adding the same paths again changes nothing (two tabs, one album).
        let again = add_items_at(&path, "alice", &id, &paths(&["tank/b.jpg", "tank/a.jpg"]))
            .await
            .unwrap();
        assert_eq!(again.albums[0].items, paths(&["tank/a.jpg", "tank/b.jpg"]));

        // Removing the first keeps the order of the rest, and the cover moves.
        let removed = remove_items_at(&path, "alice", &id, &paths(&["tank/a.jpg"]))
            .await
            .unwrap();
        assert_eq!(removed.albums[0].items, paths(&["tank/b.jpg"]));

        // Removing something that is not there is a no-op, not an error.
        let noop = remove_items_at(&path, "alice", &id, &paths(&["tank/zzz.jpg"]))
            .await
            .unwrap();
        assert_eq!(noop.albums[0].items, paths(&["tank/b.jpg"]));
    }

    #[tokio::test]
    async fn favourites_star_unstar_and_are_idempotent() {
        let (_dir, path) = temp_store();
        let starred = set_favorite_at(&path, "alice", "tank/a.jpg", true)
            .await
            .unwrap();
        assert_eq!(starred.paths, paths(&["tank/a.jpg"]));
        set_favorite_at(&path, "alice", "tank/b.jpg", true)
            .await
            .unwrap();
        // Starring the same photo twice is one favourite, not two.
        let again = set_favorite_at(&path, "alice", "tank/a.jpg", true)
            .await
            .unwrap();
        assert_eq!(again.paths, paths(&["tank/a.jpg", "tank/b.jpg"]));
        // Unstarring twice is still just gone.
        set_favorite_at(&path, "alice", "tank/a.jpg", false)
            .await
            .unwrap();
        let unstarred = set_favorite_at(&path, "alice", "tank/a.jpg", false)
            .await
            .unwrap();
        assert_eq!(unstarred.paths, paths(&["tank/b.jpg"]));
        assert_eq!(
            favorites_at(&path, "alice").await.unwrap().paths,
            paths(&["tank/b.jpg"])
        );
    }

    #[tokio::test]
    async fn per_user_isolation_is_total() {
        let (_dir, path) = temp_store();
        let alice_id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());
        add_items_at(&path, "alice", &alice_id, &paths(&["tank/a.jpg"]))
            .await
            .unwrap();
        set_favorite_at(&path, "alice", "tank/a.jpg", true)
            .await
            .unwrap();

        // Bob sees nothing of Alice's, and his own writes do not disturb hers.
        let bob = list_at(&path, "bob").await.unwrap();
        assert!(bob.albums.is_empty());
        assert!(favorites_at(&path, "bob").await.unwrap().paths.is_empty());
        let bob_id = only_id(&create_at(&path, "bob", "Holiday").await.unwrap());
        add_items_at(&path, "bob", &bob_id, &paths(&["tank/b.jpg"]))
            .await
            .unwrap();

        let alice = list_at(&path, "alice").await.unwrap();
        assert_eq!(alice.albums.len(), 1);
        assert_eq!(alice.albums[0].items, paths(&["tank/a.jpg"]));
        // Bob's same-named album is a different album with a different id.
        assert_ne!(alice.albums[0].id, bob_id);
        // And Bob cannot reach it by id: his session name is the only key.
        let error = add_items_at(&path, "bob", &alice_id, &paths(&["tank/c.jpg"]))
            .await
            .unwrap_err();
        assert!(matches!(error, PhotoAlbumError::Invalid(_)));
        assert!(error.message().contains("album not found"));
    }

    #[tokio::test]
    async fn duplicate_names_are_rejected_case_insensitively() {
        let (_dir, path) = temp_store();
        create_at(&path, "alice", "Holiday").await.unwrap();
        let error = create_at(&path, "alice", "  holiday ").await.unwrap_err();
        assert!(error.message().contains("already exists"));
        // A rename onto another album's name is rejected too...
        let second = only_id(&create_at(&path, "alice", "Winter").await.unwrap());
        let error = rename_at(&path, "alice", &second, "HOLIDAY")
            .await
            .unwrap_err();
        assert!(error.message().contains("already exists"));
        // ...but renaming an album to its own name is fine.
        rename_at(&path, "alice", &second, "Winter").await.unwrap();
    }

    #[tokio::test]
    async fn names_paths_and_ids_are_validated_before_anything_is_written() {
        let (_dir, path) = temp_store();
        let too_long = "x".repeat(MAX_ALBUM_NAME_CHARS + 1);
        for bad in ["", "   ", too_long.as_str()] {
            assert!(create_at(&path, "alice", bad).await.is_err());
        }
        assert!(!path.exists(), "a rejected name must not create the store");

        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());
        for bad in ["", "/fs/tank/a.jpg", "tank/../etc/passwd", "tank/a\0.jpg"] {
            let error = add_items_at(&path, "alice", &id, &paths(&[bad]))
                .await
                .unwrap_err();
            assert!(matches!(error, PhotoAlbumError::Invalid(_)), "{bad}");
        }
        assert!(
            list_at(&path, "alice").await.unwrap().albums[0]
                .items
                .is_empty()
        );

        // An id that does not exist is the caller's error, not a crash.
        let error = delete_at(&path, "alice", "no-such-id").await.unwrap_err();
        assert!(error.message().contains("album not found"));
        let error = rename_at(&path, "alice", "no-such-id", "Fine")
            .await
            .unwrap_err();
        assert!(error.message().contains("album not found"));
    }

    #[test]
    fn album_name_normalisation_is_pure() {
        assert_eq!(normalize_album_name("  Holiday  ").unwrap(), "Holiday");
        assert_eq!(normalize_album_name("夏季").unwrap(), "夏季");
        assert!(normalize_album_name("").is_err());
        assert!(normalize_album_name(" \t ").is_err());
        assert!(normalize_album_name("Holi\nday").is_err());
        assert!(normalize_album_name(&"x".repeat(MAX_ALBUM_NAME_CHARS)).is_ok());
        assert!(normalize_album_name(&"x".repeat(MAX_ALBUM_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn item_path_validation_is_pure() {
        assert!(validate_item_path("tank/photos/a.jpg").is_ok());
        assert!(validate_item_path("@external/usb/a.jpg").is_ok());
        assert!(validate_item_path("").is_err());
        assert!(validate_item_path("/tank/a.jpg").is_err());
        assert!(validate_item_path("tank/../a.jpg").is_err());
        assert!(validate_item_path("tank/a\u{7}.jpg").is_err());
        assert!(validate_item_path(&"x".repeat(MAX_PATH_CHARS + 1)).is_err());
    }

    #[tokio::test]
    async fn the_album_count_is_capped() {
        let (_dir, path) = temp_store();
        for index in 0..MAX_ALBUMS {
            create_at(&path, "alice", &format!("Album {index}"))
                .await
                .unwrap();
        }
        let error = create_at(&path, "alice", "One too many").await.unwrap_err();
        assert!(error.message().contains(&MAX_ALBUMS.to_string()));
        // The cap rejects the new album, it does not drop an existing one.
        assert_eq!(
            list_at(&path, "alice").await.unwrap().albums.len(),
            MAX_ALBUMS
        );
    }

    #[tokio::test]
    async fn the_item_count_per_album_is_capped() {
        let (_dir, path) = temp_store();
        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());
        let items: Vec<String> = (0..MAX_ALBUM_ITEMS)
            .map(|index| format!("tank/{index}.jpg"))
            .collect();
        add_items_at(&path, "alice", &id, &items).await.unwrap();

        let error = add_items_at(&path, "alice", &id, &paths(&["tank/one-more.jpg"]))
            .await
            .unwrap_err();
        assert!(error.message().contains(&MAX_ALBUM_ITEMS.to_string()));
        // Nothing was appended, and nothing was dropped: the store is intact.
        let stored = list_at(&path, "alice").await.unwrap();
        assert_eq!(stored.albums[0].items.len(), MAX_ALBUM_ITEMS);
        assert!(
            !stored.albums[0]
                .items
                .iter()
                .any(|item| item == "tank/one-more.jpg")
        );
    }

    #[tokio::test]
    async fn the_favourite_count_is_capped() {
        let (_dir, path) = temp_store();
        // Add them through the store API rather than 1000 round trips.
        for index in 0..MAX_FAVORITES {
            set_favorite_at(&path, "alice", &format!("tank/{index}.jpg"), true)
                .await
                .unwrap();
        }
        let error = set_favorite_at(&path, "alice", "tank/one-more.jpg", true)
            .await
            .unwrap_err();
        assert!(error.message().contains(&MAX_FAVORITES.to_string()));
        // Unstarring still works at the cap.
        set_favorite_at(&path, "alice", "tank/0.jpg", false)
            .await
            .unwrap();
        assert_eq!(
            favorites_at(&path, "alice").await.unwrap().paths.len(),
            MAX_FAVORITES - 1
        );
    }

    #[tokio::test]
    async fn the_serialized_library_is_capped_and_a_rejected_write_changes_nothing() {
        let (_dir, path) = temp_store();
        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());
        let before = tokio::fs::read_to_string(&path).await.unwrap();

        // Long-but-legal paths fill the byte budget before the item count does.
        let chunk: Vec<String> = (0..MAX_ALBUM_ITEMS)
            .map(|index| format!("tank/{index}-{}.jpg", "a".repeat(MAX_PATH_CHARS - 32)))
            .collect();
        let error = add_items_at(&path, "alice", &id, &chunk).await.unwrap_err();
        assert!(
            error.message().contains("too large"),
            "unexpected error: {}",
            error.message()
        );
        assert!(
            error
                .message()
                .contains(&PHOTO_LIBRARY_MAX_BYTES.to_string())
        );
        // Byte-for-byte unchanged: the rejected write never reached the file.
        assert_eq!(tokio::fs::read_to_string(&path).await.unwrap(), before);
    }

    #[tokio::test]
    async fn a_corrupt_store_is_moved_aside_and_can_be_rewritten() {
        let (_dir, path) = temp_store();
        tokio::fs::write(&path, b"this is not json").await.unwrap();

        // Reading recovers to "no albums" instead of failing the RPC.
        assert!(list_at(&path, "alice").await.unwrap().albums.is_empty());
        assert!(favorites_at(&path, "alice").await.unwrap().paths.is_empty());

        // The corrupt bytes are preserved next to the store, not overwritten.
        let backup_prefix = "photo-albums.json.corrupt.";
        let mut found_backup = false;
        let mut entries = tokio::fs::read_dir(path.parent().unwrap()).await.unwrap();
        while let Ok(Some(entry)) = entries.next_entry().await {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with(backup_prefix)
            {
                found_backup = true;
                let recovered = tokio::fs::read_to_string(entry.path()).await.unwrap();
                assert_eq!(recovered, "this is not json");
            }
        }
        assert!(found_backup, "expected a {backup_prefix}<ts> backup");

        // And curation works again afterwards.
        create_at(&path, "alice", "Holiday").await.unwrap();
        assert_eq!(list_at(&path, "alice").await.unwrap().albums.len(), 1);
    }

    #[tokio::test]
    async fn writes_are_atomic_and_never_leave_a_temp_file_behind() {
        use std::os::unix::fs::MetadataExt;

        let (dir, path) = temp_store();
        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());
        let first_inode = tokio::fs::metadata(&path).await.unwrap().ino();

        // Every write replaces the file rather than rewriting it in place, which
        // is what makes a crash mid-write keep the previous version.
        add_items_at(&path, "alice", &id, &paths(&["tank/a.jpg"]))
            .await
            .unwrap();
        let second_inode = tokio::fs::metadata(&path).await.unwrap().ino();
        assert_ne!(
            first_inode, second_inode,
            "a save must rename a temp file over the store, not truncate it"
        );

        // No `.tmp` file is left over, and the store always parses.
        let mut entries = tokio::fs::read_dir(dir.path()).await.unwrap();
        let mut names = Vec::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            names.push(entry.file_name().to_string_lossy().to_string());
        }
        assert_eq!(names, vec!["photo-albums.json".to_string()]);
        let raw = tokio::fs::read_to_string(&path).await.unwrap();
        let parsed: StoreFile = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.version, STORE_VERSION);
        assert_eq!(parsed.libraries.len(), 1);
        assert_eq!(parsed.libraries["alice"].albums.len(), 1);

        // The store is owner-only: it holds a user's photo library layout.
        let mode = tokio::fs::metadata(&path).await.unwrap().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[tokio::test]
    async fn concurrent_adds_from_two_tabs_both_land() {
        let (_dir, path) = temp_store();
        let id = only_id(&create_at(&path, "alice", "Holiday").await.unwrap());

        // Two independent read-modify-write cycles, exactly like two tabs saving
        // at the same moment. Without the store lock the second would drop the
        // first one's item.
        let left = {
            let path = path.clone();
            let id = id.clone();
            tokio::spawn(async move {
                add_items_at(&path, "alice", &id, &paths(&["tank/from-tab-a.jpg"])).await
            })
        };
        let right = {
            let path = path.clone();
            let id = id.clone();
            tokio::spawn(async move {
                add_items_at(&path, "alice", &id, &paths(&["tank/from-tab-b.jpg"])).await
            })
        };
        left.await.unwrap().unwrap();
        right.await.unwrap().unwrap();

        let stored = list_at(&path, "alice").await.unwrap();
        let items = &stored.albums[0].items;
        assert_eq!(items.len(), 2, "one of the two adds was lost: {items:?}");
        assert!(items.iter().any(|item| item == "tank/from-tab-a.jpg"));
        assert!(items.iter().any(|item| item == "tank/from-tab-b.jpg"));
    }

    #[tokio::test]
    async fn blank_and_absurdly_long_usernames_are_rejected() {
        let (_dir, path) = temp_store();
        assert!(list_at(&path, "").await.is_err());
        assert!(list_at(&path, "   ").await.is_err());
        assert!(create_at(&path, "", "Holiday").await.is_err());
        let long = "u".repeat(USERNAME_MAX_CHARS + 1);
        let error = create_at(&path, &long, "Holiday").await.unwrap_err();
        assert!(error.message().contains("too long"));
    }

    #[tokio::test]
    async fn the_store_file_records_the_envelope_version_and_limits() {
        let (_dir, path) = temp_store();
        let list = create_at(&path, "alice", "Holiday").await.unwrap();
        assert_eq!(list.limits.max_albums, MAX_ALBUMS);
        assert_eq!(list.limits.max_album_items, MAX_ALBUM_ITEMS);
        assert_eq!(list.limits.max_favorites, MAX_FAVORITES);
        assert_eq!(list.limits.max_bytes, PHOTO_LIBRARY_MAX_BYTES);

        let raw = tokio::fs::read_to_string(&path).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed["version"], json!(STORE_VERSION));
        assert!(parsed["libraries"]["alice"]["albums"].is_array());
    }

    fn request(method: &str, params: Option<serde_json::Value>) -> Request {
        Request {
            jsonrpc: "2.0".to_string(),
            method: method.to_string(),
            params,
            id: json!(1),
        }
    }

    fn session(username: &str) -> Session {
        Session {
            token: "test-token".to_string(),
            username: username.to_string(),
            role: crate::auth::Role::ReadOnly,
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
        let session = session("alice");
        for method in [
            "photos.albums.unknown",
            "photos.other",
            "photo.albums.list",
            "files.browse",
        ] {
            assert!(
                try_route(&request(method, None), &session).await.is_none(),
                "{method} must not be handled here"
            );
        }
    }

    #[tokio::test]
    async fn dispatch_rejects_malformed_params_without_touching_the_store() {
        let session = session("alice");
        // No params at all: each mutating arm answers InvalidParams (and never
        // reads or writes `/var/lib/atnas`).
        for method in [
            "photos.albums.create",
            "photos.albums.rename",
            "photos.albums.delete",
            "photos.albums.add_items",
            "photos.albums.remove_items",
            "photos.favorites.set",
        ] {
            let response = try_route(&request(method, None), &session).await.unwrap();
            let error = response.error.expect("an error response");
            assert_eq!(error.code, ErrorCode::InvalidParams as i64);
        }
        // A rename without an id is invalid, not a panic.
        let response = try_route(
            &request("photos.albums.rename", Some(json!({"name": "Holiday"}))),
            &session,
        )
        .await
        .unwrap();
        assert!(
            response
                .error
                .expect("an error response")
                .message
                .contains("id")
        );
    }
}
