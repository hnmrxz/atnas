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
//! | Exif *item* bytes read past the prefix | 128 KiB | [`MAX_EXIF_ITEM_BYTES`] | a HEIC/AVIF `Exif` item lives in `mdat`, past the prefix; one extra bounded read gets it |
//! | paths per batch call | 200 | [`MAX_PATHS_PER_CALL`] | exactly the wall's image budget (`PHOTO_SCAN_BUDGET.maxImages`); more are truncated and counted in `truncated` |
//! | concurrent prefix reads | 8 | [`INFO_CONCURRENCY`] | bounded open file handles and page-cache pressure |
//! | IFD entries walked | 512 | [`MAX_IFD_ENTRIES`] | a corrupt count field cannot spin |
//! | EXIF text kept | 128 bytes | [`MAX_TEXT_BYTES`] | `Make`/`Model` are short; a lying `count` cannot ask for a huge buffer |
//! | JPEG/PNG/WebP blocks scanned | 512 | [`MAX_SEGMENTS`] | the chunk/marker walk always terminates |
//! | ISOBMFF boxes walked | 512 | [`MAX_BOXES`] | the box walk always terminates, at any nesting level it uses |
//! | items/extents kept per container | 256 / 8 | `MAX_ITEMS`, `MAX_EXTENTS` | a lying count cannot ask for a big allocation; a real Exif item has one extent |
//! | cached results | 4096 | `CACHE_ENTRIES` | in-memory, mtime-keyed; cleared wholesale when full |
//!
//! Beyond the 256 KiB prefix, a JPEG/PNG/WebP EXIF block is not seen and the
//! answer is `source: "mtime"` with `prefix_truncated: true`, which says "we ran
//! out of prefix", not "this photo has no EXIF". A HEIF/AVIF `Exif` *item* is
//! the exception: the container names its offset and length, so the one bounded
//! read above fetches it (see [`Analysis::exif_range`]).
//!
//! ## Where EXIF is read from (four containers, one TIFF walk)
//!
//! * **JPEG** — the first APP1 segment whose payload starts `Exif\0\0`
//!   ([`find_app1_exif`]), which is where cameras put it.
//! * **PNG** — the `eXIf` chunk ([`find_png_exif`]); the chunk data *is* the
//!   TIFF block, with no `Exif\0\0` header.
//! * **WebP** — the `EXIF` chunk ([`find_webp_exif`]), in either shape writers
//!   use it: with the `Exif\0\0` APP1 header, or the bare TIFF block.
//! * **HEIC/HEIF and AVIF** — the `Exif` *item* of the ISOBMFF `meta` box
//!   ([`parse_container`]): `iinf` names the item, `iloc` says where its bytes
//!   are, and the item payload starts with a 32-bit offset to the TIFF header.
//!
//! All four then go through the same [`parse_exif`] TIFF walk, so the tag set,
//! the byte-order handling and the "first occurrence wins" rule are one
//! implementation. That matters because PNG and WebP are what a Google Takeout
//! export of a photo library contains, and HEIC is what an iPhone writes: those
//! files are not rare "converted exports", they are the library.
//!
//! ## Known limits (stated, not hidden)
//!
//! No XMP, no IPTC, no GPS: this route answers one question — when was this
//! photograph taken — and says where the answer came from. An `Exif` item split
//! across several `iloc` extents is not stitched together (a real one has a
//! single extent), so such a file reports `source: "mtime"`; a PNG/WebP EXIF
//! block past the 256 KiB prefix is not seeked for (both are written near the
//! start of the file).
//!
//! ## HEIC/AVIF pixels are *not* decoded here
//!
//! The container gives the stored pixel size (`ispe`) and the capture date, and
//! that is all this module claims. No pixel is decoded: `image` cannot decode
//! AVIF without libdav1d (its `avif` feature is encode-only) and there is no
//! HEIC decoder in this build at all, which is why `thumbnail.rs` refuses both
//! formats by name. The wall gets its month grouping and its dimensions without
//! a decoder, and `source` still says exactly where the date came from.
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
/// JPEG/PNG/WebP blocks scanned while looking for an EXIF block.
const MAX_SEGMENTS: usize = 512;
/// APP1 payload prefix that identifies an Exif segment.
const EXIF_HEADER: &[u8] = b"Exif\0\0";
/// ISOBMFF boxes walked per container parse (the walk always terminates).
const MAX_BOXES: usize = 512;
/// Items or properties kept from one container box; a lying count is truncated.
const MAX_ITEMS: usize = 256;
/// Extents accepted for one ISOBMFF item (a real `Exif` item has exactly one).
const MAX_EXTENTS: usize = 8;
/// Largest `Exif` item fetched from past the header prefix. Cameras write a few
/// KiB; 128 KiB is above any real block and bounds the one extra read.
pub(crate) const MAX_EXIF_ITEM_BYTES: usize = 128 * 1024;
/// The ISOBMFF item type that carries a TIFF Exif block.
const EXIF_ITEM_TYPE: &[u8; 4] = b"Exif";

// ── The wire shape ─────────────────────────────────────────────────────────

/// Where [`PhotoInfo::captured_at`] came from. Serialised as `"exif"`/`"mtime"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CaptureSource {
    /// `DateTimeOriginal`, else `DateTime`, from the file's own EXIF block: a
    /// JPEG APP1 segment, a PNG `eXIf` chunk, a WebP `EXIF` chunk, or a
    /// HEIF/AVIF `Exif` item.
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
    /// The file is larger than [`HEADER_PREFIX_BYTES`]. For JPEG/PNG/WebP an
    /// EXIF block past the prefix is reported as "no EXIF"; a HEIF/AVIF `Exif`
    /// item is *not* affected, because the container names its offset and it is
    /// read separately (see [`Analysis::exif_range`]).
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

// ── PNG `eXIf` and WebP `EXIF` chunk lookup ────────────────────────────────

/// PNG's mandatory eight-byte signature.
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
/// The two halves of a WebP RIFF header.
const RIFF_MAGIC: &[u8] = b"RIFF";
const WEBP_MAGIC: &[u8] = b"WEBP";

/// The TIFF block inside a PNG `eXIf` chunk, or `None`.
///
/// PNG is a list of length-prefixed chunks (`length`, four-character type, data,
/// CRC), so finding `eXIf` is a walk with every offset checked and a hard chunk
/// cap: a truncated file or a lying length ends in `None`, never a panic. The
/// chunk data is the TIFF block itself — unlike a JPEG APP1 segment there is no
/// `Exif\0\0` header to strip.
pub(crate) fn find_png_exif(prefix: &[u8]) -> Option<&[u8]> {
    if prefix.get(0..8) != Some(&PNG_SIGNATURE) {
        return None;
    }
    let mut at = 8usize;
    for _ in 0..MAX_SEGMENTS {
        let length = read_u32(prefix, at, true)? as usize;
        let kind = prefix.get(at.checked_add(4)?..at.checked_add(8)?)?;
        let start = at.checked_add(8)?;
        let end = start.checked_add(length)?;
        if kind == b"eXIf" {
            return prefix.get(start..end);
        }
        // IEND ends the file. Every other chunk — IDAT included — is skipped by
        // its declared length, so walking past pixel data costs no decompression.
        if kind == b"IEND" {
            return None;
        }
        at = end.checked_add(4)?; // + CRC
    }
    None
}

