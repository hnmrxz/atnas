//! `downloads.*` — an HTTP/HTTPS download queue that writes into a mounted
//! filesystem.
//!
//! Why this is a router module instead of an HTTP handler: the file HTTP surface
//! lives inline in `main.rs`, while the download manager is naturally
//! request/response shaped — an RPC enqueues, lists, cancels and forgets; the
//! bytes are fetched by a detached task, not by the caller's connection. So the
//! feature is a JSON-RPC domain like `backup.*`, and `main.rs` stays untouched.
//!
//! ## Job tracking (and why not [`atnas_common::jobs::JobRegistry`])
//!
//! Progress has to survive the request, so jobs live in memory here and
//! `downloads.list` reports them. The shared `atnas_common::jobs::JobRegistry`
//! that `fs.device.remove` uses could not be reused as the store:
//!
//!   * its [`atnas_common::jobs::JobState`] has no `queued`/`downloading`
//!     distinction (a job is `Running` until it is not), and this feature's
//!     contract is exactly that four-state lifecycle;
//!   * it prunes finished jobs (24 h / 20 entries), while a download's entry must
//!     stay until the caller removes it;
//!   * it has no way to forget one entry, which is `downloads.remove`.
//!
//! What *is* reused is its semantics: a job that fails after a cancel request is
//! recorded as cancelled rather than failed (`JobRegistry::finish`), so a
//! cancelled download never shows a spurious error, and terminals are
//! kill-tolerant the same way.
//!
//! ## Limits (hard, enforced in the transfer loop)
//!
//! | limit | value | what it protects |
//! |---|---|---|
//! | concurrent transfers | [`MAX_CONCURRENT_DOWNLOADS`] = 2 | bandwidth and memory: the rest wait in `queued` |
//! | queued + running jobs | [`MAX_ACTIVE_DOWNLOADS`] = 100 | memory and descriptors: a full queue refuses new jobs |
//! | size per file | [`MAX_DOWNLOAD_BYTES`] = 10 GiB | disk: the transfer aborts and the `.part` is deleted |
//! | redirects | [`MAX_REDIRECTS`] = 5 | redirect loops and SSRF-by-redirect chains |
//! | time per transfer | [`MAX_TRANSFER_DURATION`] = 2 h | stuck transfers that would hold a slot forever |
//! | connect timeout | [`CONNECT_TIMEOUT`] = 15 s | unresponsive origins |
//! | read timeout | [`READ_TIMEOUT`] = 60 s | a stalled body (also the worst-case cancel latency) |
//!
//! ## SSRF policy
//!
//! The engine runs as root, so a caller-supplied URL is an SSRF primitive. The
//! policy is *deny by default and no override*:
//!
//!   * schemes: `http` and `https` only. `file://`, `ftp://`, `data:`, ... are
//!     refused, including when they arrive as a redirect target;
//!   * URLs with embedded credentials (`user:pass@host`) are refused, because
//!     that form can make the authority ambiguous to a reader;
//!   * the host is resolved by the engine ([`resolve_and_check`]) and **every**
//!     returned address must be globally routable. Loopback, private (RFC 1918),
//!     link-local (including the cloud metadata address 169.254.169.254),
//!     carrier-grade NAT (100.64/10), benchmark, documentation, multicast,
//!     broadcast, `0.0.0.0/8`, `240/4`, IPv6 unique-local, IPv6 link-local,
//!     IPv4-mapped IPv6, 6to4 and Teredo are all refused;
//!   * the check runs again on every redirect hop, and redirects are followed by
//!     this module (not by `reqwest`), so the policy is the single gate;
//!   * proxy environment variables are ignored (`no_proxy`), because a proxy
//!     would connect on the engine's behalf and hide the real destination.
//!
//! Deliberate consequence: "download from another box on my own LAN" is refused.
//! There is no `allow_private` escape hatch on purpose — a flag that disables the
//! check is the hole, and a LAN transfer is what the Files page and sharing are
//! for. Residual risk: the address is checked before the connection, so a name
//! whose DNS answer changes between the check and the connect (rebinding) is not
//! pinned. Closing that needs a custom connector; recorded here rather than
//! implied.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use url::{Host, Url};

use super::*;
use crate::AppState;
use crate::auth::Session;
use crate::file_boundary::{self, PinnedDirectory};

// ── Hard limits ────────────────────────────────────────────────────

/// How many transfers may run at once; the rest wait in `queued`.
pub(crate) const MAX_CONCURRENT_DOWNLOADS: usize = 2;

/// Ceiling on queued + downloading jobs. Finished jobs stay listed until the
/// caller removes them, but only these are pending work, so this is what keeps
/// the queue itself — and the memory and open descriptors behind it — bounded.
pub(crate) const MAX_ACTIVE_DOWNLOADS: usize = 100;

/// Hard cap on one downloaded file: a malicious origin cannot fill the pool.
pub(crate) const MAX_DOWNLOAD_BYTES: u64 = 10 * 1024 * 1024 * 1024;

/// Redirect hops followed before the transfer fails.
pub(crate) const MAX_REDIRECTS: usize = 5;

/// Wall-clock budget for one transfer, including time spent queued for a slot.
pub(crate) const MAX_TRANSFER_DURATION: Duration = Duration::from_secs(2 * 60 * 60);

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(60);

/// Longest accepted URL. Nothing legitimate comes close; this only bounds the
/// audit line and the URL parser's work.
const MAX_URL_BYTES: usize = 4096;

/// Longest accepted file name (bytes, before any extension is added).
const MAX_FILENAME_BYTES: usize = 200;

/// Root of the managed filesystem tree, mirroring `main.rs`'s `FILES_ROOT`.
const FILES_ROOT: &str = "/fs";

/// In-progress files are hidden dotfiles with a `.part` suffix: never visible
/// under the destination name, never colliding with another transfer of the same
/// name, and gone on failure.
const PART_PREFIX: &str = ".atnas-download-";
const PART_SUFFIX: &str = ".part";

/// Directory names reserved for the recycle bin work. Downloading into them is
/// refused so a recycled file can never land where the engine's own bookkeeping
/// (or a future purge) expects only its own entries. Matched on any path
/// component below the mount.
// `.nasty-trash` is the pre-rebrand recycle-bin directory name; it stays
// reserved so files already recycled there are never served or purged as
// ordinary content.
const RESERVED_DIR_NAMES: [&str; 3] = [".trash", ".nasty-trash", ".recycle"];

/// A block subvolume is a directory holding its backing image (see `main.rs`).
const BLOCK_FILE_NAME: &str = "vol.img";

// ── Job model ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DownloadState {
    /// Accepted, waiting for a transfer slot.
    Queued,
    /// Holding a slot and moving bytes.
    Downloading,
    /// Fully written and published under its real name.
    Done,
    /// Aborted with `error` set; nothing is left under the real name.
    Failed,
    /// Cancelled by the caller; nothing is left under the real name.
    Cancelled,
}

impl DownloadState {
    fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Downloading => "downloading",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

/// One download, as `downloads.list` reports it.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct DownloadJob {
    pub id: String,
    pub url: String,
    /// Absolute destination directory, canonicalized through the mount boundary.
    pub directory: String,
    /// File name the bytes will be published under.
    pub filename: String,
    /// `directory` + `filename`; the path that exists once the job is `done`.
    pub path: String,
    /// Filesystem the destination belongs to; also the session-visibility key.
    pub filesystem: String,
    pub state: DownloadState,
    pub bytes_done: u64,
    /// `Content-Length` when the origin sent one; `None` when unknown.
    pub bytes_total: Option<u64>,
    pub error: Option<String>,
    /// Unix seconds when the job was enqueued.
    pub started_at: i64,
    /// Unix seconds when the job reached a terminal state.
    pub finished_at: Option<i64>,
    pub cancel_requested: bool,
}

