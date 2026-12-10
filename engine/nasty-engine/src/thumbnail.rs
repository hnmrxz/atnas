//! Server-side thumbnails for the Photos wall and the Files grid.
//!
//! `GET /api/files/thumbnail?path=<path under /fs>&size=<128|256|512>[&v=<mtime>]`
//!
//! Before this module every image tile pointed `<img src>` at
//! `/api/files/content`, which streams the original bytes: a 24 MP phone photo
//! was decoded and scaled down in the browser, so a wall of photos only filled
//! in as fast as the client could pull originals. This route decodes a bounded
//! subset of formats on the engine, resizes once, encodes one small JPEG and
//! caches it on disk, so a tile is a few kilobytes instead of a few megabytes.
//!
//! ## The contract
//!
//! * `path` is resolved by the same [`crate::safe_read_path_for_request`] the
//!   browse/content handlers use: canonicalised under `/fs` (or an `@external`
//!   drive for an unscoped admin), so `..` and a symlink that leaves the mount
//!   are refused before any bytes are read. A final [`ensure_inside_mount`]
//!   check runs on the canonical path as belt-and-braces.
//! * `size` is one of [`SIZES`] (128, 256, 512), default [`DEFAULT_SIZE`]. The
//!   response is always a **square cover crop** (centred) encoded as JPEG at
//!   [`JPEG_QUALITY`] — a thumbnail wall wants uniform tiles, and a fixed set of
//!   sizes keeps the cache key space small.
//! * Supported inputs are JPEG, PNG, GIF (first frame) and WebP (first frame),
//!   detected by content, not by extension. Anything else — SVG, BMP, TIFF — is
//!   refused with 415. HEIC and AVIF are refused with 415 **by name**, because
//!   they are what a phone library is made of and a bare "unsupported format"
//!   reads like a bug: this build has no HEIC decoder at all, and `image`'s
//!   `avif` feature is an *encoder* (its AVIF decoding needs libdav1d, and its
//!   decoder allocates the whole picture inside `new()` — before `dimensions()`
//!   is available — which would defeat the header-first pixel guard below).
//!   Those files are not blank to the rest of the engine: `photo_meta.rs` reads
//!   the capture date and the stored pixel size out of the ISOBMFF container, so
//!   a HEIC/AVIF photo's date and dimensions are still known to the wall even
//!   though it has no tile.
//! * EXIF orientation (JPEG/WebP) is applied with
//!   `DynamicImage::apply_orientation` so phone photos are not sideways. ICC
//!   profiles are not applied.
//! * `v` is an optional cache-busting hint (the listing's mtime). The server
//!   never trusts it for correctness — the real stat is in the cache key — but
//!   its presence tells the HTTP cache the URL is versioned, which is what makes
//!   `immutable` safe to send.
//!
//! ## Every bound
//!
//! | bound | value | constant | why |
//! |---|---|---|---|
//! | source file size | 100 MiB | [`MAX_SOURCE_BYTES`] | a thumbnail never needs more; also bounds the read |
//! | declared pixels | 50 MP | [`MAX_PIXELS`] | a 100 KB PNG can declare 30000×30000; the pixel count is checked from the header *before* decoding |
//! | declared dimension | 20000 px each side | [`MAX_DIMENSION`] | a second gate inside the decoder (`image::Limits`), so a bomb is refused before the pixel buffer is allocated |
//! | decode time | 10 s | [`DECODE_TIMEOUT`] | the request is abandoned (504); the blocking decode itself cannot be interrupted, but the pixel cap bounds how long it can run |
//! | concurrent decodes | 2 | [`MAX_CONCURRENT_DECODES`] | caps peak memory at ~2×(100 MiB source + 50 MP RGBA + one tile) |
//! | disk cache | 1 GiB | [`CACHE_CAP_BYTES`] | evicted to 90% by LRU when exceeded |
//!
//! The pixel check happens on the header alone:
//! `ImageReader::into_decoder` builds the decoder from the header (PNG IHDR,
//! JPEG SOFn, GIF/WebP frame header) without allocating a pixel buffer, and the
//! dimensions are checked before `DynamicImage::from_decoder` is called. The
//! decoder then receives `image::Limits` with the same per-side cap, so a
//! decoder that allocates from its header is itself constrained.
//!
//! ## Cache
//!
//! Layout: `<cache_dir>/<size>/<key[0..2]>/<key>.jpg`, where
//! `key = sha256(canonical path, mtime_ns, file size, requested thumbnail size)`. Entries are
//! written to a unique temp file and `rename`d into place, so a concurrent
//! writer can never expose a partial file; at worst two requests decode the same
//! image and rename identical bytes. A hit is served only if the file starts
//! with the JPEG SOI marker — a truncated or corrupt entry is treated as a miss
//! (and regenerated), never as an error. Every hit refreshes the entry's mtime,
//! which is the LRU order: over the cap, the oldest files are deleted until the
//! cache is at 90% of [`CACHE_CAP_BYTES`]. Cache-directory failures are logged,
//! not fatal: a thumbnail is still returned from a cold cache.
//!
//! The running byte total is per process: after a restart the cache that was
//! already on disk is measured again by the first eviction (triggered by new
//! inserts crossing the cap), so a restart can leave the cache above the cap
//! until it is next used — never unbounded, but not instantaneous either.
//!
//! `ATNAS_THUMBNAIL_DIR` overrides the cache directory (tests use it via
//! [`ThumbnailService::with_bounds`] instead of the process environment).

use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbImage};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use tracing::warn;

/// Environment variable that overrides where thumbnails are cached.
pub const CACHE_DIR_ENV: &str = "ATNAS_THUMBNAIL_DIR";
/// Default cache directory, beside the engine's other `/var/lib/nasty` state.
pub const DEFAULT_CACHE_DIR: &str = "/var/lib/nasty/thumbnails";
/// The fixed sizes a caller may ask for; anything else is a 400.
pub const SIZES: [u32; 3] = [128, 256, 512];
/// Size used when the request omits `?size=`.
pub const DEFAULT_SIZE: u32 = 256;
/// Largest source file that will be read. A thumbnail of a 100 MiB image is
/// pointless and the read itself is a memory cost.
pub const MAX_SOURCE_BYTES: u64 = 100 * 1024 * 1024;
/// Largest declared pixel count that will be decoded (50 MP).
pub const MAX_PIXELS: u64 = 50_000_000;
/// Largest single dimension accepted, also handed to `image::Limits`.
pub const MAX_DIMENSION: u32 = 20_000;
/// Peak decoder allocation (`image::Limits::max_alloc`).
pub const MAX_DECODE_ALLOC: u64 = 512 * 1024 * 1024;
/// How many decodes may run at once.
pub const MAX_CONCURRENT_DECODES: usize = 2;
/// How long a single decode may take before the request is abandoned.
pub const DECODE_TIMEOUT: Duration = Duration::from_secs(10);
/// JPEG quality of the generated thumbnail.
pub const JPEG_QUALITY: u8 = 82;
/// Upper bound on the on-disk cache.
pub const CACHE_CAP_BYTES: u64 = 1024 * 1024 * 1024;
/// Evict down to this percentage of the cap so eviction is not run per insert.
const CACHE_EVICT_TARGET_PERCENT: u64 = 90;
/// Length of the hex cache key stored in the file name / ETag.
const KEY_LEN: usize = 40;
/// Prefix every cached thumbnail must carry to be served.
const JPEG_MAGIC: [u8; 2] = [0xFF, 0xD8];

