//! Capture metadata for the Photos wall: EXIF capture time, camera, orientation.
//!
//! `GET  /api/files/photo-info?path=<path under /fs>`      one image
//! `POST /api/files/photo-info/batch` `{"paths": ["…"]}`   up to 200 images
//!
//! ## Why this route exists
//!
//! The Photos wall used to group by the browse listing's `modified` field, which
//! is the file's **mtime**. That is the wrong clock for any photo that was
//! copied, un-archived or restored: `cp -p` keeps the date only sometimes and a
//! restore writes today's mtime, so a 2019 holiday lands in "today". DSM Photos
//! and fnOS group by the capture time the camera wrote into EXIF; this route
//! supplies it.
//!
//! ## Where the metadata comes from, and what is *not* blurred
//!
//! `source` says exactly where `captured_at` came from and is never inferred:
//!
//! * `exif` — `DateTimeOriginal` (0x9003) from the Exif sub-IFD, falling back to
//!   `DateTime` (0x0132) in IFD0. The value is the **wall clock the camera
//!   recorded**; EXIF carries no timezone, so it is encoded as if it were UTC
//!   and a client must render it with `timeZone: "utc"` to show what the camera
//!   said. Converting it to an instant would invent an offset the file does not
//!   contain.
//! * `mtime` — the file's own modification time (a real instant, rendered in the
//!   viewer's local zone). Also the honest fallback when there is no usable EXIF
//!   date, which is the common case for scans, screenshots and edited exports.
//!
//! An EXIF block that exists but whose date is unreadable still reports
//! `mtime`, so "the camera said nothing useful" and "there is no camera tag"
//! collapse into the same honest statement: this date came from the file.
//!
//! ## Why EXIF is parsed here instead of by the `image` crate
//!
//! `image` 0.25.10 exposes exactly one EXIF surface: `Orientation::from_exif_chunk`
//! plus a raw, JPEG-only `ImageDecoder::exif_metadata()` that hands back the
//! undecoded TIFF block. There is no tag API — nothing reads `DateTimeOriginal`,
//! `Make` or `Model` — so it cannot answer this route's question, and using it
//! would still leave a TIFF walk to write (while making coverage depend on which
//! decoder ran). The TIFF header inside APP1 is ~120 lines and every offset can
//! be checked against the buffer, which is what the tests pin.
//!
//! ## Bounds
//!
//! | bound | value | constant | why |
//! |---|---|---|---|
//! | header bytes read per image | 256 KiB | [`HEADER_PREFIX_BYTES`] | an APP1 Exif segment is at most 64 KiB and cameras put it first; a 100 MiB file never gets read |
//! | paths per batch call | 200 | [`MAX_PATHS_PER_CALL`] | exactly the wall's image budget (`PHOTO_SCAN_BUDGET.maxImages`); more are truncated and counted in `truncated` |
//! | concurrent prefix reads | 8 | [`INFO_CONCURRENCY`] | bounded open file handles and page-cache pressure |
//! | IFD entries walked | 512 | [`MAX_IFD_ENTRIES`] | a corrupt count field cannot spin |
//! | EXIF text kept | 128 bytes | [`MAX_TEXT_BYTES`] | `Make`/`Model` are short; a lying `count` cannot ask for a huge buffer |
//! | JPEG segments scanned | 512 | [`MAX_SEGMENTS`] | the marker walk always terminates |
//! | cached results | 4096 | `CACHE_ENTRIES` | in-memory, mtime-keyed; cleared wholesale when full |
//!
//! Beyond the 256 KiB prefix an EXIF block is simply not seen and the answer is
//! `source: "mtime"` with `prefix_truncated: true`, which says "we ran out of
//! prefix", not "this photo has no EXIF".
//!
//! ## Known limits (stated, not hidden)
//!
//! Only the JPEG APP1 segment is read, because that is where cameras put EXIF.
//! A PNG `eXIf` chunk, a WebP `EXIF` chunk or a HEIC `Exif` item therefore
//! reports `source: "mtime"`; `image` cannot decode HEIC at all without extra
//! features, and the other two are rare among camera files (a converted export
//! usually keeps no capture date, which is a fact about the file, not a bug
//! here). No XMP, no IPTC, no GPS: this route answers one question — when was
//! this photograph taken — and says where the answer came from.
//!
//! ## Cache
//!
//! Keyed on `(canonical path, mtime_ns, size)`, so a rewritten file is a miss and
//! nothing else invalidates an entry. It lives in a process-wide
//! `OnceLock<Mutex<HashMap>>` rather than on `AppState`: it is a pure memo of a
//! filesystem fact and does not need the engine's state wiring to grow. When it
//! reaches its cap the map is cleared (200 photos per wall load means the steady
//! state is a few hundred entries; an LRU would be more code for no measurable
//! win).
//!
//! ## Path scoping
//!
//! Identical to every other file read: `safe_read_path_for_request` canonicalises
//! under `/fs` (or an `@external` drive for an unscoped admin), so `..`, a
//! symlink that leaves the mount, a filesystem-scoped session naming a sibling
//! filesystem and any owner-scoped API token are refused before a byte is read.
//! `thumbnail::ensure_inside_mount` re-checks the canonical path, and
//! block-subvolume contents (a VM disk image) are refused.
//!
//! In the batch call a refused or unreadable path is one entry with an `error`
//! string — the rest of the wall must still load — while the single call answers
//! with the status code. Neither answer reveals anything a normal file read does
//! not.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::auth::EndpointAccess;

// ── Bounds ─────────────────────────────────────────────────────────────────

/// How many leading bytes of a file are read to find and parse EXIF.
pub(crate) const HEADER_PREFIX_BYTES: usize = 256 * 1024;
/// Paths accepted by one batch call; the surplus is truncated and counted.
pub(crate) const MAX_PATHS_PER_CALL: usize = 200;
/// Concurrent prefix reads inside one batch call.
pub(crate) const INFO_CONCURRENCY: usize = 8;
/// Cached results before the map is cleared.
const CACHE_ENTRIES: usize = 4096;
/// IFD entries walked per directory (a corrupt `count` cannot spin).
const MAX_IFD_ENTRIES: usize = 512;
/// Longest EXIF ASCII value kept (`Make`, `Model`, a date string).
const MAX_TEXT_BYTES: usize = 128;
/// JPEG segments scanned while looking for APP1.
const MAX_SEGMENTS: usize = 512;
/// APP1 payload prefix that identifies an Exif segment.
const EXIF_HEADER: &[u8] = b"Exif\0\0";