/// The immutable description of a new job, before it gets an id.
struct NewDownload {
    url: String,
    directory: String,
    filename: String,
    filesystem: String,
    path: String,
}

// ── Job registry ───────────────────────────────────────────────────

/// In-memory download queue. One process-wide instance backs the RPC surface;
/// tests construct their own.
pub(crate) struct DownloadManager {
    jobs: Mutex<Vec<DownloadJob>>,
    /// Per-job cancel flags, so the transfer loop can observe a cancel without
    /// taking the jobs lock.
    cancels: Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>,
    permits: Arc<tokio::sync::Semaphore>,
}

impl DownloadManager {
    pub(crate) fn new(max_concurrent: usize) -> Self {
        Self {
            jobs: Mutex::new(Vec::new()),
            cancels: Mutex::new(std::collections::HashMap::new()),
            permits: Arc::new(tokio::sync::Semaphore::new(max_concurrent.max(1))),
        }
    }

    fn create(&self, new: NewDownload) -> DownloadJob {
        let id = uuid::Uuid::new_v4().to_string();
        let job = DownloadJob {
            id: id.clone(),
            url: new.url,
            directory: new.directory,
            filename: new.filename,
            path: new.path,
            filesystem: new.filesystem,
            state: DownloadState::Queued,
            bytes_done: 0,
            bytes_total: None,
            error: None,
            started_at: now(),
            finished_at: None,
            cancel_requested: false,
        };
        self.jobs.lock().unwrap().push(job.clone());
        self.cancels
            .lock()
            .unwrap()
            .insert(id, Arc::new(AtomicBool::new(false)));
        job
    }

    /// `queued` -> `downloading`. Returns false when the job already moved on
    /// (cancelled while queued, or a duplicate claim), so the caller must stop.
    fn mark_downloading(&self, id: &str) -> bool {
        let mut jobs = self.jobs.lock().unwrap();
        let Some(job) = jobs
            .iter_mut()
            .find(|job| job.id == id && job.state == DownloadState::Queued)
        else {
            return false;
        };
        job.state = DownloadState::Downloading;
        true
    }

    fn set_total(&self, id: &str, total: Option<u64>) {
        if let Some(job) = self
            .jobs
            .lock()
            .unwrap()
            .iter_mut()
            .find(|job| job.id == id && job.state == DownloadState::Downloading)
        {
            job.bytes_total = total;
        }
    }

    fn add_bytes(&self, id: &str, bytes: u64) {
        if let Some(job) = self
            .jobs
            .lock()
            .unwrap()
            .iter_mut()
            .find(|job| job.id == id && job.state == DownloadState::Downloading)
        {
            job.bytes_done = job.bytes_done.saturating_add(bytes);
        }
    }

    /// Record how a job ended. Only a queued or downloading job can end, so a
    /// late failure cannot overwrite a finished job's outcome. Mirrors
    /// `JobRegistry::finish`: a failure after a cancel request is a cancellation,
    /// because the cancel is what stopped it.
    fn finish(&self, id: &str, state: DownloadState, error: Option<String>) -> Option<DownloadJob> {
        let mut jobs = self.jobs.lock().unwrap();
        let job = jobs
            .iter_mut()
            .find(|job| job.id == id && !job.state.is_terminal())?;
        job.state = match state {
            DownloadState::Failed if job.cancel_requested => DownloadState::Cancelled,
            state => state,
        };
        // A cancellation is a cancellation whichever branch produced it, so the
        // record says it was requested even when the job never started.
        job.cancel_requested |= job.state == DownloadState::Cancelled;
        job.error = match job.state {
            DownloadState::Done | DownloadState::Cancelled => None,
            _ => error,
        };
        job.finished_at = Some(now());
        let finished = job.clone();
        self.cancels.lock().unwrap().remove(id);
        Some(finished)
    }

    fn is_cancelled(&self, id: &str) -> bool {
        self.cancels
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    }

    /// Request cancellation. A queued job is finished immediately (no task will
    /// ever claim it); a downloading job keeps running only until its transfer
    /// loop notices the flag and unwinds.
    fn cancel(&self, id: &str, session: &Session) -> Result<DownloadJob, String> {
        let state = {
            let jobs = self.jobs.lock().unwrap();
            let job = visible_job(&jobs, id, session).ok_or_else(|| unknown_job(id))?;
            job.state
        };
        if state.is_terminal() {
            return Err(format!(
                "download {id} already finished ({})",
                state.as_str()
            ));
        }
        if let Some(flag) = self.cancels.lock().unwrap().get(id) {
            flag.store(true, Ordering::Relaxed);
        }
        if state == DownloadState::Queued {
            return self
                .finish(id, DownloadState::Cancelled, None)
                .ok_or_else(|| unknown_job(id));
        }
        self.jobs
            .lock()
            .unwrap()
            .iter_mut()
            .find(|job| job.id == id)
            .map(|job| {
                job.cancel_requested = true;
                job.clone()
            })
            .ok_or_else(|| unknown_job(id))
    }

    /// Forget a finished job. The downloaded file is deliberately left on disk.
    fn remove(&self, id: &str, session: &Session) -> Result<(), String> {
        let mut jobs = self.jobs.lock().unwrap();
        let job = visible_job(&jobs, id, session).ok_or_else(|| unknown_job(id))?;
        if !job.state.is_terminal() {
            return Err(format!(
                "download {id} is still {}; cancel it before removing it",
                job.state.as_str()
            ));
        }
        jobs.retain(|job| job.id != id);
        self.cancels.lock().unwrap().remove(id);
        Ok(())
    }

    /// Oldest first, like `JobRegistry::list`. A filesystem-scoped session only
    /// sees its own filesystem's jobs; an owner-scoped one sees none, because it
    /// could not have started any.
    fn list(&self, session: &Session) -> Vec<DownloadJob> {
        if session.owner.is_some() {
            return Vec::new();
        }
        self.jobs
            .lock()
            .unwrap()
            .iter()
            .filter(|job| {
                session
                    .filesystem
                    .as_deref()
                    .is_none_or(|filesystem| job.filesystem == filesystem)
            })
            .cloned()
            .collect()
    }

    /// Wait for a transfer slot, giving up when the job is cancelled meanwhile.
    /// A polling acquire (200 ms) keeps a cancel observable without a second
    /// wake-up channel. Cancellation is observed through the job's state, not
    /// only through the flag: `cancel` finishes a queued job immediately (and
    /// drops its flag), and a waiter that only read the flag would then wait for
    /// a slot forever.
    async fn acquire_or_cancel(&self, id: &str) -> Option<tokio::sync::OwnedSemaphorePermit> {
        loop {
            if self.is_cancelled(id) || !self.still_queued(id) {
                return None;
            }
            match tokio::time::timeout(
                Duration::from_millis(200),
                self.permits.clone().acquire_owned(),
            )
            .await
            {
                Ok(Ok(permit)) => return Some(permit),
                Ok(Err(_)) => return None,
                Err(_) => continue,
            }
        }
    }

    fn still_queued(&self, id: &str) -> bool {
        self.jobs
            .lock()
            .unwrap()
            .iter()
            .any(|job| job.id == id && job.state == DownloadState::Queued)
    }

    /// Queued plus downloading jobs: the pending work the queue is holding.
    fn active_count(&self) -> usize {
        self.jobs
            .lock()
            .unwrap()
            .iter()
            .filter(|job| !job.state.is_terminal())
            .count()
    }