/// Every tuning value, so the tests can shrink the bounds instead of writing
/// 100 MiB files. Production uses [`Default`].
#[derive(Clone, Copy, Debug)]
pub(crate) struct Bounds {
    pub source_bytes: u64,
    pub pixels: u64,
    pub cache_bytes: u64,
    pub decode_timeout: Duration,
    pub concurrent_decodes: usize,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            source_bytes: MAX_SOURCE_BYTES,
            pixels: MAX_PIXELS,
            cache_bytes: CACHE_CAP_BYTES,
            decode_timeout: DECODE_TIMEOUT,
            concurrent_decodes: MAX_CONCURRENT_DECODES,
        }
    }
}

/// Why a thumbnail request failed. Mapped to a status by [`ThumbnailError::status`]
/// and rendered as `{"error": "…"}` like the rest of the engine's HTTP surface.
#[derive(Debug)]
pub(crate) enum ThumbnailError {
    NotFound,
    Forbidden,
    NotAFile,
    SourceTooLarge {
        bytes: u64,
        limit: u64,
    },
    TooManyPixels {
        width: u32,
        height: u32,
        limit: u64,
    },
    DimensionTooLarge {
        limit: u32,
    },
    UnsupportedFormat,
    /// A recognised container this build has no decoder for (HEIC, HEIF, AVIF).
    /// Named in the refusal so the answer is "we know what this is", not a
    /// generic "unsupported".
    UnsupportedContainer {
        format: &'static str,
    },
    DecodeTimedOut,
    DecodeFailed(String),
    Internal(String),
}

impl ThumbnailError {
    pub(crate) fn status(&self) -> StatusCode {
        match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::NotAFile => StatusCode::BAD_REQUEST,
            Self::SourceTooLarge { .. } => StatusCode::PAYLOAD_TOO_LARGE,
            Self::TooManyPixels { .. } | Self::DimensionTooLarge { .. } | Self::DecodeFailed(_) => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
            Self::UnsupportedFormat => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            Self::UnsupportedContainer { .. } => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            Self::DecodeTimedOut => StatusCode::GATEWAY_TIMEOUT,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn message(&self) -> String {
        match self {
            Self::NotFound => "File not found".to_string(),
            Self::Forbidden => "Path is outside this session's storage scope".to_string(),
            Self::NotAFile => "Cannot thumbnail a directory".to_string(),
            Self::SourceTooLarge { bytes, limit } => {
                format!("Image is too large to thumbnail ({bytes} bytes, limit {limit} bytes)")
            }
            Self::TooManyPixels {
                width,
                height,
                limit,
            } => format!(
                "Image is too large to thumbnail ({width}x{height} pixels, limit {limit} pixels)"
            ),
            Self::DimensionTooLarge { limit } => {
                format!("Image is too wide or tall to thumbnail (limit {limit} pixels per side)")
            }
            Self::UnsupportedFormat => {
                "Unsupported image format (JPEG, PNG, GIF and WebP are supported)".to_string()
            }
            Self::UnsupportedContainer { format } => format!(
                "{format} cannot be thumbnailed by this build: no decoder for it is compiled in \
                 (JPEG, PNG, GIF and WebP are). Its capture date and stored size are still read \
                 from the file, so the photos wall can group it by when it was taken."
            ),
            Self::DecodeTimedOut => "Thumbnail generation took too long".to_string(),
            Self::DecodeFailed(reason) => format!("The image could not be decoded: {reason}"),
            Self::Internal(reason) => reason.clone(),
        }
    }
}

impl IntoResponse for ThumbnailError {
    fn into_response(self) -> Response {
        let status = self.status();
        let message = self.message();
        if status == StatusCode::INTERNAL_SERVER_ERROR {
            warn!("thumbnail: {message}");
        }
        (status, axum::Json(json!({ "error": message }))).into_response()
    }
}

/// A decoded thumbnail and the validator that identifies it.
#[derive(Debug)]
pub(crate) struct Thumbnail {
    bytes: Vec<u8>,
    etag: String,
    from_cache: bool,
}

/// The thumbnail cache + decoder pool. One per engine process, held in
/// [`crate::AppState`].
pub struct ThumbnailService {
    cache_dir: PathBuf,
    bounds: Bounds,
    permits: Arc<Semaphore>,
    /// Serialises size scans/evictions so two inserts cannot delete each
    /// other's fresh entry.
    eviction: tokio::sync::Mutex<()>,
    /// Decodes actually performed (cache misses). Exposed for tests and for a
    /// future "thumbnails are working" diagnostic.
    decodes: AtomicU64,
    cache_hits: AtomicU64,
    /// Best-effort running total of cached bytes; corrected by each eviction.
    cache_bytes: AtomicU64,
    temp_counter: AtomicU64,
}

impl Default for ThumbnailService {
    fn default() -> Self {
        Self::new()
    }
}

impl ThumbnailService {
    /// Production constructor: reads `ATNAS_THUMBNAIL_DIR`, falls back to
    /// [`DEFAULT_CACHE_DIR`].
    pub fn new() -> Self {
        let cache_dir = std::env::var_os(CACHE_DIR_ENV)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_CACHE_DIR));
        Self::with_bounds(cache_dir, Bounds::default())
    }

    /// Test seam: the same code against a temp directory and smaller bounds.
    pub(crate) fn with_bounds(cache_dir: PathBuf, bounds: Bounds) -> Self {
        let permits = Arc::new(Semaphore::new(bounds.concurrent_decodes.max(1)));
        Self {
            cache_dir,
            bounds,
            permits,
            eviction: tokio::sync::Mutex::new(()),
            decodes: AtomicU64::new(0),
            cache_hits: AtomicU64::new(0),
            cache_bytes: AtomicU64::new(0),
            temp_counter: AtomicU64::new(0),
        }
    }

    /// Decodes performed since start (one per cache miss that reached the
    /// decoder). Test-only: the counters exist to prove the cache spares the
    /// decoder, not to drive production behaviour.
    #[cfg(test)]
    pub(crate) fn decodes(&self) -> u64 {
        self.decodes.load(Ordering::Relaxed)
    }

    /// Cache hits since start. Test-only, see [`Self::decodes`].
    #[cfg(test)]
    pub(crate) fn cache_hits(&self) -> u64 {
        self.cache_hits.load(Ordering::Relaxed)
    }

    /// Look up or generate the thumbnail of `source` at `size` pixels square.
    pub(crate) async fn get(&self, source: &Path, size: u32) -> Result<Thumbnail, ThumbnailError> {
        let meta = tokio::fs::metadata(source)
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => ThumbnailError::NotFound,
                _ => ThumbnailError::Internal(format!("Cannot read the file: {error}")),
            })?;
        if !meta.is_file() {
            return Err(ThumbnailError::NotAFile);
        }
        let len = meta.len();
        if len > self.bounds.source_bytes {
            return Err(ThumbnailError::SourceTooLarge {
                bytes: len,
                limit: self.bounds.source_bytes,
            });
        }
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|age| age.as_nanos())
            .unwrap_or(0);
        let key = cache_key(&source.to_string_lossy(), mtime_ns, len, size);
        let etag = format!("\"{}\"", &key[..KEY_LEN]);
        let entry = self.entry_path(&key, size);

        if let Some(bytes) = read_cache_entry(&entry).await {
            self.cache_hits.fetch_add(1, Ordering::Relaxed);
            touch(&entry);
            return Ok(Thumbnail {
                bytes,
                etag,
                from_cache: true,
            });
        }

        // Bound the expensive part: only this many images are read + decoded at
        // once, so a folder of huge photos queues instead of exhausting memory.
        let _permit =
            self.permits.acquire().await.map_err(|_| {
                ThumbnailError::Internal("Thumbnail decoder is shutting down".into())
            })?;

        let source_bytes = read_bounded(source, self.bounds.source_bytes).await?;
        let pixels = self.bounds.pixels;
        let decoded = tokio::time::timeout(
            self.bounds.decode_timeout,
            tokio::task::spawn_blocking(move || render(&source_bytes, size, pixels)),
        )
        .await;
        let jpeg = match decoded {
            Err(_) => return Err(ThumbnailError::DecodeTimedOut),
            Ok(Err(join)) => {
                return Err(ThumbnailError::Internal(format!(
                    "Thumbnail worker failed: {join}"
                )));
            }
            Ok(Ok(Err(error))) => return Err(error),
            Ok(Ok(Ok(jpeg))) => jpeg,
        };
        // Count decoded images, not rejected headers: a pixel bomb never gets
        // this far, which is exactly what the tests assert.
        self.decodes.fetch_add(1, Ordering::Relaxed);

        self.store(&entry, &jpeg).await;
        Ok(Thumbnail {
            bytes: jpeg,
            etag,
            from_cache: false,
        })
    }

    /// Cache path for a key at a requested size.
    fn entry_path(&self, key: &str, size: u32) -> PathBuf {
        self.cache_dir
            .join(size.to_string())
            .join(&key[..2])
            .join(format!("{key}.jpg"))
    }

    /// Write an entry (temp + rename) and keep the cache under its cap.
    /// Failures are logged and dropped: the freshly decoded bytes are still
    /// returned, and the next request simply decodes again.
    async fn store(&self, entry: &Path, jpeg: &[u8]) {
        if let Some(parent) = entry.parent()
            && let Err(error) = tokio::fs::create_dir_all(parent).await
        {
            warn!(
                "thumbnail cache: cannot create {}: {error}",
                parent.display()
            );
            return;
        }
        let serial = self.temp_counter.fetch_add(1, Ordering::Relaxed);
        let temp = entry.with_file_name(format!(
            ".{}.{}.{}.tmp",
            entry
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("thumbnail"),
            std::process::id(),
            serial
        ));
        if let Err(error) = tokio::fs::write(&temp, jpeg).await {
            warn!("thumbnail cache: cannot write {}: {error}", temp.display());
            let _ = tokio::fs::remove_file(&temp).await;
            return;
        }
        if let Err(error) = tokio::fs::rename(&temp, entry).await {
            warn!(
                "thumbnail cache: cannot publish {}: {error}",
                entry.display()
            );
            let _ = tokio::fs::remove_file(&temp).await;
            return;
        }

        let estimate = self
            .cache_bytes
            .fetch_add(jpeg.len() as u64, Ordering::Relaxed)
            + jpeg.len() as u64;
        if estimate > self.bounds.cache_bytes {
            self.evict().await;
        }
    }

    /// One serialised LRU pass. Corrects the running estimate with the real
    /// size of the tree.
    async fn evict(&self) {
        let _guard = self.eviction.lock().await;
        let root = self.cache_dir.clone();
        let cap = self.bounds.cache_bytes;
        match tokio::task::spawn_blocking(move || evict_to_cap(&root, cap)).await {
            Ok((remaining, removed)) => {
                self.cache_bytes.store(remaining, Ordering::Relaxed);
                if removed > 0 {
                    tracing::debug!(
                        "thumbnail cache: evicted {removed} entries, {remaining} bytes remain"
                    );
                }
            }
            Err(error) => warn!("thumbnail cache: eviction failed: {error}"),
        }
    }
}