/// The TIFF block inside a WebP `EXIF` chunk, or `None`.
///
/// WebP is a RIFF file: `RIFF`, a little-endian size, `WEBP`, then chunks of
/// fourcc + little-endian length, each padded to an even length. Writers disagree
/// about whether the `EXIF` payload keeps the APP1 `Exif\0\0` header, so both
/// shapes are accepted and anything else is `None`.
pub(crate) fn find_webp_exif(prefix: &[u8]) -> Option<&[u8]> {
    if prefix.get(0..4) != Some(RIFF_MAGIC) || prefix.get(8..12) != Some(WEBP_MAGIC) {
        return None;
    }
    let riff_len = read_u32(prefix, 4, false)? as usize;
    let riff_end = 8usize.checked_add(riff_len)?.min(prefix.len());
    let mut at = 12usize;
    for _ in 0..MAX_SEGMENTS {
        if at.checked_add(8)? > riff_end {
            return None;
        }
        let kind = prefix.get(at..at.checked_add(4)?)?;
        let length = read_u32(prefix, at.checked_add(4)?, false)? as usize;
        let start = at.checked_add(8)?;
        if kind == b"EXIF" {
            return strip_app1_header(prefix.get(start..start.checked_add(length)?)?);
        }
        // The pad byte after an odd-length chunk is not counted in its length.
        at = start.checked_add(length)?.checked_add(length & 1)?;
    }
    None
}

/// Accept both shapes a WebP `EXIF` chunk is written in: the APP1 payload with
/// its `Exif\0\0` header, and the bare TIFF block.
fn strip_app1_header(payload: &[u8]) -> Option<&[u8]> {
    if payload.starts_with(EXIF_HEADER) {
        return payload.get(EXIF_HEADER.len()..);
    }
    is_tiff_header(payload).then_some(payload)
}

/// Does this look like a TIFF header — `II*\0` (Intel) or `MM\0*` (Motorola)?
pub(crate) fn is_tiff_header(bytes: &[u8]) -> bool {
    matches!(
        bytes.get(0..4),
        Some([0x49, 0x49, 0x2A, 0x00]) | Some([0x4D, 0x4D, 0x00, 0x2A])
    )
}

/// The TIFF block of the first EXIF block stored in a JPEG, PNG or WebP header,
/// or `None`.
///
/// HEIF/AVIF are not here on purpose: their `Exif` item is not a chunk in the
/// stream but an item the container's `meta` box points at, and it usually lives
/// past the header prefix — [`parse_container`] locates it instead.
pub(crate) fn find_tiff(prefix: &[u8]) -> Option<&[u8]> {
    find_app1_exif(prefix)
        .or_else(|| find_png_exif(prefix))
        .or_else(|| find_webp_exif(prefix))
}

// ── ISOBMFF (HEIC/HEIF/AVIF) ───────────────────────────────────────────────
//
// HEIC, HEIF and AVIF are all ISO Base Media File Format: a tree of
// length-prefixed boxes. HEIC and AVIF share the structure, so one walker reads
// both. There is no HEIC decoder in this build, and `image` cannot decode AVIF
// either (its `avif` feature is encode-only; decoding needs libdav1d), yet the
// two facts the Photos wall needs — the stored pixel size and the capture date —
// live in the container *metadata*, not in the coded picture:
//
//   meta
//     pitm            the primary item's id
//     iinf/infe       item id -> item type ("Exif" is the one that matters)
//     iloc            item id -> where its bytes are (usually in `mdat`)
//     iprp/ipco/ispe  the property list; one property is the display size
//     iprp/ipma       which properties are associated with which item
//
// So a photo library of `.heic` files gets real dimensions and real capture
// dates without a single pixel being decoded.

/// Brands that mark an HEVC-coded HEIF still image — an iPhone's `.heic`.
const HEIC_BRANDS: [&[u8; 4]; 8] = [
    b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs",
];
/// Generic HEIF brands: the file is HEIF, the codec may be HEVC *or* AV1.
const HEIF_BRANDS: [&[u8; 4]; 2] = [b"mif1", b"msf1"];
/// AVIF brands (AV1-coded still images).
const AVIF_BRANDS: [&[u8; 4]; 2] = [b"avif", b"avis"];

/// Name the ISOBMFF format a byte string claims to be, if it claims one.
///
/// A *content* check (the `ftyp` box), not an extension check, and deliberately
/// separate from "can this build decode it": the thumbnail route uses it to name
/// HEIC/AVIF in a refusal rather than calling a whole format "unsupported". The
/// major brand wins over the compatible-brand list, because an AVIF file usually
/// lists `mif1` among its compatible brands too.
pub(crate) fn container_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.get(4..8) != Some(b"ftyp") {
        return None;
    }
    // A box smaller than its own header, or a declared size past the buffer, is
    // not trusted; the brand list is clamped to what is really there.
    let declared = read_u32(bytes, 0, true)? as usize;
    let end = declared.min(bytes.len());
    if end < 12 {
        return None;
    }
    let brands = bytes.get(8..end)?;
    // `major_brand` then `minor_version` (not a brand) then the compatible
    // brands. A box truncated after the major brand is still worth naming, so
    // the minor-version field is only skipped when it is really there.
    let major = brands.get(0..4)?;
    if let Some(kind) = classify_brand(major) {
        return Some(kind);
    }
    brands
        .get(8..)
        .unwrap_or(&[])
        .as_chunks::<4>()
        .0
        .iter()
        .find_map(|brand| classify_brand(brand))
}

fn classify_brand(brand: &[u8]) -> Option<&'static str> {
    let brand: &[u8; 4] = brand.try_into().ok()?;
    if AVIF_BRANDS.contains(&brand) {
        Some("AVIF")
    } else if HEIC_BRANDS.contains(&brand) {
        Some("HEIC")
    } else if HEIF_BRANDS.contains(&brand) {
        Some("HEIF")
    } else {
        None
    }
}

/// Where an ISOBMFF item's bytes are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExifItem {
    /// The item's bytes are in the prefix, at this range.
    Inline(usize, usize),
    /// The item's bytes start at this absolute file offset and are this long.
    File { offset: u64, len: u64 },
}