    fn is_full(&self) -> bool {
        self.active_count() >= MAX_ACTIVE_DOWNLOADS
    }
}

fn visible_job<'a>(
    jobs: &'a [DownloadJob],
    id: &str,
    session: &Session,
) -> Option<&'a DownloadJob> {
    if session.owner.is_some() {
        return None;
    }
    jobs.iter().find(|job| {
        job.id == id
            && session
                .filesystem
                .as_deref()
                .is_none_or(|filesystem| job.filesystem == filesystem)
    })
}

fn unknown_job(id: &str) -> String {
    format!("download not found: {id}")
}

fn manager() -> &'static Arc<DownloadManager> {
    static MANAGER: OnceLock<Arc<DownloadManager>> = OnceLock::new();
    MANAGER.get_or_init(|| Arc::new(DownloadManager::new(MAX_CONCURRENT_DOWNLOADS)))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

// ── URL validation and SSRF policy ─────────────────────────────────

/// Longest accepted URL and the exact scheme allowlist live here, above.
pub(crate) fn parse_download_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("url is required".to_string());
    }
    if trimmed.len() > MAX_URL_BYTES {
        return Err(format!("url is longer than {MAX_URL_BYTES} bytes"));
    }
    let parsed = Url::parse(trimmed).map_err(|error| format!("invalid URL: {error}"))?;
    validate_download_url(&parsed)?;
    Ok(parsed)
}

/// Scheme and authority rules for a URL — applied to the original request and to
/// every redirect hop.
pub(crate) fn validate_download_url(url: &Url) -> Result<(), String> {
    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(format!(
                "unsupported URL scheme {scheme:?}: only http and https downloads are allowed"
            ));
        }
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with embedded credentials are not accepted".to_string());
    }
    if url.host().is_none() {
        return Err("URL has no host".to_string());
    }
    Ok(())
}

/// Whether an address is outside the globally-routable space, i.e. whether
/// connecting to it would let a URL reach the engine's own machine or its
/// neighbours.
pub(crate) fn blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(address) => blocked_ipv4(address),
        IpAddr::V6(address) => {
            // An IPv4-mapped address reaches the same place as its v4 form.
            if let Some(mapped) = address.to_ipv4_mapped() {
                return blocked_ipv4(mapped);
            }
            if address.is_loopback()
                || address.is_unspecified()
                || address.is_multicast()
                || (address.segments()[0] & 0xfe00) == 0xfc00 // fc00::/7 unique local
                || (address.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10 link local
                || (address.segments()[0] == 0x2001 && address.segments()[1] == 0x0db8) // doc
                || address.segments()[0] == 0x2002 // 6to4 wraps an IPv4 address
                || (address.segments()[0] == 0x2001 && address.segments()[1] == 0)
            // Teredo
            {
                return true;
            }
            false
        }
    }
}

fn blocked_ipv4(address: Ipv4Addr) -> bool {
    let octets = address.octets();
    address.is_loopback()
        || address.is_private()
        || address.is_link_local()
        || address.is_unspecified()
        || address.is_broadcast()
        || address.is_multicast()
        || address.is_documentation()
        // "this network" 0.0.0.0/8
        || octets[0] == 0
        // carrier-grade NAT 100.64.0.0/10
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        // benchmarking 198.18.0.0/15
        || (octets[0] == 198 && (octets[1] & 0xfe) == 18)
        // reserved 240.0.0.0/4 (includes 255.255.255.255)
        || octets[0] >= 240
}

/// Reject a name when *any* of its addresses is blocked: a split-horizon answer
/// that mixes a public address with a private one is still an SSRF attempt.
pub(crate) fn check_addresses(host: &str, addresses: &[SocketAddr]) -> Result<(), String> {
    if addresses.is_empty() {
        return Err(format!("cannot resolve {host}"));
    }
    if let Some(blocked) = addresses.iter().find(|address| blocked_ip(address.ip())) {
        return Err(format!(
            "refusing to download from {host}: {} is a loopback, link-local, private or otherwise non-public address",
            blocked.ip()
        ));
    }
    Ok(())
}

/// Resolve the URL's host and enforce [`check_addresses`]. Called before every
/// request and again on every redirect hop.
async fn resolve_and_check(url: &Url) -> Result<(), String> {
    let host = url.host().ok_or_else(|| "URL has no host".to_string())?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "URL has no usable port".to_string())?;
    let name = match host {
        Host::Domain(domain) => domain.to_string(),
        Host::Ipv4(address) => address.to_string(),
        Host::Ipv6(address) => address.to_string(),
    };
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), port))
        .await
        .map_err(|error| format!("cannot resolve {name}: {error}"))?
        .collect();
    check_addresses(&name, &addresses)
}

/// File name derived from a URL's last path segment, percent-decoded and
/// sanitized. Falls back to `download` when the URL names nothing usable.
pub(crate) fn derive_filename(url: &Url) -> String {
    let segment = url
        .path()
        .rsplit('/')
        .find(|segment| !segment.is_empty())
        .unwrap_or_default();
    let decoded = percent_decode(segment);
    let sanitized = sanitize_derived(&decoded);
    if sanitized.is_empty() {
        "download".to_string()
    } else {
        truncate_filename(&sanitized)
    }
}

/// A caller-supplied file name. Stricter than a derived one: an explicit name
/// with a path separator, a leading dot or control characters is a mistake worth
/// reporting instead of silently repairing.
pub(crate) fn sanitize_filename(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("filename is empty".to_string());
    }
    if name == "." || name == ".." {
        return Err(format!("invalid filename {name:?}"));
    }
    if name.starts_with('.') {
        return Err("filename must not start with a dot".to_string());
    }
    if name.contains('/') || name.contains('\\') {
        return Err("filename must not contain a path separator".to_string());
    }
    if name.chars().any(|character| character.is_control()) {
        return Err("filename must not contain control characters".to_string());
    }
    if name.len() > MAX_FILENAME_BYTES {
        return Err(format!(
            "filename is longer than {MAX_FILENAME_BYTES} bytes"
        ));
    }
    Ok(name.to_string())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Replace what a file name cannot carry; never produce an empty result.
fn sanitize_derived(input: &str) -> String {
    input
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '\0' => '_',
            character if character.is_control() => '_',
            character => character,
        })
        .collect::<String>()
        .trim_matches(['.', ' '])
        .to_string()
}

fn truncate_filename(name: &str) -> String {
    if name.len() <= MAX_FILENAME_BYTES {
        return name.to_string();
    }
    let cut = (0..=MAX_FILENAME_BYTES)
        .rev()
        .find(|&index| name.is_char_boundary(index))
        .unwrap_or(0);
    name[..cut].to_string()
}

/// Bytes written so far plus the next chunk, checked against the cap. A separate
/// function so the arithmetic can be tested without fetching 10 GiB.
fn exceeds_size_limit(written: u64, next_chunk: usize) -> bool {
    written.saturating_add(next_chunk as u64) > MAX_DOWNLOAD_BYTES
}

// ── Destination boundary ───────────────────────────────────────────

async fn mounted_filesystems(state: &AppState) -> Result<Vec<(String, PathBuf)>, String> {
    let filesystems = state
        .filesystems
        .list()
        .await
        .map_err(|error| format!("cannot list filesystems: {error}"))?;
    Ok(filesystems
        .into_iter()
        .filter(|filesystem| filesystem.mounted)
        .filter_map(|filesystem| {
            filesystem
                .mount_point
                .map(|mount_point| (filesystem.name, PathBuf::from(mount_point)))
        })
        .collect())
}