// ── The wire shape ─────────────────────────────────────────────────────────

/// Where [`PhotoInfo::captured_at`] came from. Serialised as `"exif"`/`"mtime"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CaptureSource {
    /// `DateTimeOriginal`, else `DateTime`, from the JPEG's APP1 Exif segment.
    Exif,
    /// The file's modification time: no usable EXIF date was found.
    Mtime,
}

/// One image's capture metadata.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PhotoInfo {
    /// Display path the caller asked for: relative to `/fs`, or `@external/…`.
    pub path: String,
    /// Never inferred: which clock `captured_at` is.
    pub source: CaptureSource,
    /// Epoch seconds. For `Exif` this is the camera's wall clock encoded as UTC
    /// (EXIF has no timezone); for `Mtime` it is a real instant.
    pub captured_at: i64,
    /// EXIF `Make` (0x010F), trimmed; absent when the tag is missing or empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_make: Option<String>,
    /// EXIF `Model` (0x0110), trimmed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_model: Option<String>,
    /// EXIF orientation 1..=8; 0 when unknown. The thumbnail route already
    /// applies it to the pixels — this is the raw value, for the lightbox.
    pub orientation: u16,
    /// Pixel width from the container header (0 when unreadable).
    pub width: u32,
    /// Pixel height from the container header (0 when unreadable).
    pub height: u32,
    /// The file is larger than [`HEADER_PREFIX_BYTES`], so an EXIF block beyond
    /// the prefix would be reported as "no EXIF" rather than parsed.
    pub prefix_truncated: bool,
    /// Per-path failure inside a batch call. The single call uses a status code
    /// instead, so this is absent from a successful lookup.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl PhotoInfo {
    /// An entry that could not be read: `source` is stated, never guessed.
    fn failed(path: String, error: impl Into<String>) -> Self {
        Self {
            path,
            source: CaptureSource::Mtime,
            captured_at: 0,
            camera_make: None,
            camera_model: None,
            orientation: 0,
            width: 0,
            height: 0,
            prefix_truncated: false,
            error: Some(error.into()),
        }
    }
}

/// The Exif tags this module reads. Every field is optional: a block that is
/// missing, truncated or self-contradictory simply yields fewer tags.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ExifTags {
    pub make: Option<String>,
    pub model: Option<String>,
    pub orientation: Option<u16>,
    pub pixel_width: Option<u32>,
    pub pixel_height: Option<u32>,
    /// 0x9003, the photograph's own date: what a photo viewer means by "taken".
    pub datetime_original: Option<String>,
    /// 0x0132, the date the camera recorded for the file (fallback only).
    pub datetime: Option<String>,
}

// ── JPEG APP1 lookup ───────────────────────────────────────────────────────

/// The TIFF block inside the first APP1 Exif segment, or `None`.
///
/// Walks JPEG markers with every read bounds-checked and a hard segment cap, so
/// a truncated file, a lying segment length or a stream of fill bytes all end in
/// `None` instead of a panic. `None` is "no EXIF", which the caller reports as
/// `source: mtime`.
pub(crate) fn find_app1_exif(prefix: &[u8]) -> Option<&[u8]> {
    if prefix.get(0..2) != Some(&[0xFF, 0xD8]) {
        return None;
    }
    let mut at = 2usize;
    for _ in 0..MAX_SEGMENTS {
        // Fill bytes: a marker may be preceded by any number of 0xFF.
        while prefix.get(at) == Some(&0xFF) {
            at = at.checked_add(1)?;
        }
        let marker = *prefix.get(at)?;
        at = at.checked_add(1)?;
        match marker {
            // TEM and RSTn are standalone: no length field follows.
            0x01 | 0xD0..=0xD7 => continue,
            // Start of scan / end of image: no metadata after this point.
            0xDA | 0xD9 => return None,
            _ => {}
        }
        let high = usize::from(*prefix.get(at)?);
        let low = usize::from(*prefix.get(at.checked_add(1)?)?);
        let length = (high << 8) | low;
        // A length below 2 would point at its own field: refuse rather than loop.
        if length < 2 {
            return None;
        }
        let start = at.checked_add(2)?;
        let end = start.checked_add(length - 2)?;
        let payload = prefix.get(start..end)?;
        if marker == 0xE1 && payload.starts_with(EXIF_HEADER) {
            return payload.get(EXIF_HEADER.len()..);
        }
        at = end;
    }
    None
}

/// Pixel dimensions from the container header, without decoding any pixels.
///
/// Uses the `image` crate's header-only entry point for exactly the formats the
/// thumbnail route serves, so a JPEG's SOFn / PNG's IHDR / GIF's and WebP's
/// frame header are read and nothing is allocated for image data. `None` falls
/// back to the EXIF pixel tags, then to 0 — never to a guess.
pub(crate) fn header_dimensions(prefix: &[u8]) -> Option<(u32, u32)> {
    let format = image::guess_format(prefix).ok()?;
    if !matches!(
        format,
        image::ImageFormat::Jpeg
            | image::ImageFormat::Png
            | image::ImageFormat::Gif
            | image::ImageFormat::WebP
    ) {
        return None;
    }
    let reader = image::ImageReader::with_format(Cursor::new(prefix), format);
    reader
        .into_dimensions()
        .ok()
        .filter(|(width, height)| *width > 0 && *height > 0)
}

// ── Bounds-checked TIFF reads ──────────────────────────────────────────────

fn read_u16(buf: &[u8], at: usize, big: bool) -> Option<u16> {
    let end = at.checked_add(2)?;
    let bytes = buf.get(at..end)?;
    let pair = [bytes[0], bytes[1]];
    Some(if big {
        u16::from_be_bytes(pair)
    } else {
        u16::from_le_bytes(pair)
    })
}

fn read_u32(buf: &[u8], at: usize, big: bool) -> Option<u32> {
    let end = at.checked_add(4)?;
    let bytes = buf.get(at..end)?;
    let quad = [bytes[0], bytes[1], bytes[2], bytes[3]];
    Some(if big {
        u32::from_be_bytes(quad)
    } else {
        u32::from_le_bytes(quad)
    })
}