/// One `ipco` property: its four-character type and where its payload starts.
type Properties = Vec<([u8; 4], usize)>;
/// One `ipma` entry: the item id and the 1-based `ipco` indices it associates.
type Associations = Vec<(u32, Vec<u16>)>;

/// What a container's `meta` box says about the primary image.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ContainerMeta {
    /// The stored display size (`ispe`) associated with the primary item.
    pub dimensions: Option<(u32, u32)>,
    /// Location of the `Exif` item, when the container has one.
    pub exif: Option<ExifItem>,
}

/// Parse the `meta` box of a HEIF/AVIF file: the display size and the `Exif`
/// item's location. `None` for anything that is not an ISOBMFF file with a
/// `meta` box (a plain MP4, a JPEG, garbage).
///
/// Every offset goes through `slice::get`, every box walk is capped at
/// [`MAX_BOXES`], and every count read from the file is truncated to
/// [`MAX_ITEMS`], so no field can ask for an allocation or a loop of its own
/// choosing.
pub(crate) fn parse_container(prefix: &[u8]) -> Option<ContainerMeta> {
    // Only files whose first box is `ftyp` are worth walking; this keeps the
    // JPEG/PNG/WebP path (the common case) from paying for a walk that cannot
    // match.
    if prefix.get(4..8) != Some(b"ftyp") {
        return None;
    }
    let meta = find_top_level_box(prefix, b"meta")?;
    // `meta` is a FullBox: four bytes of version/flags before its children.
    let payload_start = meta.0.checked_add(4)?;
    if payload_start > meta.1 {
        return None;
    }
    let meta_payload = prefix.get(payload_start..meta.1)?;

    let mut primary: Option<u32> = None;
    let mut item_types: Vec<(u32, [u8; 4])> = Vec::new();
    let mut locations: Vec<(u32, ItemLocation)> = Vec::new();
    let mut properties: Properties = Vec::new();
    let mut associations: Associations = Vec::new();
    let mut idat: Option<(usize, usize)> = None;

    let mut at = 0usize;
    for _ in 0..MAX_BOXES {
        if at.checked_add(8)? > meta_payload.len() {
            break;
        }
        // A child box the walk cannot make sense of ends the walk; it must not
        // discard what the earlier children already proved.
        let Some((kind, start, end)) = read_box(prefix, payload_start.checked_add(at)?) else {
            break;
        };
        if end > meta.1 {
            break;
        }
        match &kind {
            b"pitm" => primary = read_primary_id(prefix, start),
            // A box this module cannot read loses its *own* information, not the
            // rest of the container: an unreadable `iinf` still leaves `ispe`
            // dimensions, an unreadable `iloc` still leaves the date when the
            // item happens to be in the prefix.
            b"iinf" => item_types = read_infe(prefix, start).unwrap_or_default(),
            b"iloc" => locations = read_iloc(prefix, start).unwrap_or_default(),
            b"iprp" => {
                let parsed = read_iprp(prefix, start, end).unwrap_or_default();
                properties = parsed.0;
                associations = parsed.1;
            }
            b"idat" => idat = Some((start, end)),
            _ => {}
        }
        if end <= at.checked_add(payload_start)? {
            break;
        }
        at = end.checked_sub(payload_start)?;
    }

    let dimensions = associated_dimensions(prefix, &properties, &associations, primary);
    let exif = item_types
        .iter()
        .find(|(_, kind)| kind == EXIF_ITEM_TYPE)
        .and_then(|(id, _)| {
            locations
                .iter()
                .find(|(item, _)| item == id)
                .and_then(|(_, location)| location.resolve(prefix, idat))
        });
    Some(ContainerMeta { dimensions, exif })
}

/// Find a top-level box by type: `(payload_start, box_end)`, absolute.
fn find_top_level_box(prefix: &[u8], wanted: &[u8; 4]) -> Option<(usize, usize)> {
    let mut at = 0usize;
    for _ in 0..MAX_BOXES {
        let (kind, start, end) = read_box(prefix, at)?;
        if &kind == wanted {
            return Some((start, end));
        }
        // No progress means a malformed size: stop rather than spin.
        if end <= at {
            return None;
        }
        at = end;
        if at >= prefix.len() {
            return None;
        }
    }
    None
}

/// One box header at `at`: `(type, payload_start, box_end)`, clamped to `data`.
///
/// Sizes 0 (extends to the end of the file) and 1 (a 64-bit `largesize`) are
/// part of ISO/IEC 14496-12 and do occur in real files; a declared size below 8
/// cannot even cover the header and is refused.
fn read_box(data: &[u8], at: usize) -> Option<([u8; 4], usize, usize)> {
    let declared = u64::from(read_u32(data, at, true)?);
    let kind: [u8; 4] = data
        .get(at.checked_add(4)?..at.checked_add(8)?)?
        .try_into()
        .ok()?;
    let (header, size) = match declared {
        0 => (
            8u64,
            (data.len() as u64).checked_sub(u64::try_from(at).ok()?)?,
        ),
        1 => (16u64, read_u64(data, at.checked_add(8)?, true)?),
        size if size >= 8 => (8u64, size),
        _ => return None,
    };
    let end = usize::try_from((at as u64).checked_add(size)?)
        .ok()?
        .min(data.len());
    let start = usize::try_from((at as u64).checked_add(header)?)
        .ok()?
        .min(end);
    Some((kind, start, end))
}

/// `pitm`: the primary item id. Version 0 uses a 16-bit id, version 1 a 32-bit.
fn read_primary_id(data: &[u8], start: usize) -> Option<u32> {
    let version = *data.get(start)?;
    let at = start.checked_add(4)?;
    if version == 0 {
        read_u16(data, at, true).map(u32::from)
    } else {
        read_u32(data, at, true)
    }
}

/// `infe` boxes inside `iinf`: `(item_id, item_type)`.
///
/// Only `infe` version 2 and 3 carry an `item_type`; versions 0 and 1 have a
/// name and content type instead, so an item declared that way cannot be
/// identified as Exif and is skipped rather than guessed.
fn read_infe(data: &[u8], start: usize) -> Option<Vec<(u32, [u8; 4])>> {
    let version = *data.get(start)?;
    let mut at = start.checked_add(4)?;
    let declared = if version == 0 {
        u32::from(read_u16(data, at, true)?)
    } else {
        read_u32(data, at, true)?
    };
    at = at.checked_add(if version == 0 { 2 } else { 4 })?;
    let count = usize::try_from(declared.min(MAX_ITEMS as u32)).unwrap_or(0);
    let mut out = Vec::new();
    for _ in 0..count {
        let (kind, payload, end) = read_box(data, at)?;
        if &kind == b"infe" {
            let item_version = *data.get(payload)?;
            let (id, type_at) = match item_version {
                0 | 1 => (0u32, None),
                2 => (
                    u32::from(read_u16(data, payload.checked_add(4)?, true)?),
                    Some(payload.checked_add(8)?),
                ),
                _ => (
                    read_u32(data, payload.checked_add(4)?, true)?,
                    Some(payload.checked_add(8)?),
                ),
            };
            if let Some(type_at) = type_at
                && let Some(item_type) = data.get(type_at..type_at.checked_add(4)?)
            {
                out.push((id, item_type.try_into().ok()?));
            }
        }
        if end <= at {
            break;
        }
        at = end;
    }
    Some(out)
}