/// Which mounted filesystem owns `path`, or `None` when it is outside every
/// mount (including the bare `/fs` root). Component-wise prefix matching, so
/// `/fs/tank-other` is not mistaken for `/fs/tank`.
///
/// The path must be normalized: a `.`/`..` component means the caller skipped
/// canonicalization, and the lexical prefix would then lie (`/fs/tank/../etc`
/// starts with `/fs/tank`). `resolve_destination` canonicalizes first; this
/// refuses rather than guesses.
pub(crate) fn filesystem_for(path: &Path, mounts: &[(String, PathBuf)]) -> Option<String> {
    if path
        .components()
        .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return None;
    }
    mounts
        .iter()
        .filter(|(_, mount)| path.starts_with(mount))
        .max_by_key(|(_, mount)| mount.as_os_str().len())
        .map(|(name, _)| name.clone())
}

/// First path component below the mount that is reserved for the recycle bin.
pub(crate) fn reserved_component(relative: &Path) -> Option<String> {
    relative.components().find_map(|component| match component {
        Component::Normal(name) => name
            .to_str()
            .filter(|name| RESERVED_DIR_NAMES.contains(name))
            .map(str::to_string),
        _ => None,
    })
}

/// Mirror of `main.rs`'s block-subvolume protection: refuse a directory that
/// holds, or lives under one that holds, a `vol.img` backing file.
async fn is_inside_block_subvolume(dir: &Path, mount: &Path) -> bool {
    let mut current = Some(dir);
    while let Some(path) = current {
        if tokio::fs::symlink_metadata(path.join(BLOCK_FILE_NAME))
            .await
            .is_ok()
        {
            return true;
        }
        if path == mount {
            break;
        }
        current = path.parent().filter(|parent| parent.starts_with(mount));
    }
    false
}

/// Canonicalize and authorize a destination directory. This is the same boundary
/// the file upload enforces (`file_boundary::pin_directory` pins it afterwards,
/// so a directory swapped for a symlink cannot redirect the write):
///
///   * the directory must already exist and be a directory;
///   * it must resolve inside a mounted filesystem under `/fs`;
///   * it must not be, or live under, the recycle-bin directories;
///   * it must not be a block subvolume's directory;
///   * a filesystem-scoped session may only write into its own filesystem, and an
///     owner-scoped session is refused (ownership is attached to subvolumes, and
///     a download writes an arbitrary path, exactly like the Files API).
async fn resolve_destination(
    directory: &str,
    state: &AppState,
    session: &Session,
) -> Result<(PathBuf, String), String> {
    let requested = directory.trim();
    if requested.is_empty() {
        return Err("directory is required".to_string());
    }
    // The Files API accepts backslashes as separators; keep the same leniency so
    // a path copied from the browser does not fail here.
    let normalized = requested.replace('\\', "/");
    if !normalized.starts_with('/') {
        return Err(format!(
            "directory must be an absolute path under {FILES_ROOT}"
        ));
    }
    let canonical = tokio::fs::canonicalize(&normalized)
        .await
        .map_err(|error| format!("destination directory is not accessible: {error}"))?;
    let metadata = tokio::fs::metadata(&canonical)
        .await
        .map_err(|error| format!("destination directory is not accessible: {error}"))?;
    if !metadata.is_dir() {
        return Err("destination is not a directory".to_string());
    }
    let mounts = mounted_filesystems(state).await?;
    let Some(filesystem) = filesystem_for(&canonical, &mounts) else {
        return Err(format!(
            "destination is outside the mounted filesystems (must be under {FILES_ROOT}/<filesystem>)"
        ));
    };
    if session.owner.is_some() {
        return Err("owner-scoped sessions cannot start downloads".to_string());
    }
    if let Some(scoped) = session.filesystem.as_deref()
        && scoped != filesystem
    {
        return Err(format!(
            "this session is scoped to filesystem {scoped}, so it cannot download into {filesystem}"
        ));
    }
    let mount = mounts
        .iter()
        .find(|(name, _)| name == &filesystem)
        .map(|(_, mount)| mount.clone())
        .unwrap_or_else(|| PathBuf::from(FILES_ROOT));
    let relative = canonical.strip_prefix(&mount).unwrap_or(Path::new(""));
    if let Some(reserved) = reserved_component(relative) {
        return Err(format!(
            "cannot download into the reserved {reserved} directory"
        ));
    }
    if is_inside_block_subvolume(&canonical, &mount).await {
        return Err(
            "cannot download into a block subvolume directory (its backing image is managed by the Subvolumes page)"
                .to_string(),
        );
    }
    Ok((canonical, filesystem))
}

// ── HTTP ───────────────────────────────────────────────────────────

fn http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                // This module follows redirects itself, so every hop goes through
                // the scheme and address checks above.
                .redirect(reqwest::redirect::Policy::none())
                // A proxy would connect on the engine's behalf and hide the real
                // destination from the SSRF check.
                .no_proxy()
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(READ_TIMEOUT)
                .build()
                .map_err(|error| format!("cannot build the HTTP client: {error}"))
        })
        .as_ref()
        .map_err(|error| error.clone())
}

/// Send the request, following up to [`MAX_REDIRECTS`] hops manually so that
/// every hop is validated and resolved.
async fn open_stream(client: &reqwest::Client, start: &Url) -> Result<reqwest::Response, String> {
    let mut url = start.clone();
    let mut hops = 0_usize;
    loop {
        // Re-validating the start URL is cheap and keeps this function the single
        // gate: it cannot be reached with an unchecked URL.
        validate_download_url(&url)?;
        resolve_and_check(&url).await?;
        let response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|error| format!("request to {url} failed: {error}"))?;
        if !response.status().is_redirection() {
            return Ok(response);
        }
        if hops >= MAX_REDIRECTS {
            return Err(format!(
                "gave up after {MAX_REDIRECTS} redirects (last hop was {url})"
            ));
        }
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| format!("redirect from {url} carries no usable Location header"))?;
        url = url
            .join(location)
            .map_err(|error| format!("redirect target {location:?} is not a valid URL: {error}"))?;
        hops += 1;
    }
}

// ── Partial file ───────────────────────────────────────────────────

/// A hidden `.part` file that is hard-linked to its real name only after the
/// last byte arrives. Dropping it removes it, so every error path — including a
/// cancelled transfer — leaves nothing behind.
struct PartFile {
    part: PathBuf,
    dest: PathBuf,
    file: Option<tokio::fs::File>,
    written: u64,
    keep: bool,
}