/// Read `count` ASCII bytes at `at`, stopping at the first NUL.
///
/// `count` is attacker-controlled, so it is capped at [`MAX_TEXT_BYTES`] before
/// it is used as a length: a declared 4 GiB string is refused, not allocated.
fn read_ascii(buf: &[u8], at: usize, count: usize) -> Option<String> {
    if count == 0 || count > MAX_TEXT_BYTES {
        return None;
    }
    let end = at.checked_add(count)?;
    let bytes = buf.get(at..end)?;
    let end = bytes
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(bytes.len());
    let text = String::from_utf8_lossy(&bytes[..end]).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// An ASCII tag value: inline when it fits in the 4-byte slot, else at the
/// offset the slot holds.
fn ascii_entry(tiff: &[u8], kind: u16, count: usize, value_at: usize, big: bool) -> Option<String> {
    const TYPE_ASCII: u16 = 2;
    if kind != TYPE_ASCII {
        return None;
    }
    if count <= 4 {
        return read_ascii(tiff, value_at, count);
    }
    let at = read_u32(tiff, value_at, big)? as usize;
    read_ascii(tiff, at, count)
}

/// A single SHORT tag value (orientation), stored inline.
fn short_entry(tiff: &[u8], kind: u16, count: usize, value_at: usize, big: bool) -> Option<u16> {
    const TYPE_SHORT: u16 = 3;
    if kind != TYPE_SHORT || count != 1 {
        return None;
    }
    read_u16(tiff, value_at, big)
}

/// A single LONG or SHORT tag value (the Exif sub-IFD pointer, pixel dims).
fn number_entry(tiff: &[u8], kind: u16, count: usize, value_at: usize, big: bool) -> Option<u32> {
    const TYPE_SHORT: u16 = 3;
    const TYPE_LONG: u16 = 4;
    if count != 1 {
        return None;
    }
    match kind {
        TYPE_SHORT => read_u16(tiff, value_at, big).map(u32::from),
        TYPE_LONG => read_u32(tiff, value_at, big),
        _ => None,
    }
}

// ── EXIF / TIFF parsing ────────────────────────────────────────────────────

/// Parse the TIFF block inside an APP1 Exif segment.
///
/// Returns whatever the block actually contains: a block whose byte-order marker
/// is not `II`/`MM`, whose magic is not 42, whose IFD offset is outside the
/// buffer or whose entry offsets are impossible yields [`ExifTags::default`].
/// There is no path from any input to a panic or an out-of-bounds read — every
/// offset goes through `slice::get` and every arithmetic step is checked.
pub(crate) fn parse_exif(tiff: &[u8]) -> ExifTags {
    let mut tags = ExifTags::default();
    let big = match tiff.get(0..2) {
        Some([0x49, 0x49]) => false, // "II": Intel, little-endian
        Some([0x4D, 0x4D]) => true,  // "MM": Motorola, big-endian
        _ => return tags,
    };
    const TIFF_MAGIC: u16 = 42;
    if read_u16(tiff, 2, big) != Some(TIFF_MAGIC) {
        return tags;
    }
    let Some(ifd0) = read_u32(tiff, 4, big) else {
        return tags;
    };
    // IFD0: camera identity, orientation, and a pointer to the Exif sub-IFD.
    let exif_ifd = walk_ifd(tiff, ifd0 as usize, big, &mut tags, true);
    if let Some(offset) = exif_ifd {
        // Walked once, so a pointer loop cannot recurse.
        walk_ifd(tiff, offset as usize, big, &mut tags, false);
    }
    tags
}

/// Walk one IFD, collecting the tags this module understands.
///
/// Returns the Exif sub-IFD offset when `read_pointer` is set and the directory
/// carries one.
fn walk_ifd(
    tiff: &[u8],
    offset: usize,
    big: bool,
    tags: &mut ExifTags,
    read_pointer: bool,
) -> Option<u32> {
    const TAG_MAKE: u16 = 0x010F;
    const TAG_MODEL: u16 = 0x0110;
    const TAG_ORIENTATION: u16 = 0x0112;
    const TAG_DATETIME: u16 = 0x0132;
    const TAG_EXIF_IFD: u16 = 0x8769;
    const TAG_DATETIME_ORIGINAL: u16 = 0x9003;
    const TAG_PIXEL_WIDTH: u16 = 0xA002;
    const TAG_PIXEL_HEIGHT: u16 = 0xA003;
    const TYPE_LONG: u16 = 4;

    let declared = usize::from(read_u16(tiff, offset, big)?);
    let count = declared.min(MAX_IFD_ENTRIES);
    let mut exif_pointer = None;
    for index in 0..count {
        let Some(entry) = offset.checked_add(2)?.checked_add(index * 12) else {
            return exif_pointer;
        };
        let Some(tag) = read_u16(tiff, entry, big) else {
            return exif_pointer;
        };
        let Some(kind) = read_u16(tiff, entry + 2, big) else {
            return exif_pointer;
        };
        let Some(values) = read_u32(tiff, entry + 4, big) else {
            return exif_pointer;
        };
        let value_at = entry + 8;
        match tag {
            TAG_EXIF_IFD if read_pointer && kind == TYPE_LONG => {
                exif_pointer = read_u32(tiff, value_at, big);
            }
            // First occurrence wins: a block that repeats a tag cannot overwrite
            // the value already read.
            TAG_MAKE if tags.make.is_none() => {
                tags.make = ascii_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_MODEL if tags.model.is_none() => {
                tags.model = ascii_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_DATETIME if tags.datetime.is_none() => {
                tags.datetime = ascii_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_DATETIME_ORIGINAL if tags.datetime_original.is_none() => {
                tags.datetime_original = ascii_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_ORIENTATION if tags.orientation.is_none() => {
                tags.orientation = short_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_PIXEL_WIDTH if tags.pixel_width.is_none() => {
                tags.pixel_width = number_entry(tiff, kind, values as usize, value_at, big);
            }
            TAG_PIXEL_HEIGHT if tags.pixel_height.is_none() => {
                tags.pixel_height = number_entry(tiff, kind, values as usize, value_at, big);
            }
            _ => {}
        }
    }
    exif_pointer
}

/// Parse an EXIF `YYYY:MM:DD HH:MM:SS` string into epoch seconds **as if the
/// wall clock were UTC**, which is how a zone-less EXIF time is reported.
///
/// Tolerates single-digit fields and a missing seconds field (some writers emit
/// `2024:03:05 14:30`); rejects anything else rather than guessing.
pub(crate) fn parse_exif_datetime(raw: &str) -> Option<i64> {
    let (date, time) = raw.trim().split_once(' ')?;
    let mut date_parts = date.split(':');
    let year = digits(date_parts.next()?, 4)?;
    let month = digits(date_parts.next()?, 2)?;
    let day = digits(date_parts.next()?, 2)?;
    if date_parts.next().is_some() {
        return None;
    }
    let mut time_parts = time.split(':');
    let hour = digits(time_parts.next()?, 2)?;
    let minute = digits(time_parts.next()?, 2)?;
    let second = match time_parts.next() {
        Some(part) => digits(part, 2)?,
        None => 0,
    };
    if time_parts.next().is_some() {
        return None;
    }
    let date = chrono::NaiveDate::from_ymd_opt(year as i32, month as u32, day as u32)?;
    // EXIF writers do emit a leap second (:60); clamp rather than lose the date.
    let time = chrono::NaiveTime::from_hms_opt(hour as u32, minute as u32, second.min(59) as u32)?;
    Some(date.and_time(time).and_utc().timestamp())
}

/// A decimal field of at most `max` digits. Anything else — empty, signed,
/// wider than the field, non-ASCII — is `None`.
fn digits(raw: &str, max: usize) -> Option<i64> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > max || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    raw.parse::<i64>().ok()
}

// ── One image ──────────────────────────────────────────────────────────────

/// Everything decidable from a file's header prefix plus its mtime.
///
/// Pure: no I/O, no panic. `mtime` is the fallback capture time and
/// `prefix_truncated` says whether the prefix is the whole file.
pub(crate) fn analyze(prefix: &[u8], mtime: i64, prefix_truncated: bool) -> PhotoInfo {
    let tags = match find_app1_exif(prefix) {
        Some(tiff) => parse_exif(tiff),
        None => ExifTags::default(),
    };
    let exif_time = tags
        .datetime_original
        .as_deref()
        .and_then(parse_exif_datetime)
        .or_else(|| tags.datetime.as_deref().and_then(parse_exif_datetime));
    let (source, captured_at) = match exif_time {
        Some(seconds) => (CaptureSource::Exif, seconds),
        None => (CaptureSource::Mtime, mtime),
    };
    // The container header is the pixels actually stored; the EXIF pixel tags
    // are the fallback when the header is not one this engine understands.
    let exif_dimensions = match (tags.pixel_width, tags.pixel_height) {
        (Some(width), Some(height)) if width > 0 && height > 0 => Some((width, height)),
        _ => None,
    };
    let (width, height) = header_dimensions(prefix)
        .or(exif_dimensions)
        .unwrap_or((0, 0));
    PhotoInfo {
        path: String::new(),
        source,
        captured_at,
        camera_make: tags.make,
        camera_model: tags.model,
        orientation: tags.orientation.unwrap_or(0),
        width,
        height,
        prefix_truncated,
        error: None,
    }
}

/// Why one file could not be read. Mapped to a status by [`InfoError::status`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InfoError {
    NotFound,
    NotAFile,
    Unreadable,
}

impl InfoError {
    fn status(self) -> StatusCode {
        match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::NotAFile => StatusCode::BAD_REQUEST,
            Self::Unreadable => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::NotFound => "File not found",
            Self::NotAFile => "Cannot read photo metadata for a directory",
            Self::Unreadable => "Cannot read the file",
        }
    }
}

/// Key that makes a cached answer self-invalidating: the file that was read, and
/// the two `stat` fields that prove it is still that file.
type CacheKey = (PathBuf, u128, u64);

fn cache() -> &'static Mutex<HashMap<CacheKey, PhotoInfo>> {
    static CACHE: OnceLock<Mutex<HashMap<CacheKey, PhotoInfo>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A poisoned cache mutex is not a reason to fail a photo lookup: the map holds
/// nothing that cannot be recomputed, so the lock is taken back.
fn cache_guard() -> std::sync::MutexGuard<'static, HashMap<CacheKey, PhotoInfo>> {
    cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn cache_get(key: &CacheKey) -> Option<PhotoInfo> {
    cache_guard().get(key).cloned()
}

fn cache_put(key: CacheKey, info: PhotoInfo) {
    let mut entries = cache_guard();
    if entries.len() >= CACHE_ENTRIES {
        entries.clear();
    }
    entries.insert(key, info);
}

/// Read at most `limit` bytes from the start of `target`.
async fn read_prefix(target: &Path, limit: usize) -> std::io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(target).await?;
    let mut bytes = Vec::with_capacity(limit.min(64 * 1024));
    file.take(limit as u64).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

/// Stat, read the header prefix, analyse — the whole per-file pipeline.
///
/// `display` is echoed back in `path` so a batch caller can map answers to
/// questions without assuming the order survived.
pub(crate) async fn load_info(display: String, target: &Path) -> Result<PhotoInfo, InfoError> {
    let meta = tokio::fs::metadata(target)
        .await
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => InfoError::NotFound,
            _ => InfoError::Unreadable,
        })?;
    if !meta.is_file() {
        return Err(InfoError::NotAFile);
    }
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|age| age.as_nanos())
        .unwrap_or(0);
    let mtime = i64::try_from(mtime_ns / 1_000_000_000).unwrap_or(0);
    let len = meta.len();
    let key: CacheKey = (target.to_path_buf(), mtime_ns, len);
    if let Some(mut info) = cache_get(&key) {
        info.path = display;
        return Ok(info);
    }
    let prefix = read_prefix(target, HEADER_PREFIX_BYTES)
        .await
        .map_err(|_| InfoError::Unreadable)?;
    let mut info = analyze(&prefix, mtime, len > HEADER_PREFIX_BYTES as u64);
    info.path = display;
    cache_put(key, info.clone());
    Ok(info)
}