/// One item's `iloc` entry: how to reach its bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
struct ItemLocation {
    /// `construction_method`: 0 = file offset, 1 = offset into this `meta`
    /// box's `idat`, 2+ = another file (never read from here).
    method: u16,
    base_offset: u64,
    /// `(extent_offset, extent_length)`; a real `Exif` item has exactly one.
    extents: Vec<(u64, u64)>,
}

impl ItemLocation {
    /// The single extent this module is willing to read.
    fn single_extent(&self) -> Option<(u64, u64)> {
        match self.extents.as_slice() {
            [(offset, len)] => Some((*offset, *len)),
            _ => None,
        }
    }

    /// Turn this location into something readable from `prefix`, or from the
    /// file by offset. `idat` is the absolute range of the `meta` box's `idat`
    /// payload, when the box has one.
    fn resolve(&self, prefix: &[u8], idat: Option<(usize, usize)>) -> Option<ExifItem> {
        let (extent_offset, extent_len) = self.single_extent()?;
        if extent_len == 0 {
            return None;
        }
        let len = extent_len.min(MAX_EXIF_ITEM_BYTES as u64);
        let offset = match self.method {
            // The bytes live in the `meta` box's own `idat`, which is in the
            // prefix whenever `idat` itself was readable.
            1 => {
                let (start, end) = idat?;
                let from = start.checked_add(usize::try_from(extent_offset).ok()?)?;
                let to = from.checked_add(usize::try_from(len).ok()?)?.min(end);
                return prefix.get(from..to).map(|_| ExifItem::Inline(from, to));
            }
            // A per-item base plus a per-extent offset, both in the file.
            0 => self.base_offset.checked_add(extent_offset)?,
            _ => return None,
        };
        // Inside the prefix: hand back a slice range. Otherwise the caller reads
        // exactly `len` bytes at `offset` — that is the one extra read.
        if let Ok(from) = usize::try_from(offset)
            && let Some(to) = from.checked_add(usize::try_from(len).ok()?)
            && to <= prefix.len()
        {
            return Some(ExifItem::Inline(from, to));
        }
        Some(ExifItem::File { offset, len })
    }
}

/// `iloc`: item id -> location. Versions 0, 1 and 2 differ in the width of the
/// item id (16 vs 32 bit) and whether a construction method and extent index
/// exist at all; the offset/length/base field widths are declared in the box.
fn read_iloc(data: &[u8], start: usize) -> Option<Vec<(u32, ItemLocation)>> {
    let version = *data.get(start)?;
    let sizes_at = start.checked_add(4)?;
    let sizes = *data.get(sizes_at)?;
    let offset_size = usize::from(sizes >> 4);
    let length_size = usize::from(sizes & 0x0F);
    let sizes2 = *data.get(sizes_at.checked_add(1)?)?;
    let base_size = usize::from(sizes2 >> 4);
    // The low nibble is the extent-index width from version 1 on; before that it
    // is reserved and must be ignored.
    let index_size = if version >= 1 {
        usize::from(sizes2 & 0x0F)
    } else {
        0
    };
    if [offset_size, length_size, base_size, index_size]
        .iter()
        .any(|size| *size != 0 && *size != 1 && *size != 2 && *size != 4 && *size != 8)
    {
        return None;
    }
    let mut at = sizes_at.checked_add(2)?;
    let declared = if version >= 2 {
        let value = read_u32(data, at, true)?;
        at = at.checked_add(4)?;
        value
    } else {
        let value = u32::from(read_u16(data, at, true)?);
        at = at.checked_add(2)?;
        value
    };
    let count = usize::try_from(declared.min(MAX_ITEMS as u32)).unwrap_or(0);
    let mut out = Vec::new();
    for _ in 0..count {
        let item_id = if version >= 2 {
            let value = read_u32(data, at, true)?;
            at = at.checked_add(4)?;
            value
        } else {
            let value = u32::from(read_u16(data, at, true)?);
            at = at.checked_add(2)?;
            value
        };
        let method = if version >= 1 {
            let value = read_u16(data, at, true)?;
            at = at.checked_add(2)?;
            // Only the low four bits are the construction method in practice;
            // the high bits are reserved.
            value & 0x0F
        } else {
            0
        };
        // data_reference_index: which external file the offsets are relative to.
        at = at.checked_add(2)?;
        let base_offset = read_sized(data, at, base_size)?;
        at = at.checked_add(base_size)?;
        let extent_count = usize::from(read_u16(data, at, true)?);
        at = at.checked_add(2)?;
        let mut extents = Vec::new();
        for _ in 0..extent_count.min(MAX_EXTENTS) {
            if index_size > 0 {
                at = at.checked_add(index_size)?;
            }
            let extent_offset = read_sized(data, at, offset_size)?;
            at = at.checked_add(offset_size)?;
            let extent_length = read_sized(data, at, length_size)?;
            at = at.checked_add(length_size)?;
            extents.push((extent_offset, extent_length));
        }
        // Extents beyond the cap are dropped, not guessed at: a location whose
        // extra extents were skipped would describe bytes that are not there.
        if extent_count > MAX_EXTENTS {
            continue;
        }
        out.push((
            item_id,
            ItemLocation {
                method,
                base_offset,
                extents,
            },
        ));
    }
    Some(out)
}

/// `iprp`: the property list (`ipco`, in index order) and the item/property
/// associations (`ipma`).
fn read_iprp(data: &[u8], start: usize, end: usize) -> Option<(Properties, Associations)> {
    let mut at = start;
    let mut properties = Vec::new();
    let mut associations = Vec::new();
    for _ in 0..MAX_BOXES {
        // Stay inside `iprp`: past it the next box belongs to `meta`, and
        // walking into a neighbour would replace this box's findings with it.
        if at.checked_add(8)? > end {
            break;
        }
        let (kind, payload, box_end) = read_box(data, at)?;
        if box_end > end {
            break;
        }
        match &kind {
            b"ipco" => {
                let mut child = payload;
                for _ in 0..MAX_BOXES {
                    if child.checked_add(8)? > box_end {
                        break;
                    }
                    let (property_kind, property_start, property_end) = read_box(data, child)?;
                    if property_end > box_end {
                        break;
                    }
                    properties.push((property_kind, property_start));
                    if property_end <= child {
                        break;
                    }
                    child = property_end;
                }
            }
            b"ipma" => associations = read_ipma(data, payload, box_end).unwrap_or_default(),
            _ => {}
        }
        if box_end <= at {
            break;
        }
        at = box_end;
    }
    Some((properties, associations))
}