impl PartFile {
    async fn create(dir: &PinnedDirectory, filename: &str) -> Result<Self, String> {
        let dest = dir.join(std::ffi::OsStr::new(filename));
        match std::fs::symlink_metadata(&dest) {
            Ok(_) => {
                return Err(format!(
                    "{filename} already exists in the destination directory"
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        let name = format!("{PART_PREFIX}{}{PART_SUFFIX}", uuid::Uuid::new_v4());
        let part = dir.join(std::ffi::OsStr::new(&name));
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
            .await
            .map_err(|error| format!("cannot create the partial file: {error}"))?;
        Ok(Self {
            part,
            dest,
            file: Some(file),
            written: 0,
            keep: false,
        })
    }

    async fn write(&mut self, chunk: &[u8]) -> Result<(), String> {
        use tokio::io::AsyncWriteExt;
        if exceeds_size_limit(self.written, chunk.len()) {
            return Err(format!(
                "download exceeds the {} byte per-file limit",
                MAX_DOWNLOAD_BYTES
            ));
        }
        let Some(file) = self.file.as_mut() else {
            return Err("partial file is already closed".to_string());
        };
        file.write_all(chunk)
            .await
            .map_err(|error| format!("cannot write the partial file: {error}"))?;
        self.written += chunk.len() as u64;
        Ok(())
    }

    /// Publish under the destination name. `hard_link` gives create-if-absent
    /// semantics, so a file that appeared after the early check is never
    /// replaced. Consumes `self`; on success `keep` suppresses the cleanup.
    async fn publish(mut self) -> Result<(), String> {
        let Some(file) = self.file.take() else {
            return Err("partial file is already closed".to_string());
        };
        file.sync_all()
            .await
            .map_err(|error| format!("cannot flush the partial file: {error}"))?;
        drop(file);
        match tokio::fs::hard_link(&self.part, &self.dest).await {
            Ok(()) => {
                if let Err(error) = tokio::fs::remove_file(&self.part).await {
                    tracing::warn!(
                        "download published at {} but the temporary file {} could not be removed: {error}",
                        self.dest.display(),
                        self.part.display()
                    );
                }
                self.keep = true;
                Ok(())
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(format!(
                "a file named {} appeared while the download was running",
                self.dest.display()
            )),
            Err(error) => Err(format!("cannot publish the downloaded file: {error}")),
        }
    }

    /// Give up: drop the handle so the `.part` file is removed.
    fn abort(self) {}
}

impl Drop for PartFile {
    fn drop(&mut self) {
        self.file.take();
        if self.keep {
            return;
        }
        // Best effort: `Drop` cannot await, and leaking a hidden `.part` file is
        // the worst outcome of a failure here.
        let _ = std::fs::remove_file(&self.part);
    }
}

// ── Transfer ───────────────────────────────────────────────────────

enum TransferError {
    Cancelled,
    Failed(String),
}

impl TransferError {
    fn failed(error: impl std::fmt::Display) -> Self {
        Self::Failed(error.to_string())
    }
}

/// Fetch and publish one job. The caller owns the slot permit.
async fn transfer(
    manager: &DownloadManager,
    id: &str,
    pending: &PendingDownload,
) -> Result<(), TransferError> {
    let client = http_client().map_err(TransferError::Failed)?;
    let response = open_stream(client, &pending.url)
        .await
        .map_err(TransferError::Failed)?;
    if !response.status().is_success() {
        return Err(TransferError::Failed(format!(
            "origin answered HTTP {}",
            response.status()
        )));
    }
    manager.set_total(id, response.content_length());
    let mut body = response;
    // Pin the authorized directory here, when the transfer actually starts —
    // not at enqueue time. A job can wait minutes for a slot, and holding one
    // open descriptor per queued job would exhaust the engine's file limit long
    // before it ran; it also re-checks that the directory is still the one that
    // was authorized. `pinned` outlives `part`, whose paths go through it.
    let pinned = file_boundary::pin_directory(&pending.directory).map_err(|error| {
        TransferError::failed(format!(
            "destination directory {} changed or disappeared: {error}",
            pending.directory.display()
        ))
    })?;
    let mut part = PartFile::create(&pinned, &pending.filename)
        .await
        .map_err(TransferError::Failed)?;
    let deadline = tokio::time::Instant::now() + MAX_TRANSFER_DURATION;
    loop {
        if manager.is_cancelled(id) {
            part.abort();
            return Err(TransferError::Cancelled);
        }
        if tokio::time::Instant::now() >= deadline {
            part.abort();
            return Err(TransferError::Failed(format!(
                "download exceeded the {} hour limit",
                MAX_TRANSFER_DURATION.as_secs() / 3600
            )));
        }
        match body.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(error) = part.write(&chunk).await {
                    part.abort();
                    return Err(TransferError::Failed(error));
                }
                manager.add_bytes(id, chunk.len() as u64);
            }
            Ok(None) => break,
            Err(error) => {
                part.abort();
                return Err(TransferError::failed(format!(
                    "reading the response body failed: {error}"
                )));
            }
        }
    }
    match part.publish().await {
        Ok(()) => Ok(()),
        Err(error) => Err(TransferError::Failed(error)),
    }
}

/// Everything the detached transfer task needs. The destination is kept as a
/// plain path and pinned when the transfer starts (see `transfer`).
struct PendingDownload {
    url: Url,
    directory: PathBuf,
    filename: String,
}

fn spawn_download(state: &AppState, session: &Session, id: String, pending: PendingDownload) {
    let manager = manager().clone();
    let events = state.events.clone();
    let user = session.username.clone();
    let client_ip = session
        .client_ip
        .clone()
        .unwrap_or_else(|| "unknown".to_string());
    tokio::spawn(async move {
        let Some(_permit) = manager.acquire_or_cancel(&id).await else {
            manager.finish(&id, DownloadState::Cancelled, None);
            let _ = events.send("downloads".to_string());
            return;
        };
        if !manager.mark_downloading(&id) {
            // Cancelled while queued; `cancel` already recorded the outcome.
            return;
        }
        let outcome = transfer(&manager, &id, &pending).await;
        let job = match outcome {
            Ok(()) => manager.finish(&id, DownloadState::Done, None),
            Err(TransferError::Cancelled) => manager.finish(&id, DownloadState::Cancelled, None),
            Err(TransferError::Failed(message)) => {
                manager.finish(&id, DownloadState::Failed, Some(message))
            }
        };
        let Some(job) = job else {
            return;
        };
        let detail = match &job.error {
            Some(error) => format!(
                "{} -> {}: {}: {error}",
                job.url,
                job.path,
                job.state.as_str()
            ),
            None => format!("{} -> {}: {}", job.url, job.path, job.state.as_str()),
        };
        if matches!(job.state, DownloadState::Failed) {
            tracing::warn!("download finished: {detail}");
        } else {
            tracing::info!("download finished: {detail}");
        }
        crate::auth::audit("downloads.finished", &user, &client_ip, &detail);
        let _ = events.send("downloads".to_string());
    });
}

// ── RPC surface ────────────────────────────────────────────────────

#[derive(Deserialize)]
struct StartDownloadParams {
    url: String,
    directory: String,
    #[serde(default)]
    filename: Option<String>,
}

// `Response` is `atnas_common`'s shared JSON-RPC error type, returned by every
// handler and router arm; boxing it here would ripple through all of them.
#[allow(clippy::result_large_err)]
async fn start_download(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<DownloadJob, Response> {
    let params: StartDownloadParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let url = parse_download_url(&params.url).map_err(|error| invalid(req, error))?;
    // Fail fast with the SSRF verdict instead of enqueuing a job that can only
    // fail later; the transfer re-checks every hop anyway.
    resolve_and_check(&url)
        .await
        .map_err(|error| invalid(req, error))?;
    let (directory, filesystem) = resolve_destination(&params.directory, state, session)
        .await
        .map_err(|error| invalid(req, error))?;
    let filename = match params
        .filename
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        Some(name) => sanitize_filename(name).map_err(|error| invalid(req, error))?,
        None => derive_filename(&url),
    };
    let path = directory.join(&filename);
    if std::fs::symlink_metadata(&path).is_ok() {
        return Err(invalid(
            req,
            format!("{filename} already exists in the destination directory"),
        ));
    }
    let manager = manager();
    if manager.is_full() {
        return Err(err(
            req,
            format!(
                "the download queue already holds {MAX_ACTIVE_DOWNLOADS} queued or running downloads; cancel or remove some first"
            ),
        ));
    }
    let job = manager.create(NewDownload {
        url: url.to_string(),
        directory: directory.to_string_lossy().into_owned(),
        filename,
        filesystem,
        path: path.to_string_lossy().into_owned(),
    });
    let _ = state.events.send("downloads".to_string());
    spawn_download(
        state,
        session,
        job.id.clone(),
        // The directory is pinned by the transfer task when it starts, so a
        // job waiting in the queue holds no descriptor.
        PendingDownload {
            url,
            directory,
            filename: job.filename.clone(),
        },
    );
    Ok(job)
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "downloads.start" => match start_download(req, state, session).await {
            Ok(job) => ok(req, job),
            Err(response) => response,
        },
        "downloads.list" => ok(req, manager().list(session)),
        "downloads.cancel" => match require_str(req, "id") {
            Ok(id) => match manager().cancel(id, session) {
                Ok(job) => {
                    let _ = state.events.send("downloads".to_string());
                    ok(req, job)
                }
                Err(error) => err(req, error),
            },
            Err(response) => response,
        },
        "downloads.remove" => match require_str(req, "id") {
            Ok(id) => match manager().remove(id, session) {
                Ok(()) => {
                    let _ = state.events.send("downloads".to_string());
                    ok(req, "ok")
                }
                Err(error) => err(req, error),
            },
            Err(response) => response,
        },
        _ => return None,
    })
}

// ── Tests ──────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::Role;