// ── HTTP handler ────────────────────────────────────────────────────────────

/// `GET /api/files/thumbnail?path=…&size=…[&v=…]`.
pub(crate) async fn handler(
    headers: HeaderMap,
    State(state): State<Arc<crate::AppState>>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        crate::auth::EndpointAccess::Read,
        "files.thumbnail",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(error) => return error.into_response(),
    };

    let requested = match params.get("path") {
        Some(path) if !path.is_empty() => path,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                axum::Json(json!({ "error": "path is required" })),
            )
                .into_response();
        }
    };
    let size = match parse_size(params.get("size").map(String::as_str)) {
        Ok(size) => size,
        Err(message) => {
            return (
                StatusCode::BAD_REQUEST,
                axum::Json(json!({ "error": message })),
            )
                .into_response();
        }
    };
    let target =
        match crate::safe_read_path_for_request(requested, &authenticated, "files.thumbnail") {
            Ok(target) => target,
            Err(status) => {
                return (status, axum::Json(json!({ "error": "Invalid path" }))).into_response();
            }
        };
    if ensure_inside_mount(&target).is_err() {
        return ThumbnailError::Forbidden.into_response();
    }
    if crate::is_inside_block_subvolume(&target) {
        return (
            StatusCode::FORBIDDEN,
            axum::Json(json!({ "error": "Cannot access block subvolume contents" })),
        )
            .into_response();
    }

    let Thumbnail {
        bytes,
        etag,
        from_cache,
    } = match state.thumbnails.get(&target, size).await {
        Ok(thumbnail) => thumbnail,
        Err(error) => return error.into_response(),
    };

    // A versioned URL (`v` supplied by the UI) may be cached forever; without
    // the hint, revalidate within minutes so a replaced photo cannot stay stale
    // for a year.
    let cache_control = if params.contains_key("v") {
        "private, max-age=31536000, immutable"
    } else {
        "private, max-age=300"
    };
    if let Some(if_none_match) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        && etag_matches(if_none_match, &etag)
    {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        let out = response.headers_mut();
        insert_header(out, header::ETAG, &etag);
        insert_header(out, header::CACHE_CONTROL, cache_control);
        return response;
    }
    if from_cache {
        tracing::trace!("thumbnail cache hit for {}", target.display());
    }
    let length = bytes.len().to_string();
    let mut response = bytes.into_response();
    let out = response.headers_mut();
    insert_header(out, header::CONTENT_TYPE, "image/jpeg");
    insert_header(out, header::CONTENT_LENGTH, &length);
    insert_header(out, header::ETAG, &etag);
    insert_header(out, header::CACHE_CONTROL, cache_control);
    response
}