/// Resolve one request path exactly like every other file read, then hand back
/// the canonical target.
///
/// Split out so the scoping test can exercise this endpoint's own resolver
/// without an HTTP server.
pub(crate) fn scoped_target(
    requested: &str,
    authenticated: &crate::AuthenticatedRequest,
    endpoint: &str,
) -> Result<PathBuf, StatusCode> {
    let target = crate::safe_read_path_for_request(requested, authenticated, endpoint)?;
    if crate::thumbnail::ensure_inside_mount(&target).is_err() {
        return Err(StatusCode::FORBIDDEN);
    }
    if crate::is_inside_block_subvolume(&target) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(target)
}

/// One batch entry: the info, or the reason there is none.
async fn resolve_one(requested: String, authenticated: &crate::AuthenticatedRequest) -> PhotoInfo {
    let target = match scoped_target(&requested, authenticated, "files.photo_info.batch") {
        Ok(target) => target,
        Err(status) => return PhotoInfo::failed(requested, refusal_message(status)),
    };
    match load_info(requested.clone(), &target).await {
        Ok(info) => info,
        Err(error) => PhotoInfo::failed(requested, error.message()),
    }
}

fn refusal_message(status: StatusCode) -> &'static str {
    match status {
        StatusCode::FORBIDDEN => "Path is outside this session's storage scope",
        StatusCode::NOT_FOUND => "File not found",
        _ => "Invalid path",
    }
}