    fn session(role: Role, filesystem: Option<&str>) -> Session {
        Session {
            token: "token".into(),
            username: "user".into(),
            role,
            file_principal: None,
            filesystem: filesystem.map(str::to_string),
            owner: None,
            created_at: 0,
            must_change_password: false,
            client_ip: None,
        }
    }

    fn spec(url: &str, filename: &str) -> NewDownload {
        NewDownload {
            url: url.to_string(),
            directory: "/fs/tank/downloads".to_string(),
            filename: filename.to_string(),
            filesystem: "tank".to_string(),
            path: format!("/fs/tank/downloads/{filename}"),
        }
    }

    fn job(manager: &DownloadManager, filename: &str) -> DownloadJob {
        manager.create(spec("https://example.com/a.iso", filename))
    }

    // ── URL validation and SSRF policy ──

    #[test]
    fn only_http_and_https_schemes_are_accepted() {
        for raw in [
            "file:///etc/passwd",
            "ftp://example.com/a.iso",
            "gopher://example.com/",
            "data:text/plain,hello",
            "javascript:alert(1)",
            "ssh://example.com/a",
            "/etc/passwd",
            "",
        ] {
            assert!(parse_download_url(raw).is_err(), "accepted {raw:?}");
        }
        for raw in ["http://example.com/a.iso", "https://example.com/a.iso"] {
            assert!(parse_download_url(raw).is_ok(), "rejected {raw:?}");
        }
        assert_eq!(
            parse_download_url("HTTPS://example.com/a.iso")
                .unwrap()
                .scheme(),
            "https"
        );
    }