/// `ipma`: which property indices belong to which item.
fn read_ipma(data: &[u8], start: usize, end: usize) -> Option<Vec<(u32, Vec<u16>)>> {
    let version = *data.get(start)?;
    let flags = u32::from_be_bytes([
        0,
        *data.get(start.checked_add(1)?)?,
        *data.get(start.checked_add(2)?)?,
        *data.get(start.checked_add(3)?)?,
    ]);
    // Bit 0 of the flags selects 16-bit association indices (bit 15 = essential
    // there, bit 7 = essential for the 8-bit form). The essential bit is not
    // needed: an ispe is read whether or not the writer marked it essential.
    let wide = flags & 1 != 0;
    let mut at = start.checked_add(4)?;
    let declared = read_u32(data, at, true)?;
    at = at.checked_add(4)?;
    let count = usize::try_from(declared.min(MAX_ITEMS as u32)).unwrap_or(0);
    let mut out = Vec::new();
    for _ in 0..count {
        let item = if version == 0 {
            let value = u32::from(read_u16(data, at, true)?);
            at = at.checked_add(2)?;
            value
        } else {
            let value = read_u32(data, at, true)?;
            at = at.checked_add(4)?;
            value
        };
        let association_count = usize::from(*data.get(at)?);
        at = at.checked_add(1)?;
        let mut indices = Vec::new();
        for _ in 0..association_count.min(MAX_ITEMS) {
            let index = if wide {
                let value = read_u16(data, at, true)?;
                at = at.checked_add(2)?;
                value & 0x7FFF
            } else {
                let value = u16::from(*data.get(at)?);
                at = at.checked_add(1)?;
                value & 0x007F
            };
            indices.push(index);
        }
        out.push((item, indices));
        if at > end {
            break;
        }
    }
    Some(out)
}

/// `ispe`: the stored display size, after the FullBox version/flags.
fn read_ispe(data: &[u8], start: usize) -> Option<(u32, u32)> {
    let width = read_u32(data, start.checked_add(4)?, true)?;
    let height = read_u32(data, start.checked_add(8)?, true)?;
    if width == 0 || height == 0 {
        None
    } else {
        Some((width, height))
    }
}

/// The `ispe` associated with the primary item, falling back to the first
/// `ispe` in the property list (a file whose `ipma` is missing or unreadable
/// still has a real size).
fn associated_dimensions(
    data: &[u8],
    properties: &[([u8; 4], usize)],
    associations: &[(u32, Vec<u16>)],
    primary: Option<u32>,
) -> Option<(u32, u32)> {
    let for_item = |item: u32| -> Option<(u32, u32)> {
        let (_, indices) = associations.iter().find(|(id, _)| *id == item)?;
        for index in indices {
            // `ipma` property indices are 1-based into `ipco`; an index that is
            // zero or past the list is skipped, not fatal to the rest.
            let Some(slot) = usize::from(*index).checked_sub(1) else {
                continue;
            };
            let Some((kind, start)) = properties.get(slot) else {
                continue;
            };
            if kind == b"ispe"
                && let Some(dimensions) = read_ispe(data, *start)
            {
                return Some(dimensions);
            }
        }
        None
    };
    primary
        .and_then(for_item)
        .or_else(|| associations.first().and_then(|(id, _)| for_item(*id)))
        .or_else(|| {
            properties
                .iter()
                .find(|(kind, _)| kind == b"ispe")
                .and_then(|(_, start)| read_ispe(data, *start))
        })
}

/// The TIFF block inside a HEIF/AVIF `Exif` item.
///
/// The item payload begins with a 32-bit offset to the TIFF header (ISO/IEC
/// 23008-12). Writers disagree about what that offset is relative to — the
/// item's own start, or the four-byte field — and a few store the TIFF block at
/// byte 0 or keep a whole APP1 payload, so every candidate is tried and only one
/// that lands on a real TIFF header is accepted. No candidate is ever followed
/// without that check.
pub(crate) fn exif_tiff_from_item(payload: &[u8]) -> Option<&[u8]> {
    let declared = read_u32(payload, 0, true).map_or(0, |offset| offset as usize);
    for candidate in [4usize, declared, 0] {
        if let Some(tiff) = payload.get(candidate..)
            && is_tiff_header(tiff)
        {
            return Some(tiff);
        }
    }
    payload
        .strip_prefix(EXIF_HEADER)
        .filter(|tiff| is_tiff_header(tiff))
}

/// Read a big-endian unsigned field of `size` bytes — the widths `iloc`
/// declares. Any other width is refused rather than guessed.
fn read_sized(buf: &[u8], at: usize, size: usize) -> Option<u64> {
    match size {
        0 => Some(0),
        1 => buf.get(at).map(|byte| u64::from(*byte)),
        2 => read_u16(buf, at, true).map(u64::from),
        4 => read_u32(buf, at, true).map(u64::from),
        8 => read_u64(buf, at, true),
        _ => None,
    }
}

fn read_u64(buf: &[u8], at: usize, big: bool) -> Option<u64> {
    let end = at.checked_add(8)?;
    let bytes: [u8; 8] = buf.get(at..end)?.try_into().ok()?;
    Some(if big {
        u64::from_be_bytes(bytes)
    } else {
        u64::from_le_bytes(bytes)
    })
}

/// Pixel dimensions from the container header, without decoding any pixels.
///
/// Uses the `image` crate's header-only entry point for exactly the formats the
/// thumbnail route decodes, so a JPEG's SOFn / PNG's IHDR / GIF's and WebP's
/// frame header are read and nothing is allocated for image data. HEIF/AVIF are
/// not here: `image` has no decoder for either in this build, and
/// [`parse_container`] reads their `ispe` instead. `None` falls back to the EXIF
/// pixel tags, then to 0 — never to a guess.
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

/// Everything decidable from a file's header prefix plus its mtime — and, when
/// the metadata is stored past that prefix, what still has to be read.
#[derive(Debug)]
pub(crate) struct Analysis {
    pub info: PhotoInfo,
    /// A HEIF/AVIF `Exif` item lives past the prefix: read this many bytes at
    /// this absolute file offset and hand them to [`apply_exif_item`]. Nothing
    /// else in this module reads past [`HEADER_PREFIX_BYTES`].
    pub exif_range: Option<(u64, usize)>,
}

/// The tags that decide the capture time, shared by both entries so the
/// `DateTimeOriginal`-beats-`DateTime` rule is written once.
fn capture_time(tags: &ExifTags) -> Option<i64> {
    tags.datetime_original
        .as_deref()
        .and_then(parse_exif_datetime)
        .or_else(|| tags.datetime.as_deref().and_then(parse_exif_datetime))
}