// ── Batch bound ────────────────────────────────────────────────────────────

/// Keep at most [`MAX_PATHS_PER_CALL`] paths; report how many were dropped.
///
/// Truncation (rather than a 400) is what keeps a wall that grows past the cap
/// rendering: the first 200 photos get truthful dates and the page says the rest
/// were not looked up. The number is in the response, never silent.
pub(crate) fn truncate_paths(paths: &[String]) -> (&[String], usize) {
    if paths.len() <= MAX_PATHS_PER_CALL {
        (paths, 0)
    } else {
        (
            &paths[..MAX_PATHS_PER_CALL],
            paths.len() - MAX_PATHS_PER_CALL,
        )
    }
}

// ── HTTP handlers ──────────────────────────────────────────────────────────

/// `GET /api/files/photo-info?path=…` — one image's capture metadata.
pub(crate) async fn handler(
    headers: HeaderMap,
    State(state): State<std::sync::Arc<crate::AppState>>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Read,
        "files.photo_info",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(error) => return error.into_response(),
    };
    let requested = match params.get("path").filter(|path| !path.is_empty()) {
        Some(path) => path.clone(),
        None => {
            return (
                StatusCode::BAD_REQUEST,
                axum::Json(json!({ "error": "path is required" })),
            )
                .into_response();
        }
    };
    let target = match scoped_target(&requested, &authenticated, "files.photo_info") {
        Ok(target) => target,
        Err(status) => {
            return (
                status,
                axum::Json(json!({ "error": refusal_message(status) })),
            )
                .into_response();
        }
    };
    match load_info(requested, &target).await {
        Ok(info) => (StatusCode::OK, axum::Json(info)).into_response(),
        Err(error) => (
            error.status(),
            axum::Json(json!({ "error": error.message() })),
        )
            .into_response(),
    }
}

/// Body of `POST /api/files/photo-info/batch`.
#[derive(Debug, Deserialize)]
pub(crate) struct BatchRequest {
    #[serde(default)]
    pub paths: Vec<String>,
}