fn insert_header(headers: &mut HeaderMap, name: header::HeaderName, value: &str) {
    if let Ok(value) = HeaderValue::from_str(value) {
        headers.insert(name, value);
    }
}

/// Parse `?size=` into one of [`SIZES`]. `None` means the default.
pub(crate) fn parse_size(raw: Option<&str>) -> Result<u32, String> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(DEFAULT_SIZE);
    };
    let Ok(size) = raw.parse::<u32>() else {
        return Err(format!(
            "size must be one of {}",
            SIZES.map(|size| size.to_string()).join(", ")
        ));
    };
    if SIZES.contains(&size) {
        Ok(size)
    } else {
        Err(format!(
            "size must be one of {}",
            SIZES.map(|size| size.to_string()).join(", ")
        ))
    }
}

/// Does an `If-None-Match` value match `etag`? Handles `*`, a comma-separated
/// list and the weak `W/` prefix.
pub(crate) fn etag_matches(if_none_match: &str, etag: &str) -> bool {
    if_none_match.split(',').map(str::trim).any(|candidate| {
        candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == etag
    })
}

// ── Path boundary ───────────────────────────────────────────────────────────

/// Is `path` inside any of `roots`? Pure predicate so the symlink case can be
/// asserted in a temp directory without a real `/fs` mount.
pub(crate) fn inside_any_root(path: &Path, roots: &[&Path]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

/// Final containment check on the already-canonicalised path.
///
/// [`crate::safe_read_path_for_request`] canonicalises (so a symlink resolving
/// outside the mount arrives here as an outside path) and checks `/fs`; this
/// repeats the check against both roots for the read path, including the
/// read-only external-drive root the read handlers may use.
pub(crate) fn ensure_inside_mount(path: &Path) -> Result<(), ThumbnailError> {
    let roots = [
        Path::new(crate::FILES_ROOT),
        Path::new(nasty_storage::external::EXTERNAL_ROOT),
    ];
    if inside_any_root(path, &roots) {
        Ok(())
    } else {
        Err(ThumbnailError::Forbidden)
    }
}

// ── Cache plumbing ──────────────────────────────────────────────────────────

/// Hex sha256 over `(path, mtime, len, requested size)` — every input that can
/// change the bytes, and nothing else.
pub(crate) fn cache_key(path: &str, mtime_ns: u128, len: u64, size: u32) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.as_bytes());
    hasher.update([0u8]);
    hasher.update(mtime_ns.to_le_bytes());
    hasher.update(len.to_le_bytes());
    hasher.update(size.to_le_bytes());
    let digest = hasher.finalize();
    let mut key = String::with_capacity(digest.len() * 2);
    for byte in digest {
        key.push(char::from_digit(u32::from(byte >> 4), 16).unwrap_or('0'));
        key.push(char::from_digit(u32::from(byte & 0x0F), 16).unwrap_or('0'));
    }
    key
}

/// Read a cache entry, or `None` for any reason at all (missing, unreadable,
/// not a JPEG). A corrupt entry is removed so the next write can replace it.
async fn read_cache_entry(entry: &Path) -> Option<Vec<u8>> {
    let bytes = tokio::fs::read(entry).await.ok()?;
    if bytes.starts_with(&JPEG_MAGIC) {
        return Some(bytes);
    }
    let _ = tokio::fs::remove_file(entry).await;
    None
}

/// Refresh an entry's mtime, which is the LRU order. Best effort: a read-only
/// cache still serves hits, it just cannot improve its eviction order. One
/// `futimens` syscall, like the `Path::exists()` checks the file handlers
/// already make from async code.
fn touch(entry: &Path) {
    if let Ok(file) = std::fs::File::open(entry) {
        let _ = file.set_modified(SystemTime::now());
    }
}

/// Read at most `limit + 1` bytes so a file that grew after `stat` is still
/// refused before it is fully buffered.
async fn read_bounded(path: &Path, limit: u64) -> Result<Vec<u8>, ThumbnailError> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => ThumbnailError::NotFound,
            _ => ThumbnailError::Internal(format!("Cannot read the file: {error}")),
        })?;
    let mut bytes = Vec::new();
    file.take(limit.saturating_add(1))
        .read_to_end(&mut bytes)
        .await
        .map_err(|error| ThumbnailError::Internal(format!("Cannot read the file: {error}")))?;
    if bytes.len() as u64 > limit {
        return Err(ThumbnailError::SourceTooLarge {
            bytes: bytes.len() as u64,
            limit,
        });
    }
    Ok(bytes)
}

/// Delete the oldest entries until the tree is at or below the cap (or 90% of
/// it, so the next inserts do not trigger another scan). Returns
/// `(remaining_bytes, removed_entries)`.
pub(crate) fn evict_to_cap(root: &Path, cap: u64) -> (u64, usize) {
    let mut entries = Vec::new();
    collect_entries(root, &mut entries);
    let mut total: u64 = entries.iter().map(|entry| entry.1).sum();
    if total <= cap {
        return (total, 0);
    }
    let target = cap.saturating_mul(CACHE_EVICT_TARGET_PERCENT) / 100;
    // Oldest first. Ties broken by path so the order is deterministic.
    entries.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
    let mut removed = 0;
    for (path, len, _) in entries {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
            removed += 1;
        }
    }
    (total, removed)
}

/// Collect `(path, len, modified)` for every regular file under `root`
/// iteratively (a deep cache tree must not overflow the stack).
fn collect_entries(root: &Path, out: &mut Vec<(PathBuf, u64, SystemTime)>) {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(read_dir) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() {
                let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                out.push((path, meta.len(), modified));
            }
        }
    }
}

// ── Decoding ────────────────────────────────────────────────────────────────

/// Formats this module decodes. Everything else is 415.
///
/// Kept as the single place that says "yes, decode this": the HEIC/AVIF refusal
/// above it is about naming a *known* format, not a second decoder list.
fn supported(format: ImageFormat) -> bool {
    matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::Gif | ImageFormat::WebP
    )
}