/// Everything decidable from a file's header prefix plus its mtime.
///
/// Pure: no I/O, no panic. `mtime` is the fallback capture time and
/// `prefix_truncated` says whether the prefix is the whole file. Test-facing
/// shorthand for [`analyze_detailed`]: the engine's read path needs the extra
/// range, the unit tests mostly do not.
#[cfg(test)]
pub(crate) fn analyze(prefix: &[u8], mtime: i64, prefix_truncated: bool) -> PhotoInfo {
    analyze_detailed(prefix, mtime, prefix_truncated).info
}

/// The full analysis: everything [`analyze`] decides, plus the `Exif` item that
/// is past the prefix and still has to be read.
pub(crate) fn analyze_detailed(prefix: &[u8], mtime: i64, prefix_truncated: bool) -> Analysis {
    // A HEIF/AVIF file keeps its Exif in an item the `meta` box points at; that
    // usually lives in `mdat`, past the prefix. When it does, the container
    // still answers the size question here and the caller fetches just the item.
    let container = parse_container(prefix);
    let mut exif_range = None;
    let tags = match container.and_then(|meta| meta.exif) {
        Some(ExifItem::Inline(start, end)) => prefix
            .get(start..end)
            .and_then(exif_tiff_from_item)
            .map(parse_exif)
            .unwrap_or_default(),
        Some(ExifItem::File { offset, len }) => {
            let len = usize::try_from(len).unwrap_or(MAX_EXIF_ITEM_BYTES);
            exif_range = Some((offset, len.min(MAX_EXIF_ITEM_BYTES)));
            ExifTags::default()
        }
        None => find_tiff(prefix).map(parse_exif).unwrap_or_default(),
    };
    let (source, captured_at) = match capture_time(&tags) {
        Some(seconds) => (CaptureSource::Exif, seconds),
        None => (CaptureSource::Mtime, mtime),
    };
    // The container header is the pixels actually stored; the EXIF pixel tags
    // are the fallback when the header is not one this engine understands.
    let exif_dimensions = match (tags.pixel_width, tags.pixel_height) {
        (Some(width), Some(height)) if width > 0 && height > 0 => Some((width, height)),
        _ => None,
    };
    let (width, height) = container
        .and_then(|meta| meta.dimensions)
        .or_else(|| header_dimensions(prefix))
        .or(exif_dimensions)
        .unwrap_or((0, 0));
    Analysis {
        info: PhotoInfo {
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
        },
        exif_range,
    }
}