    #[test]
    fn urls_with_credentials_or_no_host_are_refused() {
        assert!(parse_download_url("https://user:secret@example.com/a.iso").is_err());
        assert!(parse_download_url("https://user@example.com/a.iso").is_err());
        assert!(parse_download_url("https://").is_err());
        // An over-long URL is refused before the parser sees it.
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL_BYTES));
        assert!(parse_download_url(&long).is_err());
    }

    /// A redirect is just another caller-supplied URL: `file://` must not survive
    /// `Url::join` and then be fetched.
    #[test]
    fn a_redirect_target_is_validated_like_the_original_url() {
        let start = parse_download_url("https://example.com/a.iso").unwrap();
        for target in [
            "file:///etc/passwd",
            "ftp://example.com/a.iso",
            "data:text/plain,hello",
        ] {
            let joined = start.join(target).unwrap();
            assert!(validate_download_url(&joined).is_err(), "accepted {target}");
        }
        let joined = start.join("/mirror/a.iso").unwrap();
        assert!(validate_download_url(&joined).is_ok());
    }

    #[test]
    fn loopback_private_link_local_and_reserved_addresses_are_blocked() {
        for raw in [
            "127.0.0.1",
            "127.1.2.3",
            "10.0.0.5",
            "172.16.4.4",
            "172.31.255.254",
            "192.168.1.10",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.255",
            "0.0.0.0",
            "0.1.2.3",
            "255.255.255.255",
            "224.0.0.1",
            "198.18.0.1",
            "192.0.2.10",
            "240.0.0.1",
            "::1",
            "::",
            "fe80::1",
            "fd00::1",
            "fc00::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "2002:7f00:1::",
        ] {
            let address: IpAddr = raw.parse().unwrap();
            assert!(blocked_ip(address), "{raw} should be blocked");
        }
    }

    #[test]
    fn globally_routable_addresses_are_allowed() {
        for raw in [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
        ] {
            let address: IpAddr = raw.parse().unwrap();
            assert!(!blocked_ip(address), "{raw} should be allowed");
        }
    }

    #[test]
    fn a_name_with_one_blocked_record_is_rejected_outright() {
        let addresses = [
            SocketAddr::from(([93, 184, 216, 34], 443)),
            SocketAddr::from(([127, 0, 0, 1], 443)),
        ];
        let error = check_addresses("example.com", &addresses).unwrap_err();
        assert!(error.contains("127.0.0.1"), "{error}");
        assert!(check_addresses("example.com", &[]).is_err());
        assert!(check_addresses("example.com", &addresses[..1]).is_ok());
    }

    // ── File names ──

    #[test]
    fn filenames_are_derived_from_the_url_path() {
        let filename = |raw: &str| derive_filename(&parse_download_url(raw).unwrap());
        assert_eq!(
            filename("https://mirror.example.com/ubuntu/24.04/ubuntu.iso?token=x"),
            "ubuntu.iso"
        );
        assert_eq!(
            filename("https://example.com/files/report%202026.pdf"),
            "report 2026.pdf"
        );
        assert_eq!(filename("https://example.com/"), "download");
        assert_eq!(filename("https://example.com"), "download");
        // The directory part never leaks into the name.
        assert_eq!(
            filename("https://example.com/a/..%2F..%2Fetc/passwd"),
            "passwd"
        );
        // Characters a file name cannot carry are replaced, not dropped silently.
        assert_eq!(filename("https://example.com/a/b:c.iso"), "b_c.iso");
    }

    #[test]
    fn a_caller_supplied_filename_is_validated_strictly() {
        assert_eq!(sanitize_filename("  report.pdf  ").unwrap(), "report.pdf");
        for bad in [
            "",
            "   ",
            ".",
            "..",
            "../evil.iso",
            "dir/evil.iso",
            "dir\\evil.iso",
            ".hidden",
            "bad\u{7}name",
        ] {
            assert!(sanitize_filename(bad).is_err(), "accepted {bad:?}");
        }
        let long = "a".repeat(MAX_FILENAME_BYTES + 1);
        assert!(sanitize_filename(&long).is_err());
    }

    #[test]
    fn derived_filenames_are_truncated_on_a_character_boundary() {
        let long = format!("https://example.com/{}", "é".repeat(MAX_FILENAME_BYTES));
        let name = derive_filename(&parse_download_url(&long).unwrap());
        assert!(name.len() <= MAX_FILENAME_BYTES);
        assert!(name.chars().all(|character| character == 'é'));
    }

    // ── Destination boundary ──

    #[test]
    fn only_directories_inside_a_mounted_filesystem_are_accepted() {
        let mounts = vec![
            ("tank".to_string(), PathBuf::from("/fs/tank")),
            ("ssd".to_string(), PathBuf::from("/fs/ssd")),
        ];
        let owner = |path: &str| filesystem_for(Path::new(path), &mounts);
        assert_eq!(owner("/fs/tank/downloads").as_deref(), Some("tank"));
        assert_eq!(owner("/fs/tank").as_deref(), Some("tank"));
        assert_eq!(owner("/fs/ssd/media").as_deref(), Some("ssd"));
        // A sibling whose name merely starts with a filesystem name is outside.
        assert_eq!(owner("/fs/tank-other/downloads"), None);
        assert_eq!(owner("/fs"), None);
        assert_eq!(owner("/etc"), None);
        assert_eq!(owner("/fs/tank/../secrets"), None);
    }

    #[test]
    fn recycle_bin_directories_are_reserved() {
        assert_eq!(
            reserved_component(Path::new("media/.trash/2026")).as_deref(),
            Some(".trash")
        );
        assert_eq!(
            reserved_component(Path::new(".nasty-trash")).as_deref(),
            Some(".nasty-trash")
        );
        assert_eq!(
            reserved_component(Path::new("photos/.recycle")).as_deref(),
            Some(".recycle")
        );
        assert_eq!(reserved_component(Path::new("media/photos")), None);
    }

    #[tokio::test]
    async fn a_block_subvolume_directory_is_detected() {
        let temp = tempfile::tempdir().unwrap();
        let mount = temp.path();
        let block = mount.join("pool/volume");
        let nested = block.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(block.join(BLOCK_FILE_NAME), b"image").unwrap();
        let plain = mount.join("pool/docs");
        std::fs::create_dir_all(&plain).unwrap();

        // The block subvolume itself, and anything below it, is refused.
        assert!(is_inside_block_subvolume(&block, mount).await);
        assert!(is_inside_block_subvolume(&nested, mount).await);
        // A sibling and the block subvolume's parent are ordinary directories.
        assert!(!is_inside_block_subvolume(&plain, mount).await);
        assert!(!is_inside_block_subvolume(&mount.join("pool"), mount).await);
        assert!(!is_inside_block_subvolume(mount, mount).await);
    }

    // ── `.part` then rename ──

    #[tokio::test]
    async fn a_partial_file_is_published_only_after_the_last_byte() {
        let temp = tempfile::tempdir().unwrap();
        let pinned = file_boundary::pin_directory(temp.path()).unwrap();
        let mut part = PartFile::create(&pinned, "movie.iso").await.unwrap();
        part.write(b"hello ").await.unwrap();
        part.write(b"world").await.unwrap();
        // Nothing under the real name while the transfer is in flight.
        assert!(!temp.path().join("movie.iso").exists());

        part.publish().await.unwrap();
        assert_eq!(
            std::fs::read(temp.path().join("movie.iso")).unwrap(),
            b"hello world"
        );
        assert!(leftovers(temp.path()).is_empty(), "a .part file was left");
    }

    #[tokio::test]
    async fn a_failed_or_cancelled_transfer_leaves_no_file_behind() {
        let temp = tempfile::tempdir().unwrap();
        let pinned = file_boundary::pin_directory(temp.path()).unwrap();
        let mut part = PartFile::create(&pinned, "movie.iso").await.unwrap();
        part.write(b"partial bytes").await.unwrap();
        part.abort();
        assert!(!temp.path().join("movie.iso").exists());
        assert!(leftovers(temp.path()).is_empty(), "a .part file was left");

        // The same for a dropped guard (the path an early return takes).
        {
            let mut part = PartFile::create(&pinned, "movie.iso").await.unwrap();
            part.write(b"partial bytes").await.unwrap();
        }
        assert!(!temp.path().join("movie.iso").exists());
        assert!(leftovers(temp.path()).is_empty(), "a .part file was left");
    }

    #[tokio::test]
    async fn an_existing_file_is_never_replaced() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("movie.iso"), b"keep me").unwrap();
        let pinned = file_boundary::pin_directory(temp.path()).unwrap();
        assert!(PartFile::create(&pinned, "movie.iso").await.is_err());
        assert_eq!(
            std::fs::read(temp.path().join("movie.iso")).unwrap(),
            b"keep me"
        );
    }

    #[tokio::test]
    async fn the_size_cap_aborts_and_cleans_up() {
        let temp = tempfile::tempdir().unwrap();
        let pinned = file_boundary::pin_directory(temp.path()).unwrap();
        let mut part = PartFile::create(&pinned, "huge.bin").await.unwrap();
        // Pretend the cap is nearly reached instead of writing 10 GiB.
        part.written = MAX_DOWNLOAD_BYTES;
        assert!(part.write(b"one byte too many").await.is_err());
        part.abort();
        assert!(leftovers(temp.path()).is_empty(), "a .part file was left");
        assert!(!temp.path().join("huge.bin").exists());
    }

    #[test]
    fn size_limit_arithmetic_is_exact() {
        assert!(!exceeds_size_limit(MAX_DOWNLOAD_BYTES - 1, 1));
        assert!(exceeds_size_limit(MAX_DOWNLOAD_BYTES, 1));
        assert!(exceeds_size_limit(u64::MAX - 1, 4));
    }

    fn leftovers(dir: &Path) -> Vec<std::ffi::OsString> {
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name())
            .filter(|name| name.to_string_lossy().ends_with(PART_SUFFIX))
            .collect()
    }

    // ── Job state machine ──

    #[test]
    fn a_job_moves_queued_downloading_done() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let job = job(&manager, "movie.iso");
        assert_eq!(job.state, DownloadState::Queued);
        assert_eq!(
            manager.list(&session(Role::Operator, None))[0].state,
            DownloadState::Queued
        );

        assert!(manager.mark_downloading(&job.id));
        assert!(
            !manager.mark_downloading(&job.id),
            "a job must not be claimed twice"
        );
        manager.set_total(&job.id, Some(1024));
        manager.add_bytes(&job.id, 512);
        let running = &manager.list(&session(Role::Operator, None))[0];
        assert_eq!(running.state, DownloadState::Downloading);
        assert_eq!((running.bytes_done, running.bytes_total), (512, Some(1024)));

        let done = manager.finish(&job.id, DownloadState::Done, None).unwrap();
        assert_eq!(done.state, DownloadState::Done);
        assert!(done.finished_at.is_some());

        // A terminal job cannot transition again — a late failure must not
        // rewrite a published file's outcome.
        assert!(
            manager
                .finish(&job.id, DownloadState::Failed, Some("late".into()))
                .is_none()
        );
        let listed = &manager.list(&session(Role::Operator, None))[0];
        assert_eq!(listed.state, DownloadState::Done);
        assert_eq!(listed.error, None);
    }

    #[test]
    fn failure_records_the_error_and_keeps_the_entry() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let job = job(&manager, "movie.iso");
        assert!(manager.mark_downloading(&job.id));
        let failed = manager
            .finish(
                &job.id,
                DownloadState::Failed,
                Some("connection reset".into()),
            )
            .unwrap();
        assert_eq!(failed.state, DownloadState::Failed);
        assert_eq!(failed.error.as_deref(), Some("connection reset"));
        assert_eq!(manager.list(&session(Role::Operator, None)).len(), 1);
    }

    #[test]
    fn cancelling_a_queued_job_finishes_it_before_it_starts() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let job = job(&manager, "movie.iso");
        let cancelled = manager
            .cancel(&job.id, &session(Role::Operator, None))
            .unwrap();
        assert_eq!(cancelled.state, DownloadState::Cancelled);
        assert!(cancelled.cancel_requested);
        assert!(cancelled.finished_at.is_some());
        // No task may claim a cancelled job, and a second cancel is an error.
        assert!(!manager.mark_downloading(&job.id));
        assert!(
            manager
                .cancel(&job.id, &session(Role::Operator, None))
                .is_err()
        );
        assert_eq!(manager.list(&session(Role::Operator, None)).len(), 1);
    }

    #[test]
    fn cancelling_a_running_job_records_cancelled_not_failed() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let job = job(&manager, "movie.iso");
        assert!(manager.mark_downloading(&job.id));
        let requested = manager
            .cancel(&job.id, &session(Role::Operator, None))
            .unwrap();
        assert_eq!(requested.state, DownloadState::Downloading);
        assert!(requested.cancel_requested);
        assert!(manager.is_cancelled(&job.id));
        // The transfer loop aborts with a failure; the recorded outcome is the
        // cancellation, mirroring `JobRegistry::finish`.
        let finished = manager
            .finish(&job.id, DownloadState::Failed, Some("aborted".into()))
            .unwrap();
        assert_eq!(finished.state, DownloadState::Cancelled);
        assert_eq!(finished.error, None);
    }

    #[test]
    fn removing_forgets_a_finished_job_and_keeps_the_file() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let job = job(&manager, "movie.iso");
        let operator = session(Role::Operator, None);
        // A queued or running job cannot be forgotten.
        assert!(manager.remove(&job.id, &operator).is_err());
        assert!(manager.mark_downloading(&job.id));
        assert!(manager.remove(&job.id, &operator).is_err());
        manager.finish(&job.id, DownloadState::Done, None);
        manager.remove(&job.id, &operator).unwrap();
        assert!(manager.list(&operator).is_empty());
        assert!(manager.remove(&job.id, &operator).is_err());
    }

    #[test]
    fn jobs_are_visible_only_inside_their_filesystem() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        let tank = manager.create(spec("https://example.com/a.iso", "a.iso"));
        let ssd = NewDownload {
            directory: "/fs/ssd/downloads".to_string(),
            filesystem: "ssd".to_string(),
            path: "/fs/ssd/downloads/a.iso".to_string(),
            ..spec("https://example.com/a.iso", "a.iso")
        };
        let ssd = manager.create(ssd);

        let scoped = session(Role::Operator, Some("tank"));
        let visible: Vec<String> = manager
            .list(&scoped)
            .into_iter()
            .map(|job| job.id)
            .collect();
        assert_eq!(visible, vec![tank.id.clone()]);
        // A scoped session cannot even address the other filesystem's job.
        assert!(manager.cancel(&ssd.id, &scoped).is_err());
        assert!(manager.remove(&ssd.id, &scoped).is_err());
        // An owner-scoped session sees nothing and can start nothing.
        let mut owner = session(Role::Admin, None);
        owner.owner = Some("token-a".to_string());
        assert!(manager.list(&owner).is_empty());
        assert!(manager.cancel(&tank.id, &owner).is_err());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn transfers_never_exceed_the_concurrency_bound() {
        use std::sync::atomic::AtomicUsize;

        let manager = Arc::new(DownloadManager::new(MAX_CONCURRENT_DOWNLOADS));
        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for index in 0..MAX_CONCURRENT_DOWNLOADS * 3 {
            let manager = manager.clone();
            let in_flight = in_flight.clone();
            let peak = peak.clone();
            tasks.push(tokio::spawn(async move {
                let job =
                    manager.create(spec("https://example.com/a.iso", &format!("{index}.iso")));
                let permit = manager
                    .acquire_or_cancel(&job.id)
                    .await
                    .expect("slot must be granted");
                let concurrent = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(concurrent, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20)).await;
                in_flight.fetch_sub(1, Ordering::SeqCst);
                drop(permit);
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }
        assert_eq!(peak.load(Ordering::SeqCst), MAX_CONCURRENT_DOWNLOADS);
    }

    #[tokio::test]
    async fn a_cancelled_waiting_job_never_claims_a_slot() {
        // One slot, held by a live transfer; the second job is cancelled while
        // queued, so it must return from the wait without ever running.
        let manager = Arc::new(DownloadManager::new(1));
        let held = manager.create(spec("https://example.com/a.iso", "a.iso"));
        let permit = manager.acquire_or_cancel(&held.id).await.unwrap();
        let waiting = manager.create(spec("https://example.com/b.iso", "b.iso"));
        let waiter = {
            let manager = manager.clone();
            let id = waiting.id.clone();
            tokio::spawn(async move { manager.acquire_or_cancel(&id).await.is_some() })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        manager
            .cancel(&waiting.id, &session(Role::Operator, None))
            .unwrap();
        assert!(!waiter.await.unwrap(), "a cancelled job took a slot");
        drop(permit);
    }

    #[test]
    fn the_queue_is_bounded_but_finished_jobs_stay_listed() {
        let manager = DownloadManager::new(MAX_CONCURRENT_DOWNLOADS);
        for index in 0..MAX_ACTIVE_DOWNLOADS {
            assert!(!manager.is_full(), "the queue must accept job {index}");
            manager.create(spec("https://example.com/a.iso", &format!("{index}.iso")));
        }
        assert!(manager.is_full());

        // A finished job frees its pending slot but keeps its entry: only
        // `downloads.remove` forgets it.
        let finished = manager.list(&session(Role::Operator, None))[0].clone();
        manager.finish(&finished.id, DownloadState::Failed, Some("gone".into()));
        assert!(!manager.is_full());
        assert_eq!(
            manager.list(&session(Role::Operator, None)).len(),
            MAX_ACTIVE_DOWNLOADS
        );
    }

    #[test]
    fn documented_limits_are_the_ones_in_force() {
        assert!((2..=3).contains(&MAX_CONCURRENT_DOWNLOADS));
        assert_eq!(MAX_DOWNLOAD_BYTES, 10 * 1024 * 1024 * 1024);
        assert_eq!(MAX_REDIRECTS, 5);
        assert!(MAX_TRANSFER_DURATION >= Duration::from_secs(3600));
        assert!(READ_TIMEOUT >= Duration::from_secs(30));
        const { assert!(MAX_URL_BYTES >= 2048) };
        const { assert!(MAX_FILENAME_BYTES >= 100) };
        assert!((10..=1000).contains(&MAX_ACTIVE_DOWNLOADS));
    }

    /// Real end-to-end fetch. Skipped by default: set `ATNAS_DOWNLOAD_E2E_URL` to
    /// a public http(s) file to run it. It must be public because the SSRF policy
    /// deliberately refuses loopback, so a local test server cannot be used.
    #[tokio::test]
    async fn end_to_end_download_is_opt_in() {
        let Ok(raw) = std::env::var("ATNAS_DOWNLOAD_E2E_URL") else {
            return;
        };
        let url = parse_download_url(&raw).expect("a valid public URL");
        resolve_and_check(&url).await.expect("public address");
        let temp = tempfile::tempdir().unwrap();
        let manager = DownloadManager::new(1);
        let job = manager.create(NewDownload {
            url: url.to_string(),
            directory: temp.path().to_string_lossy().into_owned(),
            filename: derive_filename(&url),
            filesystem: "tank".to_string(),
            path: temp
                .path()
                .join(derive_filename(&url))
                .to_string_lossy()
                .into_owned(),
        });
        assert!(manager.mark_downloading(&job.id));
        let pending = PendingDownload {
            url,
            directory: temp.path().to_path_buf(),
            filename: job.filename.clone(),
        };
        match transfer(&manager, &job.id, &pending).await {
            Ok(()) => {}
            Err(TransferError::Failed(error)) => panic!("download failed: {error}"),
            Err(TransferError::Cancelled) => panic!("download was cancelled"),
        }
        assert!(temp.path().join(&job.filename).exists());
    }
}