/// Decode + orient + cover-crop + resize + encode one thumbnail. Runs on a
/// blocking thread and must not touch the filesystem.
///
/// The pixel count is checked from the header before `DynamicImage::from_decoder`
/// allocates anything, and the decoder receives the same dimension cap through
/// `image::Limits`, so both a 100 KB header bomb and a decoder that allocates
/// from its header are refused.
pub(crate) fn render(source: &[u8], size: u32, max_pixels: u64) -> Result<Vec<u8>, ThumbnailError> {
    // Known formats with no decoder here are named first. HEIC, HEIF and AVIF
    // share the ISOBMFF `ftyp` header and `image::guess_format` does not
    // recognise HEIC at all, so without this a `.heic` would be answered with a
    // generic "unsupported format". The decision is made from the header alone:
    // no decoder is constructed, so a HEIC/AVIF file cannot allocate through
    // this route at all. If a decoder is ever wired in, this check has to be
    // narrowed to only the formats that decoder handles.
    if let Some(format) = crate::photo_meta::container_format(source) {
        return Err(ThumbnailError::UnsupportedContainer { format });
    }
    let format = image::guess_format(source).map_err(|_| ThumbnailError::UnsupportedFormat)?;
    if !supported(format) {
        return Err(ThumbnailError::UnsupportedFormat);
    }

    // Header-only pass: `into_decoder` constructs the decoder from the header
    // (PNG IHDR, JPEG SOFn, GIF/WebP frame header) without allocating a pixel
    // buffer, so the pixel budget is enforced before any image data is touched.
    let mut decoder = ImageReader::with_format(Cursor::new(source), format)
        .into_decoder()
        .map_err(|error| decode_error(format, &error))?;
    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    if pixels > max_pixels {
        return Err(ThumbnailError::TooManyPixels {
            width,
            height,
            limit: max_pixels,
        });
    }

    // Second gate: the decoder gets the same per-side cap through
    // `image::Limits`, so a decoder that allocates from its own header is
    // constrained too. Applied after the pixel check so the error names the
    // real dimensions.
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    decoder
        .set_limits(limits)
        .map_err(|error| decode_error(format, &error))?;

    // EXIF orientation is best-effort: a corrupt EXIF block must not fail the
    // thumbnail, it just leaves the pixels as decoded.
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image =
        DynamicImage::from_decoder(decoder).map_err(|error| decode_error(format, &error))?;
    image.apply_orientation(orientation);

    // Cover (centre crop) to a square, sampling directly from the full image:
    // no intermediate full-size copy, so peak memory stays `decoded + one tile`.
    let tile = image.resize_to_fill(size.max(1), size.max(1), FilterType::Triangle);
    let rgb = flatten_on_white(&tile);
    encode_jpeg(&rgb)
}

fn decode_error(format: ImageFormat, error: &image::ImageError) -> ThumbnailError {
    match error {
        image::ImageError::Limits(_) => ThumbnailError::DimensionTooLarge {
            limit: MAX_DIMENSION,
        },
        image::ImageError::Unsupported(_) => ThumbnailError::UnsupportedFormat,
        other => ThumbnailError::DecodeFailed(format!("{format:?}: {other}")),
    }
}

/// Composite a tile onto white so a PNG/GIF with transparency does not encode
/// as black fringes in a JPEG.
fn flatten_on_white(image: &DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    let mut out = RgbImage::new(width, height);
    for (pixel, source) in out.pixels_mut().zip(rgba.pixels()) {
        // out = source * alpha + white * (1 - alpha), in 0..=255 fixed point.
        let alpha = u16::from(source[3]);
        let inverse = 255 - alpha;
        for channel in 0..3 {
            let blended = (u16::from(source[channel]) * alpha + 255 * inverse + 127) / 255;
            pixel[channel] = blended.min(255) as u8;
        }
    }
    out
}