/// Fill in what a HEIF/AVIF `Exif` item read after the prefix proves, leaving
/// everything it does not prove exactly as it was.
///
/// An item whose TIFF header is unreadable changes nothing: the answer stays
/// `source: "mtime"` rather than becoming a guess.
pub(crate) fn apply_exif_item(info: &mut PhotoInfo, item: &[u8]) {
    let Some(tiff) = exif_tiff_from_item(item) else {
        return;
    };
    let tags = parse_exif(tiff);
    if let Some(seconds) = capture_time(&tags) {
        info.source = CaptureSource::Exif;
        info.captured_at = seconds;
    }
    if info.camera_make.is_none() {
        info.camera_make = tags.make;
    }
    if info.camera_model.is_none() {
        info.camera_model = tags.model;
    }
    if info.orientation == 0 {
        info.orientation = tags.orientation.unwrap_or(0);
    }
    if (info.width == 0 || info.height == 0)
        && let (Some(width), Some(height)) = (tags.pixel_width, tags.pixel_height)
        && width > 0
        && height > 0
    {
        info.width = width;
        info.height = height;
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

/// Read at most `count` bytes at `offset` — the `Exif` item of a HEIF/AVIF file,
/// whose location the container's `iloc` box declared.
async fn read_range(target: &Path, offset: u64, count: usize) -> std::io::Result<Vec<u8>> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut file = tokio::fs::File::open(target).await?;
    file.seek(std::io::SeekFrom::Start(offset)).await?;
    let mut bytes = Vec::with_capacity(count.min(64 * 1024));
    file.take(count as u64).read_to_end(&mut bytes).await?;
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
    let Analysis {
        mut info,
        exif_range,
    } = analyze_detailed(&prefix, mtime, len > HEADER_PREFIX_BYTES as u64);
    // The one read that goes past the prefix: a HEIF/AVIF `Exif` item, at the
    // offset and length the container itself declared. A failure here leaves
    // `source: "mtime"` — the honest answer for metadata that cannot be read.
    if let Some((offset, count)) = exif_range
        && offset < len
        && let Ok(item) = read_range(target, offset, count).await
    {
        apply_exif_item(&mut info, &item);
    }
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

    // ── PNG `eXIf` and WebP `EXIF` chunks (converted exports) ────────────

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

    fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let mut crc_input = kind.to_vec();
        crc_input.extend_from_slice(data);
        out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
        out
    }

    /// A real 40×10 PNG (the `image` crate's own encoder) with an `eXIf` chunk
    /// spliced in right after IHDR — the shape a converted export has.
    fn png_with_exif(tiff: Option<&[u8]>) -> Vec<u8> {
        let image = image::RgbaImage::from_pixel(40, 10, image::Rgba([10, 20, 30, 255]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("PNG encode");
        let Some(tiff) = tiff else {
            return png;
        };
        // IHDR is a 25-byte chunk (length + type + 13 data bytes + CRC) after
        // the 8-byte signature, and `eXIf` must precede IDAT.
        let ihdr_end = 8 + 25;
        let mut out = png[..ihdr_end].to_vec();
        out.extend_from_slice(&png_chunk(b"eXIf", tiff));
        out.extend_from_slice(&png[ihdr_end..]);
        out
    }

    /// A real 40×10 lossless WebP with an `EXIF` chunk appended, optionally in
    /// the shape that still carries the APP1 `Exif\0\0` header.
    fn webp_with_exif(tiff: Option<&[u8]>, keep_app1_header: bool) -> Vec<u8> {
        let image = image::RgbaImage::from_pixel(40, 10, image::Rgba([10, 20, 30, 255]));
        let mut webp = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut webp), image::ImageFormat::WebP)
            .expect("WebP encode");
        let Some(tiff) = tiff else {
            return webp;
        };
        let mut payload = if keep_app1_header {
            EXIF_HEADER.to_vec()
        } else {
            Vec::new()
        };
        payload.extend_from_slice(tiff);
        let mut chunk = Vec::new();
        chunk.extend_from_slice(b"EXIF");
        chunk.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        chunk.extend_from_slice(&payload);
        if payload.len() % 2 == 1 {
            chunk.push(0); // RIFF chunks are padded to an even length
        }
        webp.extend_from_slice(&chunk);
        let riff_size = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&riff_size.to_le_bytes());
        webp
    }

    #[test]
    fn a_png_exif_chunk_supplies_the_capture_date() {
        let tiff = build_tiff(
            false,
            vec![],
            vec![ascii(0x9003, TAKEN), ascii(0x010F, "Google")],
        );
        let png = png_with_exif(Some(&tiff));
        // The chunk data is the TIFF block itself: no `Exif\0\0` to strip.
        assert_eq!(find_png_exif(&png), Some(tiff.as_slice()));

        let info = analyze(&png, 1_700_000_000, false);
        assert_eq!(
            info.source,
            CaptureSource::Exif,
            "a PNG eXIf chunk is EXIF, not mtime"
        );
        assert_eq!(info.captured_at, taken_epoch());
        assert_eq!(info.camera_make.as_deref(), Some("Google"));
        // Dimensions still come from IHDR, not from the EXIF tags.
        assert_eq!((info.width, info.height), (40, 10));

        // A PNG without the chunk keeps the file time.
        let plain = png_with_exif(None);
        assert_eq!(find_png_exif(&plain), None);
        assert_eq!(
            analyze(&plain, 1_700_000_000, false).source,
            CaptureSource::Mtime
        );
    }

    #[test]
    fn a_webp_exif_chunk_supplies_the_capture_date_in_both_writer_shapes() {
        let tiff = build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]);
        // Google's own exports keep the APP1 header; other writers store the
        // bare TIFF block. Both have to read the same date.
        for keep_header in [true, false] {
            let webp = webp_with_exif(Some(&tiff), keep_header);
            assert_eq!(
                find_webp_exif(&webp),
                Some(tiff.as_slice()),
                "keep_app1_header={keep_header}"
            );
            let info = analyze(&webp, 1_700_000_000, false);
            assert_eq!(info.source, CaptureSource::Exif);
            assert_eq!(info.captured_at, taken_epoch());
            assert_eq!((info.width, info.height), (40, 10));
        }

        let plain = webp_with_exif(None, false);
        assert_eq!(find_webp_exif(&plain), None);
        assert_eq!(
            analyze(&plain, 1_700_000_000, false).source,
            CaptureSource::Mtime
        );
    }

    // ── ISOBMFF containers: a hand-built HEIC/AVIF ───────────────────────

    fn isobmff_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + payload.len());
        out.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    /// A FullBox's four version/flag bytes.
    fn full_box(version: u8, flags: u32) -> Vec<u8> {
        let mut out = vec![version];
        out.extend_from_slice(&flags.to_be_bytes()[1..]);
        out
    }

    /// A HEIF/AVIF file: `ftyp`, a `meta` box (`pitm`, `iinf`, `iloc`,
    /// `iprp`/`ipco`/`ispe` + `ipma`) and an `mdat` holding one `Exif` item.
    ///
    /// `exif_past_prefix` pushes the item past [`HEADER_PREFIX_BYTES`] with a
    /// `free` box, which is what a real phone file looks like: the container's
    /// metadata first, the coded picture and the items later.
    fn heif_container(
        brand: &[u8; 4],
        tiff: &[u8],
        width: u32,
        height: u32,
        exif_past_prefix: bool,
    ) -> Vec<u8> {
        let mut ftyp_payload = brand.to_vec();
        ftyp_payload.extend_from_slice(&0u32.to_be_bytes()); // minor version
        ftyp_payload.extend_from_slice(b"mif1"); // a compatible brand, as real files list
        let ftyp = isobmff_box(b"ftyp", &ftyp_payload);

        // The Exif item payload: a 32-bit offset to the TIFF header, then the
        // TIFF block. Writers commonly put 0 there, meaning "four bytes in".
        let mut item = vec![0u8; 4];
        item.extend_from_slice(tiff);

        let mut pitm_payload = full_box(0, 0);
        pitm_payload.extend_from_slice(&1u16.to_be_bytes()); // item_ID
        let pitm = isobmff_box(b"pitm", &pitm_payload);

        let mut infe_payload = full_box(2, 0); // infe v2 carries an item_type
        infe_payload.extend_from_slice(&1u16.to_be_bytes()); // item_ID
        infe_payload.extend_from_slice(&0u16.to_be_bytes()); // protection index
        infe_payload.extend_from_slice(EXIF_ITEM_TYPE);
        infe_payload.push(0); // item_name, NUL-terminated
        let infe = isobmff_box(b"infe", &infe_payload);
        let mut iinf_payload = full_box(0, 0);
        iinf_payload.extend_from_slice(&1u16.to_be_bytes()); // entry_count
        iinf_payload.extend_from_slice(&infe);
        let iinf = isobmff_box(b"iinf", &iinf_payload);

        let mut ispe_payload = full_box(0, 0);
        ispe_payload.extend_from_slice(&width.to_be_bytes());
        ispe_payload.extend_from_slice(&height.to_be_bytes());
        let ipco = isobmff_box(b"ipco", &isobmff_box(b"ispe", &ispe_payload));
        let mut ipma_payload = full_box(0, 0);
        ipma_payload.extend_from_slice(&1u32.to_be_bytes()); // entry_count
        ipma_payload.extend_from_slice(&1u16.to_be_bytes()); // item_ID 1
        ipma_payload.push(1); // association_count
        ipma_payload.push(1); // property index 1 == the ispe above
        let mut iprp_payload = ipco;
        iprp_payload.extend_from_slice(&isobmff_box(b"ipma", &ipma_payload));
        let iprp = isobmff_box(b"iprp", &iprp_payload);

        // iloc version 0: 4-byte offsets, 4-byte lengths, no base offset.
        let iloc_with = |item_offset: u32| {
            let mut payload = full_box(0, 0);
            payload.extend_from_slice(&[0x44, 0x00]); // offset|length, base|reserved
            payload.extend_from_slice(&1u16.to_be_bytes()); // item_count
            payload.extend_from_slice(&1u16.to_be_bytes()); // item_ID
            payload.extend_from_slice(&0u16.to_be_bytes()); // data_reference_index
            payload.extend_from_slice(&1u16.to_be_bytes()); // extent_count
            payload.extend_from_slice(&item_offset.to_be_bytes());
            payload.extend_from_slice(&(item.len() as u32).to_be_bytes());
            isobmff_box(b"iloc", &payload)
        };
        // The meta box is the same length whatever the offset value is, so lay
        // it out once with a placeholder and again with the real offset.
        let meta_with = |item_offset: u32| {
            let mut payload = full_box(0, 0);
            payload.extend_from_slice(&pitm);
            payload.extend_from_slice(&iinf);
            payload.extend_from_slice(&iloc_with(item_offset));
            payload.extend_from_slice(&iprp);
            isobmff_box(b"meta", &payload)
        };
        let meta_len = meta_with(0).len();
        let free_len = if exif_past_prefix {
            HEADER_PREFIX_BYTES + 8192 - ftyp.len() - meta_len - 8
        } else {
            0
        };
        let free = if free_len > 0 {
            isobmff_box(b"free", &vec![0u8; free_len - 8])
        } else {
            Vec::new()
        };
        let item_offset = ftyp.len() + meta_len + free.len() + 8;
        let mut out = Vec::new();
        out.extend_from_slice(&ftyp);
        out.extend_from_slice(&meta_with(item_offset as u32));
        out.extend_from_slice(&free);
        out.extend_from_slice(&isobmff_box(b"mdat", &item));
        out
    }

    #[test]
    fn a_heic_container_supplies_the_capture_date_and_stored_size() {
        let tiff = build_tiff(
            false,
            vec![],
            vec![
                ascii(0x9003, TAKEN),
                ascii(0x0110, "iPhone 15 Pro"),
                short(0x0112, 6),
            ],
        );
        let file = heif_container(b"heic", &tiff, 4032, 3024, false);
        let info = analyze(&file, 1_700_000_000, false);
        assert_eq!(
            info.source,
            CaptureSource::Exif,
            "an iPhone photo's Exif item is EXIF"
        );
        assert_eq!(info.captured_at, taken_epoch());
        assert_eq!(info.camera_model.as_deref(), Some("iPhone 15 Pro"));
        assert_eq!(info.orientation, 6);
        // The stored size comes from `ispe`, without decoding a pixel.
        assert_eq!((info.width, info.height), (4032, 3024));
    }

    #[test]
    fn an_avif_container_is_read_the_same_way() {
        let tiff = build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]);
        // `avif` major brand with `mif1` compatible: the container parse does not
        // care which of the two codecs it is, only where the metadata lives.
        let file = heif_container(b"avif", &tiff, 1024, 768, false);
        assert_eq!(container_format(&file), Some("AVIF"));
        let info = analyze(&file, 5, false);
        assert_eq!(info.source, CaptureSource::Exif);
        assert_eq!(info.captured_at, taken_epoch());
        assert_eq!((info.width, info.height), (1024, 768));
    }

    #[test]
    fn an_exif_item_past_the_prefix_is_read_with_one_bounded_read() {
        let dir = tempfile::tempdir().unwrap();
        let tiff = build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]);
        let file = heif_container(b"heic", &tiff, 4032, 3024, true);
        assert!(
            file.len() > HEADER_PREFIX_BYTES,
            "fixture must be larger than the header prefix"
        );
        let path = dir.path().join("IMG_0042.HEIC");
        std::fs::write(&path, &file).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();

        // The prefix alone answers the size question but not the date: exactly
        // the "no EXIF read either" case, narrowed to one item.
        let early = analyze(&file[..HEADER_PREFIX_BYTES], 1_700_000_000, true);
        assert_eq!(early.source, CaptureSource::Mtime);
        assert_eq!((early.width, early.height), (4032, 3024));

        // `load_info` follows the container's own pointer and reads that item.
        let info = runtime
            .block_on(load_info("tank/IMG_0042.HEIC".to_string(), &path))
            .expect("info");
        assert_eq!(info.source, CaptureSource::Exif);
        assert_eq!(info.captured_at, taken_epoch());
        assert!(info.prefix_truncated);
        assert_eq!((info.width, info.height), (4032, 3024));
        assert_eq!(info.error, None);
    }

    #[test]
    fn the_container_format_is_named_from_the_ftyp_brand() {
        let empty = build_tiff(false, vec![], vec![]);
        assert_eq!(
            container_format(&heif_container(b"heic", &empty, 4, 4, false)),
            Some("HEIC")
        );
        assert_eq!(
            container_format(&heif_container(b"heix", &empty, 4, 4, false)),
            Some("HEIC")
        );
        assert_eq!(
            container_format(&heif_container(b"mif1", &empty, 4, 4, false)),
            Some("HEIF")
        );
        assert_eq!(
            container_format(&heif_container(b"avif", &empty, 4, 4, false)),
            Some("AVIF")
        );
        // The major brand wins over a compatible `mif1`, or every AVIF would be
        // reported as generic HEIF.
        let avif = heif_container(b"avif", &empty, 4, 4, false);
        assert_eq!(avif.get(8..12), Some(&b"avif"[..]));
        assert_eq!(container_format(&avif), Some("AVIF"));
        // Everything that is not an ISOBMFF file is not a container.
        assert_eq!(container_format(&base_jpeg()), None);
        assert_eq!(container_format(b"not an image"), None);
        assert_eq!(container_format(b""), None);
        assert_eq!(container_format(&png_with_exif(None)), None);
        // A `ftyp` box that lies about its size is clamped, never over-read.
        let mut lying = heif_container(b"heic", &empty, 4, 4, false);
        lying[0..4].copy_from_slice(&0xFFFF_FFFFu32.to_be_bytes());
        assert_eq!(container_format(&lying), Some("HEIC"));
    }

    #[test]
    fn a_malformed_container_is_mtime_and_never_a_panic() {
        let tiff = build_tiff(false, vec![], vec![ascii(0x9003, TAKEN)]);
        let full = heif_container(b"heic", &tiff, 100, 50, false);
        // Every prefix of a real container: no panic, and a date is claimed only
        // when the block proving it is actually present.
        for cut in [0, 1, 4, 8, 12, 20, 32, 40, 60, 80, 100, 120, 160, 200, 240] {
            let cut = cut.min(full.len() - 1);
            let info = analyze(&full[..cut], 7, false);
            assert!(
                matches!(info.source, CaptureSource::Exif | CaptureSource::Mtime),
                "cut at {cut}"
            );
        }
        // A container whose box sizes are nonsense still answers (with mtime).
        let mut lying = full.clone();
        lying[0..4].copy_from_slice(&0xFFFF_FFFFu32.to_be_bytes());
        assert_eq!(analyze(&lying, 9, false).source, CaptureSource::Mtime);
        // A lying `iloc` offset points outside the file: the item is not read
        // and the answer stays honest.
        let mut out_of_range = full.clone();
        let iloc = out_of_range
            .windows(4)
            .position(|window| window == b"iloc")
            .expect("the fixture has an iloc");
        // `iloc` text, then: version/flags (4), sizes (2), item_count (2),
        // item_ID (2), data_reference_index (2), extent_count (2), and finally
        // the 4-byte extent offset this test corrupts.
        let offset_at = iloc + 4 + 4 + 2 + 2 + 2 + 2 + 2;
        out_of_range[offset_at..offset_at + 4].copy_from_slice(&0xFFFF_FF00u32.to_be_bytes());
        assert_eq!(
            analyze(&out_of_range, 9, false).source,
            CaptureSource::Mtime
        );
    }
}