/// `POST /api/files/photo-info/batch` — one round trip for a whole wall.
///
/// The wall needs up to 200 dates, so a per-image round trip is not acceptable.
/// Each file costs one `stat` plus one bounded prefix read; answers are cached
/// by mtime, and at most [`MAX_PATHS_PER_CALL`] paths are served per call.
pub(crate) async fn batch_handler(
    headers: HeaderMap,
    State(state): State<std::sync::Arc<crate::AppState>>,
    axum::Json(body): axum::Json<BatchRequest>,
) -> Response {
    let authenticated = match crate::validate_bearer(
        &headers,
        &state.auth,
        EndpointAccess::Read,
        "files.photo_info.batch",
    )
    .await
    {
        Ok(authenticated) => authenticated,
        Err(error) => return error.into_response(),
    };
    let (requested, truncated) = truncate_paths(&body.paths);
    let mut photos = Vec::with_capacity(requested.len());
    // Bounded concurrency: `chunks` caps open files and in-flight reads at
    // `INFO_CONCURRENCY`, so a 200-photo wall is a handful of batches.
    for chunk in requested.chunks(INFO_CONCURRENCY) {
        let batch = futures_util::future::join_all(
            chunk
                .iter()
                .map(|path| resolve_one(path.clone(), &authenticated)),
        );
        photos.extend(batch.await);
    }
    (
        StatusCode::OK,
        axum::Json(json!({
            "photos": photos,
            // Stated so the caller never has to guess the bounds: the wall shows
            // "N photos were not looked up" instead of pretending.
            "requested": body.paths.len(),
            "limit": MAX_PATHS_PER_CALL,
            "truncated": truncated,
            "prefixBytes": HEADER_PREFIX_BYTES,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{Role, Session};

    // ── A hand-built TIFF inside a real JPEG ─────────────────────────────

    /// One IFD entry: a tag, a TIFF type, and its value.
    enum Payload {
        Text(String),
        Short(u16),
        Long(u32),
    }

    struct Tag {
        tag: u16,
        kind: u16,
        payload: Payload,
    }

    const TYPE_ASCII: u16 = 2;
    const TYPE_SHORT: u16 = 3;
    const TYPE_LONG: u16 = 4;

    fn ascii(tag: u16, text: &str) -> Tag {
        Tag {
            tag,
            kind: TYPE_ASCII,
            payload: Payload::Text(text.to_string()),
        }
    }

    fn short(tag: u16, value: u16) -> Tag {
        Tag {
            tag,
            kind: TYPE_SHORT,
            payload: Payload::Short(value),
        }
    }

    fn long(tag: u16, value: u32) -> Tag {
        Tag {
            tag,
            kind: TYPE_LONG,
            payload: Payload::Long(value),
        }
    }

    /// The value bytes in the block's own byte order, NUL terminator included.
    fn entry_bytes(entry: &Tag, big: bool) -> Vec<u8> {
        match &entry.payload {
            Payload::Text(text) => {
                let mut bytes = text.as_bytes().to_vec();
                bytes.push(0);
                bytes
            }
            Payload::Short(value) => {
                if big {
                    value.to_be_bytes().to_vec()
                } else {
                    value.to_le_bytes().to_vec()
                }
            }
            Payload::Long(value) => {
                if big {
                    value.to_be_bytes().to_vec()
                } else {
                    value.to_le_bytes().to_vec()
                }
            }
        }
    }

    fn entry_count(entry: &Tag) -> u32 {
        match &entry.payload {
            Payload::Text(text) => text.len() as u32 + 1,
            _ => 1,
        }
    }

    /// Serialise a TIFF block. `big` selects the byte order written into the
    /// header *and* used for every field, so an `MM` fixture is a real
    /// big-endian block rather than a mislabelled little-endian one.
    fn build_tiff(big: bool, ifd0: Vec<Tag>, exif: Vec<Tag>) -> Vec<u8> {
        let put_u16 = |out: &mut Vec<u8>, value: u16| {
            if big {
                out.extend_from_slice(&value.to_be_bytes());
            } else {
                out.extend_from_slice(&value.to_le_bytes());
            }
        };
        let put_u32 = |out: &mut Vec<u8>, value: u32| {
            if big {
                out.extend_from_slice(&value.to_be_bytes());
            } else {
                out.extend_from_slice(&value.to_le_bytes());
            }
        };

        let pointer = !exif.is_empty();
        let primary_count = ifd0.len() + usize::from(pointer);
        let ifd0_offset = 8usize;
        let exif_offset = ifd0_offset + (2 + primary_count * 12 + 4);
        let exif_size = if pointer { 2 + exif.len() * 12 + 4 } else { 0 };
        let data_offset = exif_offset + exif_size;

        // Values longer than the 4-byte slot live after the directories; their
        // offset is only known once the layout above is fixed.
        let mut data: Vec<u8> = Vec::new();
        let mut render = |out: &mut Vec<u8>, entry: &Tag| {
            let bytes = entry_bytes(entry, big);
            put_u16(out, entry.tag);
            put_u16(out, entry.kind);
            put_u32(out, entry_count(entry));
            if bytes.len() > 4 {
                put_u32(out, (data_offset + data.len()) as u32);
                data.extend_from_slice(&bytes);
            } else {
                let mut padded = bytes;
                padded.resize(4, 0);
                out.extend_from_slice(&padded);
            }
        };

        let mut out = Vec::new();
        out.extend_from_slice(if big { b"MM" } else { b"II" });
        put_u16(&mut out, 42); // TIFF magic
        put_u32(&mut out, ifd0_offset as u32);
        put_u16(&mut out, primary_count as u16);
        for entry in &ifd0 {
            render(&mut out, entry);
        }
        if pointer {
            // 0x8769: Exif sub-IFD pointer, patched to the real offset.
            put_u16(&mut out, 0x8769);
            put_u16(&mut out, TYPE_LONG);
            put_u32(&mut out, 1);
            put_u32(&mut out, exif_offset as u32);
        }
        put_u32(&mut out, 0); // no next IFD
        if pointer {
            put_u16(&mut out, exif.len() as u16);
            for entry in &exif {
                render(&mut out, entry);
            }
            put_u32(&mut out, 0);
        }
        assert_eq!(out.len(), data_offset, "fixture layout must be exact");
        out.extend_from_slice(&data);
        out
    }

    /// A real 40×10 JPEG, so the SOFn header the dimension path reads is a real
    /// one (and the EXIF splice does not have to emulate it).
    fn base_jpeg() -> Vec<u8> {
        let image = image::RgbImage::from_pixel(40, 10, image::Rgb([10, 20, 30]));
        let mut out = Vec::new();
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Jpeg)
            .expect("JPEG encode");
        out
    }

    /// Splice an APP1 Exif segment right after the SOI marker.
    fn jpeg_with_tiff(tiff: &[u8]) -> Vec<u8> {
        let jpeg = base_jpeg();
        let mut payload = EXIF_HEADER.to_vec();
        payload.extend_from_slice(tiff);
        let mut out = vec![0xFF, 0xD8];
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&payload);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    const TAKEN: &str = "2024:03:05 14:30:00";

    /// The epoch `parse_exif_datetime` must produce for [`TAKEN`].
    fn taken_epoch() -> i64 {
        epoch(2024, 3, 5, 14, 30, 0)
    }

    fn epoch(year: i32, month: u32, day: u32, hour: u32, minute: u32, second: u32) -> i64 {
        chrono::NaiveDate::from_ymd_opt(year, month, day)
            .unwrap()
            .and_hms_opt(hour, minute, second)
            .unwrap()
            .and_utc()
            .timestamp()
    }

    // ── The EXIF parser ──────────────────────────────────────────────────

    #[test]
    fn datetime_original_is_the_capture_time() {
        let tiff = build_tiff(
            false,
            vec![],
            vec![
                ascii(0x9003, TAKEN),
                ascii(0x010F, "Canon"),
                ascii(0x0110, "Canon EOS R6"),
                short(0x0112, 6),
                long(0xA002, 4032),
                long(0xA003, 3024),
            ],
        );
        let tags = parse_exif(&tiff);
        assert_eq!(tags.datetime_original.as_deref(), Some(TAKEN));
        assert_eq!(tags.make.as_deref(), Some("Canon"));
        assert_eq!(tags.model.as_deref(), Some("Canon EOS R6"));
        assert_eq!(tags.orientation, Some(6));
        assert_eq!(
            (tags.pixel_width, tags.pixel_height),
            (Some(4032), Some(3024))
        );
        assert_eq!(parse_exif_datetime(TAKEN), Some(taken_epoch()));

        let info = analyze(&jpeg_with_tiff(&tiff), 1_700_000_000, false);
        assert_eq!(info.source, CaptureSource::Exif, "EXIF must win over mtime");
        assert_eq!(info.captured_at, taken_epoch());
        assert_eq!(info.camera_make.as_deref(), Some("Canon"));
        assert_eq!(info.orientation, 6);
        // Dimensions come from the JPEG's own SOFn, not from a decode.
        assert_eq!((info.width, info.height), (40, 10));
    }

    #[test]
    fn ifd0_datetime_is_the_fallback_before_mtime() {
        let tiff = build_tiff(false, vec![ascii(0x0132, "2019:07:04 08:05:06")], vec![]);
        let tags = parse_exif(&tiff);
        assert_eq!(tags.datetime.as_deref(), Some("2019:07:04 08:05:06"));
        assert_eq!(tags.datetime_original, None);

        let info = analyze(&jpeg_with_tiff(&tiff), 1_700_000_000, false);
        assert_eq!(info.source, CaptureSource::Exif);
        assert_eq!(info.captured_at, epoch(2019, 7, 4, 8, 5, 6));
    }

    #[test]
    fn datetime_original_wins_over_datetime_in_the_same_block() {
        let tiff = build_tiff(
            false,
            vec![ascii(0x0132, "2019:07:04 08:05:06")],
            vec![ascii(0x9003, TAKEN)],
        );
        let info = analyze(&jpeg_with_tiff(&tiff), 0, false);
        assert_eq!(info.captured_at, taken_epoch());
    }

    #[test]
    fn both_byte_orders_parse_the_same_tags() {
        let little = build_tiff(
            false,
            vec![ascii(0x010F, "Nikon")],
            vec![ascii(0x9003, TAKEN), short(0x0112, 8)],
        );
        let big = build_tiff(
            true,
            vec![ascii(0x010F, "Nikon")],
            vec![ascii(0x9003, TAKEN), short(0x0112, 8)],
        );
        let le = parse_exif(&little);
        let be = parse_exif(&big);
        assert_eq!(le, be, "II and MM must decode to the same tags");
        assert_eq!(le.make.as_deref(), Some("Nikon"));
        assert_eq!(le.orientation, Some(8));
        assert_eq!(le.datetime_original.as_deref(), Some(TAKEN));
        // And the same capture time through the whole pipeline.
        assert_eq!(
            analyze(&jpeg_with_tiff(&little), 5, false).captured_at,
            analyze(&jpeg_with_tiff(&big), 5, false).captured_at
        );
    }

    #[test]
    fn a_wrong_byte_order_yields_no_exif_instead_of_a_panic() {
        // Fields written little-endian but labelled "MM": every offset read is
        // nonsense, which must be refused, not followed.
        let mut mislabelled = build_tiff(false, vec![ascii(0x010F, "Canon")], vec![]);
        mislabelled[0] = b'M';
        mislabelled[1] = b'M';
        assert_eq!(parse_exif(&mislabelled), ExifTags::default());
        assert_eq!(
            analyze(&jpeg_with_tiff(&mislabelled), 7, false).source,
            CaptureSource::Mtime
        );

        // The reverse: big-endian fields labelled "II".
        let mut other = build_tiff(true, vec![ascii(0x010F, "Canon")], vec![]);
        other[0] = b'I';
        other[1] = b'I';
        assert_eq!(parse_exif(&other), ExifTags::default());

        // Neither marker at all.
        assert_eq!(
            parse_exif(b"XX\x2A\x00\x08\x00\x00\x00"),
            ExifTags::default()
        );
        assert_eq!(parse_exif(b""), ExifTags::default());
        assert_eq!(parse_exif(b"II"), ExifTags::default());
    }

    #[test]
    fn a_malformed_offset_is_refused_rather_than_followed() {
        // IFD0 at a huge offset.
        let mut outside = build_tiff(false, vec![ascii(0x010F, "Canon")], vec![]);
        outside[4..8].copy_from_slice(&0xFFFF_FFF0u32.to_le_bytes());
        assert_eq!(parse_exif(&outside), ExifTags::default());

        // An ASCII value whose offset points past the block.
        let mut bad_value = build_tiff(false, vec![ascii(0x010F, "Canon EOS R6")], vec![]);
        let entry = 8 + 2; // first entry of IFD0
        bad_value[entry + 8..entry + 12].copy_from_slice(&0x0000_FFFFu32.to_le_bytes());
        assert_eq!(
            parse_exif(&bad_value).make,
            None,
            "an impossible value offset is not a panic"
        );

        // A declared entry count of 65535 in a 30-byte block: the walk stops.
        let mut lying = build_tiff(false, vec![ascii(0x010F, "Canon")], vec![]);
        lying[8..10].copy_from_slice(&u16::MAX.to_le_bytes());
        let _ = parse_exif(&lying); // must simply return what it could read

        // An Exif sub-IFD pointer that leaves the block.
        let mut bad_pointer = build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]);
        let pointer_entry = 8 + 2;
        bad_pointer[pointer_entry + 8..pointer_entry + 12]
            .copy_from_slice(&0xFFFF_0000u32.to_le_bytes());
        assert_eq!(parse_exif(&bad_pointer).datetime_original, None);
    }

    #[test]
    fn a_truncated_segment_is_no_exif() {
        // APP1 declares a length longer than the bytes that follow.
        let mut truncated = jpeg_with_tiff(&build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]));
        truncated[4..6].copy_from_slice(&0x7FFFu16.to_be_bytes());
        assert_eq!(find_app1_exif(&truncated), None);
        assert_eq!(analyze(&truncated, 11, false).source, CaptureSource::Mtime);

        // Cut inside the APP1 payload: same answer, never a panic.
        let full = jpeg_with_tiff(&build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]));
        for cut in [2, 4, 8, 20, 40] {
            let prefix = &full[..cut];
            assert_eq!(find_app1_exif(prefix), None, "cut at {cut}");
        }

        // A 0xFF run with no terminator must end, not loop.
        let mut fill = vec![0xFF, 0xD8];
        fill.extend(std::iter::repeat_n(0xFF, 4_000));
        assert_eq!(find_app1_exif(&fill), None);

        // A length field below 2 would point at itself.
        let mut zero_length = jpeg_with_tiff(&build_tiff(false, vec![], vec![]));
        zero_length[4..6].copy_from_slice(&1u16.to_be_bytes());
        assert_eq!(find_app1_exif(&zero_length), None);
    }

    #[test]
    fn a_jpeg_without_exif_reports_the_file_time() {
        let info = analyze(&base_jpeg(), 1_700_000_000, false);
        assert_eq!(info.source, CaptureSource::Mtime);
        assert_eq!(info.captured_at, 1_700_000_000);
        assert_eq!(info.camera_make, None);
        assert_eq!(info.orientation, 0);
        assert_eq!((info.width, info.height), (40, 10));
    }

    #[test]
    fn a_non_image_is_mtime_with_no_dimensions() {
        let info = analyze(b"not an image at all", 1_700_000_000, true);
        assert_eq!(info.source, CaptureSource::Mtime);
        assert_eq!(info.captured_at, 1_700_000_000);
        assert_eq!((info.width, info.height), (0, 0));
        assert!(info.prefix_truncated);
    }

    #[test]
    fn an_unparseable_exif_date_falls_back_to_the_file_time() {
        // Valid block, useless date: the camera said nothing usable, and the
        // answer says so instead of inventing 1970 or today.
        let tiff = build_tiff(
            false,
            vec![ascii(0x0132, "0000:00:00 00:00:00")],
            vec![ascii(0x9003, "not a date")],
        );
        let info = analyze(&jpeg_with_tiff(&tiff), 1_700_000_000, false);
        assert_eq!(info.source, CaptureSource::Mtime);
        assert_eq!(info.captured_at, 1_700_000_000);

        for bad in [
            "",
            "2024:03:05",
            "2024-03-05 14:30:00",
            "2024:13:05 14:30:00",
            "2024:02:30 14:30:00",
            "2024:03:05 25:30:00",
            "abcd:03:05 14:30:00",
            "2024:03:05 14:30:00 and more",
        ] {
            assert_eq!(parse_exif_datetime(bad), None, "{bad:?}");
        }
        // A leap second is clamped, not dropped.
        assert_eq!(
            parse_exif_datetime("2016:12:31 23:59:60"),
            Some(epoch(2016, 12, 31, 23, 59, 59))
        );
        // A single-digit field and a missing seconds field still parse.
        assert_eq!(
            parse_exif_datetime("2024:3:5 4:05"),
            Some(epoch(2024, 3, 5, 4, 5, 0))
        );
    }

    // ── The source field, through a real file ────────────────────────────

    #[test]
    fn a_jpeg_with_exif_loads_with_source_exif_and_one_without_reports_mtime() {
        let dir = tempfile::tempdir().unwrap();
        let tagged = dir.path().join("tagged.jpg");
        let plain = dir.path().join("plain.jpg");
        std::fs::write(
            &tagged,
            jpeg_with_tiff(&build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)])),
        )
        .unwrap();
        std::fs::write(&plain, base_jpeg()).unwrap();
        // A restored file: today's mtime, a 2024 capture date.
        let restored = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
            - 60;
        let runtime = tokio::runtime::Runtime::new().unwrap();

        let info = runtime
            .block_on(load_info("tank/tagged.jpg".to_string(), &tagged))
            .expect("tagged");
        assert_eq!(info.path, "tank/tagged.jpg");
        assert_eq!(info.source, CaptureSource::Exif);
        assert_eq!(info.captured_at, taken_epoch());
        assert_ne!(info.captured_at, restored, "the mtime must not win");

        let info = runtime
            .block_on(load_info("tank/plain.jpg".to_string(), &plain))
            .expect("plain");
        assert_eq!(info.source, CaptureSource::Mtime);
        assert!(info.captured_at > 0);
        assert_eq!(info.error, None);

        // A directory and a missing file are errors, not empty metadata.
        assert_eq!(
            runtime
                .block_on(load_info("dir".to_string(), dir.path()))
                .unwrap_err(),
            InfoError::NotAFile
        );
        assert_eq!(
            runtime
                .block_on(load_info(
                    "nope".to_string(),
                    &dir.path().join("missing.jpg")
                ))
                .unwrap_err(),
            InfoError::NotFound
        );
    }

    #[test]
    fn a_file_larger_than_the_prefix_is_flagged_rather_than_silently_short() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.jpg");
        let mut bytes = base_jpeg();
        bytes.resize(HEADER_PREFIX_BYTES + 1024, 0);
        std::fs::write(&big, &bytes).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let info = runtime
            .block_on(load_info("big.jpg".to_string(), &big))
            .expect("big");
        assert!(info.prefix_truncated);
        assert_eq!(info.source, CaptureSource::Mtime);
    }

    // ── Batch bound ──────────────────────────────────────────────────────

    #[test]
    fn a_batch_over_the_cap_is_truncated_with_a_clear_count() {
        let at_cap: Vec<String> = (0..MAX_PATHS_PER_CALL)
            .map(|n| format!("a/{n}.jpg"))
            .collect();
        let (kept, dropped) = truncate_paths(&at_cap);
        assert_eq!((kept.len(), dropped), (MAX_PATHS_PER_CALL, 0));

        let over: Vec<String> = (0..MAX_PATHS_PER_CALL + 5)
            .map(|n| format!("a/{n}.jpg"))
            .collect();
        let (kept, dropped) = truncate_paths(&over);
        assert_eq!(kept.len(), MAX_PATHS_PER_CALL);
        assert_eq!(dropped, 5, "the count is reported, never silent");
        assert_eq!(kept[0], "a/0.jpg");
        assert_eq!(
            kept[kept.len() - 1],
            format!("a/{}.jpg", MAX_PATHS_PER_CALL - 1)
        );

        let empty: Vec<String> = Vec::new();
        let (kept, dropped) = truncate_paths(&empty);
        assert!(kept.is_empty());
        assert_eq!(dropped, 0);
    }

    // ── Path scoping ─────────────────────────────────────────────────────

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
    fn the_path_is_scoped_exactly_like_any_other_file_read() {
        // Traversal never resolves into a path: it is refused before the stat.
        assert!(
            scoped_target(
                "../../etc/shadow",
                &request(Role::Admin, None),
                "files.photo_info"
            )
            .is_err()
        );
        assert!(
            scoped_target(
                "@external/../../etc/shadow",
                &request(Role::Admin, None),
                "files.photo_info"
            )
            .is_err()
        );
        // A filesystem-scoped session cannot name a sibling filesystem...
        assert_eq!(
            scoped_target(
                "other/a.jpg",
                &request(Role::Admin, Some("tank")),
                "files.photo_info"
            ),
            Err(StatusCode::FORBIDDEN)
        );
        // ...and an owner-scoped API token is denied direct file access outright.
        let mut owner = request(Role::Admin, None);
        owner.session.owner = Some("carol".to_string());
        assert_eq!(
            scoped_target("tank/a.jpg", &owner, "files.photo_info"),
            Err(StatusCode::FORBIDDEN)
        );
        // An external drive is admin-only and unscoped.
        assert_eq!(
            scoped_target(
                "@external/sdb1/a.jpg",
                &request(Role::Operator, None),
                "files.photo_info"
            ),
            Err(StatusCode::FORBIDDEN)
        );
        // The final containment check is not vacuous: /etc is outside the mount.
        assert_eq!(
            crate::thumbnail::ensure_inside_mount(Path::new("/etc/passwd"))
                .unwrap_err()
                .status(),
            StatusCode::FORBIDDEN
        );
    }

    #[test]
    fn a_refused_batch_entry_is_an_error_entry_not_a_silent_drop() {
        let entry = PhotoInfo::failed(
            "tank/a.jpg".to_string(),
            "Path is outside this session's storage scope",
        );
        assert_eq!(entry.path, "tank/a.jpg");
        assert_eq!(entry.source, CaptureSource::Mtime);
        assert_eq!(entry.captured_at, 0);
        assert_eq!(
            entry.error.as_deref(),
            Some("Path is outside this session's storage scope")
        );
    }

    #[test]
    fn the_json_shape_states_the_source_and_keeps_absent_fields_absent() {
        let info = analyze(&base_jpeg(), 1_700_000_000, false);
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["source"], serde_json::json!("mtime"));
        assert_eq!(json["capturedAt"], serde_json::json!(1_700_000_000i64));
        assert_eq!(json["width"], serde_json::json!(40));
        assert_eq!(json["height"], serde_json::json!(10));
        assert!(json.get("cameraMake").is_none());
        assert!(
            json.get("error").is_none(),
            "a successful lookup must not carry an error field"
        );

        let exif = analyze(
            &jpeg_with_tiff(&build_tiff(
                false,
                vec![ascii(0x010F, "Canon")],
                vec![ascii(0x9003, TAKEN)],
            )),
            0,
            false,
        );
        let json = serde_json::to_value(&exif).unwrap();
        assert_eq!(json["source"], serde_json::json!("exif"));
        assert_eq!(json["cameraMake"], serde_json::json!("Canon"));
    }
}