fn encode_jpeg(image: &RgbImage) -> Result<Vec<u8>, ThumbnailError> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode_image(image)
        .map_err(|error| {
            ThumbnailError::DecodeFailed(format!("cannot encode thumbnail: {error}"))
        })?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{Role, Session};
    use image::Frame;
    use image::codecs::gif::{GifEncoder, Repeat};
    use std::io::Cursor as IoCursor;

    fn service(dir: &Path, bounds: Bounds) -> ThumbnailService {
        ThumbnailService::with_bounds(dir.to_path_buf(), bounds)
    }

    /// Solid-colour PNG, produced through the same crate the service decodes
    /// with (no fixture files in the repo).
    fn png(width: u32, height: u32, colour: [u8; 3]) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(width, height, image::Rgb(colour));
        let mut out = Vec::new();
        DynamicImage::ImageRgb8(image)
            .write_to(&mut IoCursor::new(&mut out), ImageFormat::Png)
            .expect("PNG encode");
        out
    }

    /// A hand-built PNG header declaring `width`x`height` with no pixel data:
    /// a few dozen bytes on disk, far more pixels if decoded.
    fn png_header(width: u32, height: u32) -> Vec<u8> {
        fn crc32(data: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFFu32;
            for &byte in data {
                crc ^= u32::from(byte);
                for _ in 0..8 {
                    let mask = 0u32.wrapping_sub(crc & 1);
                    crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
                }
            }
            !crc
        }
        fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
            let mut out = Vec::new();
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            out.extend_from_slice(kind);
            out.extend_from_slice(data);
            let mut crc_input = kind.to_vec();
            crc_input.extend_from_slice(data);
            out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
            out
        }
        let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        out.extend_from_slice(&chunk(b"IHDR", &ihdr));
        out.extend_from_slice(&chunk(
            b"IDAT",
            &[0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01],
        ));
        out.extend_from_slice(&chunk(b"IEND", &[]));
        out
    }

    /// 30000x30000 declared, 65 bytes on disk: a decompression bomb.
    fn png_bomb() -> Vec<u8> {
        png_header(30_000, 30_000)
    }

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).expect("write fixture");
        path
    }

    fn decode(bytes: &[u8]) -> DynamicImage {
        image::load_from_memory(bytes).expect("thumbnail must decode")
    }

    fn request(role: Role, filesystem: Option<&str>) -> crate::AuthenticatedRequest {
        crate::AuthenticatedRequest {
            session: Session {
                token: "token".to_string(),
                username: "test".to_string(),
                role,
                file_principal: None,
                filesystem: filesystem.map(str::to_string),
                owner: None,
                created_at: 0,
                must_change_password: false,
                client_ip: None,
            },
            client_ip: "127.0.0.1".to_string(),
        }
    }

    #[test]
    fn a_solid_png_becomes_a_square_jpeg_at_the_requested_size() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "solid.png", &png(300, 200, [10, 200, 30]));
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());

        let thumbnail = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(service.get(&source, 256))
            .expect("thumbnail");
        assert!(thumbnail.bytes.starts_with(&JPEG_MAGIC), "not a JPEG");
        let decoded = decode(&thumbnail.bytes);
        assert_eq!((decoded.width(), decoded.height()), (256, 256));
        // Solid input: the cover crop is still the same colour (JPEG tolerance).
        let centre = decoded.to_rgb8().get_pixel(128, 128).0;
        for (got, want) in centre.iter().zip([10u8, 200, 30]) {
            assert!(
                got.abs_diff(want) <= 8,
                "centre {centre:?} should be close to the solid source colour"
            );
        }
        assert!(!thumbnail.from_cache);
        assert_eq!(service.decodes(), 1);
        assert_eq!(service.cache_hits(), 0);
    }

    #[test]
    fn the_same_request_hits_the_cache_without_a_second_decode() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "solid.png", &png(64, 64, [1, 2, 3]));
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let first = runtime.block_on(service.get(&source, 128)).expect("first");
        let second = runtime.block_on(service.get(&source, 128)).expect("second");
        assert_eq!(first.bytes, second.bytes);
        assert_eq!(first.etag, second.etag);
        assert!(second.from_cache);
        assert_eq!(service.decodes(), 1, "the cache must spare the decoder");
        assert_eq!(service.cache_hits(), 1);

        // The entry really is on disk, in the size/shard/key layout.
        let meta = std::fs::metadata(&source).unwrap();
        let mtime_ns = meta
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let key = cache_key(&source.to_string_lossy(), mtime_ns, meta.len(), 128);
        let path = cache.join("128").join(&key[..2]).join(format!("{key}.jpg"));
        assert!(path.is_file(), "expected cache entry {}", path.display());
    }

    #[test]
    fn different_sizes_are_different_cache_entries() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "solid.png", &png(40, 40, [200, 100, 50]));
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        runtime.block_on(service.get(&source, 128)).unwrap();
        runtime.block_on(service.get(&source, 512)).unwrap();
        assert_eq!(service.decodes(), 2);
        assert_eq!(service.cache_hits(), 0);

        let sizes = walk(&cache)
            .into_iter()
            .filter_map(|path| {
                path.parent()
                    .and_then(|parent| parent.parent())
                    .and_then(|parent| parent.file_name())
                    .and_then(|name| name.to_str())
                    .map(str::to_string)
            })
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(sizes, ["128".to_string(), "512".to_string()].into());
    }

    #[test]
    fn a_corrupt_cache_entry_is_a_miss_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "solid.png", &png(32, 32, [9, 9, 9]));
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        lets_get(&runtime, &service, &source, 128);
        let entry = only_cache_file(&cache);
        std::fs::write(&entry, b"this is not a jpeg").unwrap();

        let regenerated = lets_get(&runtime, &service, &source, 128);
        assert!(regenerated.bytes.starts_with(&JPEG_MAGIC));
        assert_eq!(service.decodes(), 2, "a corrupt entry must be re-decoded");
        let stored = std::fs::read(&entry).unwrap();
        assert!(stored.starts_with(&JPEG_MAGIC), "entry must be repaired");
    }

    #[test]
    fn an_oversized_source_is_refused_before_decoding() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "big.png", &png(8, 8, [0, 0, 0]));
        let service = service(
            &dir.path().join("cache"),
            Bounds {
                source_bytes: 16,
                ..Bounds::default()
            },
        );
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert!(matches!(error, ThumbnailError::SourceTooLarge { .. }));
        assert_eq!(service.decodes(), 0);
    }

    #[test]
    fn a_pixel_bomb_is_refused_before_any_pixels_are_allocated() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "bomb.png", &png_bomb());
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNPROCESSABLE_ENTITY);
        match error {
            ThumbnailError::TooManyPixels {
                width,
                height,
                limit,
            } => {
                assert_eq!((width, height), (30_000, 30_000));
                assert_eq!(limit, MAX_PIXELS);
            }
            other => panic!("expected TooManyPixels, got {other:?}"),
        }
        assert_eq!(service.decodes(), 0, "the decoder must not have run");
        assert!(walk(&cache).is_empty(), "nothing may be cached");
    }

    #[test]
    fn a_low_pixel_budget_refuses_an_ordinary_photo() {
        // Proves the pixel cap is what stops it: with a tiny budget even a
        // valid 100x100 image is refused, and nothing reaches the decoder.
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "small.png", &png(100, 100, [4, 5, 6]));
        let service = service(
            &dir.path().join("cache"),
            Bounds {
                pixels: 1_000,
                ..Bounds::default()
            },
        );
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert!(matches!(
            error,
            ThumbnailError::TooManyPixels {
                width: 100,
                height: 100,
                ..
            }
        ));
        assert_eq!(service.decodes(), 0);
    }

    #[test]
    fn a_very_wide_image_is_refused_by_the_per_side_dimension_cap() {
        // 30000x10 is only 300 000 pixels, so the pixel budget alone would let
        // it through; the decoder's per-side limit catches it before decoding.
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "wide.png", &png_header(30_000, 10));
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(matches!(
            error,
            ThumbnailError::DimensionTooLarge {
                limit: MAX_DIMENSION
            }
        ));
        assert_eq!(service.decodes(), 0);
    }

    #[test]
    fn exif_orientation_is_applied_to_the_thumbnail() {
        // A wide image: red on the left, blue on the right. Rotated 90° CW
        // (EXIF orientation 6), the red half becomes the top. `render` is the
        // same function the service calls, so this covers the decode path.
        let mut source = image::RgbImage::new(40, 10);
        for (x, _, pixel) in source.enumerate_pixels_mut() {
            *pixel = if x < 20 {
                image::Rgb([255, 0, 0])
            } else {
                image::Rgb([0, 0, 255])
            };
        }
        let mut jpeg = Vec::new();
        DynamicImage::ImageRgb8(source)
            .write_to(&mut IoCursor::new(&mut jpeg), ImageFormat::Jpeg)
            .expect("JPEG encode");
        let tagged = splice_exif_orientation(&jpeg, 6);

        let upright = render(&jpeg, 64, MAX_PIXELS).unwrap();
        let upright = decode(&upright).to_rgb8();
        let left = upright.get_pixel(16, 32).0;
        let right = upright.get_pixel(48, 32).0;
        assert!(left[0] > 200 && left[2] < 60, "unrotated left is red");
        assert!(right[2] > 200 && right[0] < 60, "unrotated right is blue");

        let rotated = render(&tagged, 64, MAX_PIXELS).unwrap();
        let rotated = decode(&rotated).to_rgb8();
        let top = rotated.get_pixel(32, 16).0;
        let bottom = rotated.get_pixel(32, 48).0;
        assert!(
            top[0] > 200 && top[2] < 60,
            "orientation 6 must rotate the red half to the top, got {top:?}"
        );
        assert!(
            bottom[2] > 200 && bottom[0] < 60,
            "and the blue half to the bottom, got {bottom:?}"
        );
    }

    /// Splice an EXIF APP1 segment carrying only an orientation tag into an
    /// existing JPEG, right after the SOI marker.
    fn splice_exif_orientation(jpeg: &[u8], orientation: u8) -> Vec<u8> {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II\x2A\x00"); // little-endian TIFF magic
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset
        tiff.extend_from_slice(&1u16.to_le_bytes()); // one entry
        tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // Orientation tag
        tiff.extend_from_slice(&3u16.to_le_bytes()); // SHORT
        tiff.extend_from_slice(&1u32.to_le_bytes()); // count
        tiff.extend_from_slice(&u16::from(orientation).to_le_bytes());
        tiff.extend_from_slice(&[0, 0]); // value padding
        tiff.extend_from_slice(&0u32.to_le_bytes()); // next IFD
        let mut payload = b"Exif\x00\x00".to_vec();
        payload.extend_from_slice(&tiff);
        let mut out = vec![0xFF, 0xD8];
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&payload);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    // ── HEIC / AVIF: named refusals, no decoder, nothing allocated ───────

    /// An ISOBMFF file: a `ftyp` box naming `major` plus compatible brands,
    /// then `body`. Every phone photo container starts exactly like this.
    fn isobmff(major: &[u8; 4], compatible: &[&[u8; 4]], body: &[u8]) -> Vec<u8> {
        let mut brands = Vec::new();
        for brand in compatible {
            brands.extend_from_slice(*brand);
        }
        let size = 8 + 8 + brands.len();
        let mut out = Vec::new();
        out.extend_from_slice(&(size as u32).to_be_bytes());
        out.extend_from_slice(b"ftyp");
        out.extend_from_slice(major);
        out.extend_from_slice(&0u32.to_be_bytes()); // minor version
        out.extend_from_slice(&brands);
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn a_heic_is_refused_by_name_and_never_reaches_a_decoder() {
        let dir = tempfile::tempdir().unwrap();
        // A real iPhone brand with no decodable data at all: the refusal must
        // come from the `ftyp` box, not from an attempted decode.
        let source = write(
            dir.path(),
            "IMG_0001.HEIC",
            &isobmff(b"heic", &[b"mif1", b"heic"], b"\x00\x00\x00\x08free"),
        );
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let message = error.message();
        assert!(
            message.contains("HEIC"),
            "the refusal has to name the format, got {message:?}"
        );
        assert_eq!(
            service.decodes(),
            0,
            "no decoder may run for a HEIC file, so no pixel guard is needed"
        );
        assert_eq!(service.cache_hits(), 0);
        assert!(walk(&cache).is_empty(), "nothing may be cached");
    }

    #[test]
    fn an_avif_is_refused_by_name_and_the_major_brand_wins() {
        let dir = tempfile::tempdir().unwrap();
        // `avif` major brand with `mif1` among the compatible brands: the answer
        // has to say AVIF, not the generic HEIF the compatible list would give.
        let source = write(
            dir.path(),
            "photo.avif",
            &isobmff(b"avif", &[b"mif1", b"miaf"], b"\x00\x00\x00\x08free"),
        );
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert!(
            error.message().contains("AVIF"),
            "got {:?}",
            error.message()
        );
        assert_eq!(service.decodes(), 0);
    }

    #[test]
    fn a_malformed_heic_is_refused_cleanly_never_a_panic() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        let service = service(&cache, Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        // A `ftyp` that declares 64 bytes but ends after the brand: the size is
        // clamped to what is really there, so the brand is still named and
        // nothing past the buffer is read.
        let mut lying = isobmff(b"heic", &[b"mif1"], b"");
        lying.truncate(12);
        lying[0..4].copy_from_slice(&64u32.to_be_bytes());
        let path = write(dir.path(), "lying.heic", &lying);
        let error = runtime.block_on(service.get(&path, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert!(error.message().contains("HEIC"));

        // Truncated inside the box header: still a refusal, still no decoder.
        let path = write(dir.path(), "stub.heic", b"\x00\x00\x00\x18ftyp");
        let error = runtime.block_on(service.get(&path, 128)).unwrap_err();
        assert!(
            matches!(
                error.status(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE | StatusCode::UNPROCESSABLE_ENTITY
            ),
            "a truncated container is refused, not a 500: {:?}",
            error.status()
        );

        // A `.heic` name over bytes that are not a container: refused as an
        // unknown format, proving the answer never comes from the extension.
        let path = write(dir.path(), "fake.heic", b"this is not a container");
        let error = runtime.block_on(service.get(&path, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        assert_eq!(service.decodes(), 0, "no decoder may run");
        assert!(walk(&cache).is_empty(), "nothing may be cached");
    }

    #[test]
    fn an_unsupported_format_is_refused_with_415() {
        let dir = tempfile::tempdir().unwrap();
        // A real format we recognise but do not decode (BMP magic), with a
        // .png name so the answer cannot come from the extension.
        let mut bmp = b"BM".to_vec();
        bmp.resize(64, 0);
        let source = write(dir.path(), "really-a-bmp.png", &bmp);
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let error = runtime.block_on(service.get(&source, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert!(matches!(error, ThumbnailError::UnsupportedFormat));

        // Arbitrary bytes are refused the same way.
        let junk = write(dir.path(), "junk.jpg", b"not an image at all");
        let error = runtime.block_on(service.get(&junk, 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(service.decodes(), 0);
    }

    #[test]
    fn a_gif_uses_its_first_frame() {
        let dir = tempfile::tempdir().unwrap();
        let mut gif = Vec::new();
        {
            let mut encoder = GifEncoder::new(&mut gif);
            encoder.set_repeat(Repeat::Infinite).unwrap();
            let red = image::RgbaImage::from_pixel(24, 24, image::Rgba([255, 0, 0, 255]));
            let blue = image::RgbaImage::from_pixel(24, 24, image::Rgba([0, 0, 255, 255]));
            encoder
                .encode_frames([
                    Frame::from_parts(red, 0, 0, image::Delay::from_numer_denom_ms(100, 1)),
                    Frame::from_parts(blue, 0, 0, image::Delay::from_numer_denom_ms(100, 1)),
                ])
                .unwrap();
        }
        let source = write(dir.path(), "animated.gif", &gif);
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let thumbnail = runtime.block_on(service.get(&source, 128)).unwrap();
        let pixel = decode(&thumbnail.bytes).to_rgb8().get_pixel(64, 64).0;
        assert!(
            pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60,
            "first frame is red, got {pixel:?}"
        );
    }

    #[test]
    fn a_path_outside_the_mount_is_refused_by_the_boundary_check() {
        let allowed = Path::new(crate::FILES_ROOT);
        assert!(ensure_inside_mount(&allowed.join("tank/photos/a.jpg")).is_ok());
        assert!(ensure_inside_mount(Path::new("/run/nasty/external/sdb1/a.jpg")).is_ok());
        for refused in [
            "/etc/passwd",
            "/fsfoo/tank/a.jpg",
            "/run/nasty/externalx/sdb1/a.jpg",
        ] {
            assert_eq!(
                ensure_inside_mount(Path::new(refused))
                    .unwrap_err()
                    .status(),
                StatusCode::FORBIDDEN,
                "{refused} must be refused"
            );
        }

        // The production boundary the handler calls: traversal is refused
        // before touching the filesystem, and a scoped token cannot name a
        // sibling filesystem.
        assert!(
            crate::safe_read_path_for_request(
                "../../etc/passwd",
                &request(Role::Admin, None),
                "files.thumbnail"
            )
            .is_err()
        );
        assert_eq!(
            crate::safe_read_path_for_request(
                "other/a.jpg",
                &request(Role::Admin, Some("tank")),
                "files.thumbnail"
            ),
            Err(StatusCode::FORBIDDEN),
            "a filesystem-scoped session must not read a sibling filesystem"
        );
        // Owner-scoped API tokens are denied direct file access entirely.
        let mut owner = request(Role::Admin, None);
        owner.session.owner = Some("carol".to_string());
        assert_eq!(
            crate::safe_read_path_for_request("tank/a.jpg", &owner, "files.thumbnail"),
            Err(StatusCode::FORBIDDEN)
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_that_leaves_the_mount_is_refused() {
        // The handler's boundary canonicalises, so a symlink is judged by its
        // target. Reproduce that with a temp "mount" and a link to a temp
        // "outside": the canonical path no longer starts with the mount, which
        // is exactly the predicate `ensure_inside_mount` applies to /fs.
        let dir = tempfile::tempdir().unwrap();
        let mount = dir.path().join("mount");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&mount).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let secret = outside.join("secret.jpg");
        std::fs::write(&secret, b"secret").unwrap();
        let link = mount.join("link.jpg");
        std::os::unix::fs::symlink(&secret, &link).unwrap();

        let canonical = link.canonicalize().expect("link resolves");
        assert!(
            !inside_any_root(&canonical, &[mount.as_path()]),
            "a symlink out of the mount must not be served: {canonical:?}"
        );
        assert_eq!(
            ensure_inside_mount(&canonical).unwrap_err().status(),
            StatusCode::FORBIDDEN
        );
        // And an in-mount file still passes, so the test is not vacuous.
        let inside = mount.join("ok.jpg");
        std::fs::write(&inside, b"ok").unwrap();
        assert!(inside_any_root(
            &inside.canonicalize().unwrap(),
            &[mount.as_path()]
        ));
    }

    #[test]
    fn the_cache_key_changes_with_every_input() {
        let base = cache_key("/fs/tank/a.jpg", 1, 2, 256);
        assert_eq!(base, cache_key("/fs/tank/a.jpg", 1, 2, 256));
        for other in [
            cache_key("/fs/tank/b.jpg", 1, 2, 256),
            cache_key("/fs/tank/a.jpg", 3, 2, 256),
            cache_key("/fs/tank/a.jpg", 1, 4, 256),
            cache_key("/fs/tank/a.jpg", 1, 2, 128),
        ] {
            assert_ne!(base, other);
        }
        assert_eq!(base.len(), 64);
    }

    #[test]
    fn the_etag_is_quoted_and_understood_by_if_none_match() {
        let dir = tempfile::tempdir().unwrap();
        let source = write(dir.path(), "solid.png", &png(8, 8, [3, 3, 3]));
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let thumbnail = runtime.block_on(service.get(&source, 128)).unwrap();

        assert!(thumbnail.etag.starts_with('"') && thumbnail.etag.ends_with('"'));
        assert!(etag_matches(&thumbnail.etag, &thumbnail.etag));
        assert!(etag_matches(
            &format!("W/{}", thumbnail.etag),
            &thumbnail.etag
        ));
        assert!(etag_matches("*", &thumbnail.etag));
        assert!(etag_matches(
            &format!("\"other\", {}", thumbnail.etag),
            &thumbnail.etag
        ));
        assert!(!etag_matches("\"other\"", &thumbnail.etag));
        assert!(!etag_matches("", &thumbnail.etag));
    }

    #[test]
    fn only_the_fixed_sizes_are_accepted() {
        assert_eq!(parse_size(None), Ok(DEFAULT_SIZE));
        assert_eq!(parse_size(Some("")), Ok(DEFAULT_SIZE));
        for size in SIZES {
            assert_eq!(parse_size(Some(&size.to_string())), Ok(size));
        }
        for refused in ["0", "100", "1024", "abc", "-1", "256.0"] {
            assert!(
                parse_size(Some(refused)).is_err(),
                "{refused:?} must be refused"
            );
        }
    }

    #[test]
    fn eviction_removes_the_oldest_entries_until_under_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        std::fs::create_dir_all(&cache).unwrap();
        let mut paths = Vec::new();
        // index 0 is the oldest entry, index 2 the newest.
        for (index, seconds) in [(0, 100), (1, 200), (2, 300)] {
            let path = cache.join(format!("{index}.jpg"));
            std::fs::write(&path, vec![0u8; 1_000]).unwrap();
            let when = UNIX_EPOCH + Duration::from_secs(seconds);
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(when)
                .unwrap();
            paths.push(path);
        }
        // 3000 bytes, cap 2000: evict oldest first, down to 90% of the cap.
        let (remaining, removed) = evict_to_cap(&cache, 2_000);
        assert_eq!(removed, 2, "1000 bytes left is still above the 90% target");
        assert_eq!(remaining, 1_000);
        assert!(!paths[0].exists(), "the oldest entry must go first");
        assert!(!paths[1].exists(), "then the next oldest");
        assert!(paths[2].exists(), "the newest entry survives");
        // Under the cap nothing is touched.
        assert_eq!(evict_to_cap(&cache, 10_000), (1_000, 0));
    }

    #[test]
    fn the_service_evicts_when_the_disk_cap_is_exceeded() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        let first = write(dir.path(), "a.png", &png(64, 64, [255, 0, 0]));
        let second = write(dir.path(), "b.png", &png(64, 64, [0, 255, 0]));

        // Measure both thumbnails in a throwaway cache first, so the cap is
        // known exactly and the real cache starts empty.
        let probe = service(&dir.path().join("probe-cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let lens = [
            runtime
                .block_on(probe.get(&first, 128))
                .unwrap()
                .bytes
                .len(),
            runtime
                .block_on(probe.get(&second, 128))
                .unwrap()
                .bytes
                .len(),
        ];
        // Two entries must not fit, one must: the eviction target is 90% of the
        // cap, so the cap has to be above the largest entry.
        let cap = (*lens.iter().max().unwrap() as u64) * 12 / 10;
        let service = service(
            &cache,
            Bounds {
                cache_bytes: cap,
                ..Bounds::default()
            },
        );

        runtime.block_on(service.get(&first, 128)).unwrap();
        runtime.block_on(service.get(&second, 128)).unwrap();
        let files = walk(&cache);
        assert_eq!(
            files.len(),
            1,
            "the cache must hold only what fits: {files:?}"
        );
        let total: u64 = files
            .iter()
            .map(|path| std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0))
            .sum();
        assert!(total <= cap, "{total} bytes overflows the {cap} byte cap");

        // The evicted entry is re-decoded on demand, not an error.
        let again = runtime.block_on(service.get(&first, 128)).unwrap();
        assert!(again.bytes.starts_with(&JPEG_MAGIC));
    }

    #[test]
    fn a_directory_is_not_a_thumbnail_source() {
        let dir = tempfile::tempdir().unwrap();
        let service = service(&dir.path().join("cache"), Bounds::default());
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let error = runtime.block_on(service.get(dir.path(), 128)).unwrap_err();
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    }

    // ── helpers ─────────────────────────────────────────────────────────

    fn lets_get(
        runtime: &tokio::runtime::Runtime,
        service: &ThumbnailService,
        source: &Path,
        size: u32,
    ) -> Thumbnail {
        runtime
            .block_on(service.get(source, size))
            .expect("thumbnail")
    }

    fn walk(root: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else {
                    files.push(path);
                }
            }
        }
        files
    }

    fn only_cache_file(root: &Path) -> PathBuf {
        let files = walk(root);
        assert_eq!(
            files.len(),
            1,
            "expected exactly one cache entry: {files:?}"
        );
        files.into_iter().next().unwrap()
    }
}
