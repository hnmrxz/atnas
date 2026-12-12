//! POSIX permission inspection and change planning for the Files API.
//!
//! Three things live here:
//!
//!  - the mode model: a [`ModeSpec`] (the structured object the chmod endpoint
//!    accepts), its octal rendering, and its `ls`-style symbolic rendering,
//!    plus the reverse parsers. The parsers are the tested inverse of the two
//!    renderings; the wire shape for a change is deliberately the structured
//!    object: an octal string can express nonsensical or ambiguous input
//!    (`"644"` vs `"0644"` vs `"00644"`, `"888"`, a trailing newline) while
//!    every structured object maps to exactly one mode.
//!  - the refusal rules. Permissions are a security boundary, so the checks are
//!    pure functions over facts the handler resolved (is it a symlink, a
//!    storage root, inside the trash, …) instead of being interleaved with the
//!    syscalls. That keeps them exhaustively testable.
//!  - the descriptor-relative walk and mutation used for recursion. A symlink
//!    is never followed: the target is opened relative to its pinned parent
//!    with `O_PATH | O_NOFOLLOW`, the type is read from that descriptor, and
//!    only then is the descriptor reopened for `fchmod`/`fchown`. A symlink
//!    swapped in mid-operation therefore cannot redirect a chmod onto its
//!    target.
//!
//! The engine runs as root, so "the caller may change this" is not a POSIX
//! access question — it is the session's role and scope (enforced by the HTTP
//! handler) plus the protected-path rules below.

#[cfg(target_os = "linux")]
use std::ffi::CString;
use std::ffi::OsStr;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Permission bits, including setuid/setgid/sticky.
pub const MODE_MASK: u32 = 0o7777;

/// Most entries one recursive preview or change may touch. Mirrors the search
/// walk's hard limit: an HTTP request must answer on a huge tree instead of
/// walking it forever.
pub const MAX_RECURSIVE_ENTRIES: u64 = 50_000;

/// Deepest directory level a recursive walk descends below the target.
pub const MAX_RECURSIVE_DEPTH: usize = 32;

// ── Mode model ──────────────────────────────────────────────────────────────

/// The read/write/execute bits of one of the owner, group and other classes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionBits {
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub write: bool,
    #[serde(default)]
    pub execute: bool,
}

impl PermissionBits {
    /// The three bits as they sit in a POSIX mode (`0400`-style).
    pub fn to_bits(self) -> u32 {
        (u32::from(self.read) << 2) | (u32::from(self.write) << 1) | u32::from(self.execute)
    }

    /// Decode the low three bits of a `0400`-style value.
    ///
    /// Used by [`ModeSpec::from_mode`] and the round-trip tests; the handlers
    /// always start from a request body, so this direction is test-facing.
    #[allow(dead_code)]
    pub fn from_bits(bits: u32) -> Self {
        Self {
            read: bits & 0o4 != 0,
            write: bits & 0o2 != 0,
            execute: bits & 0o1 != 0,
        }
    }
}

/// A complete POSIX mode as the chmod endpoint accepts it.
///
/// All three classes are required, so a request cannot accidentally mean
/// "owner only" by omitting the rest. The special bits are flags because they
/// do not belong to any one class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeSpec {
    pub owner: PermissionBits,
    pub group: PermissionBits,
    pub other: PermissionBits,
    #[serde(default)]
    pub setuid: bool,
    #[serde(default)]
    pub setgid: bool,
    #[serde(default)]
    pub sticky: bool,
}

impl ModeSpec {
    /// Render as a `0o7777`-masked mode word.
    pub fn to_mode(self) -> u32 {
        (self.owner.to_bits() << 6)
            | (self.group.to_bits() << 3)
            | self.other.to_bits()
            | (u32::from(self.setuid) << 11)
            | (u32::from(self.setgid) << 10)
            | (u32::from(self.sticky) << 9)
    }

    /// Decode a mode word; anything above `0o7777` is ignored.
    ///
    /// The reverse direction of [`Self::to_mode`]. The handlers only ever build
    /// a [`ModeSpec`] from a request body, so this is the tested inverse the
    /// mode contract needs rather than a handler path.
    #[allow(dead_code)]
    pub fn from_mode(mode: u32) -> Self {
        let mode = mode & MODE_MASK;
        Self {
            owner: PermissionBits::from_bits((mode >> 6) & 0o7),
            group: PermissionBits::from_bits((mode >> 3) & 0o7),
            other: PermissionBits::from_bits(mode & 0o7),
            setuid: mode & 0o4000 != 0,
            setgid: mode & 0o2000 != 0,
            sticky: mode & 0o1000 != 0,
        }
    }
}

/// What kind of directory entry a mode is being rendered for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Directory,
    Symlink,
}

impl EntryKind {
    fn type_char(self) -> char {
        match self {
            Self::File => '-',
            Self::Directory => 'd',
            Self::Symlink => 'l',
        }
    }
}

/// Four-digit octal, always: `0644`, `4755`, `1777`.
///
/// A fixed width removes the `"644"`/`"0644"` ambiguity, and the special-bit
/// position is where every `ls`/`chmod` reader already looks for it.
pub fn format_octal(mode: u32) -> String {
    format!("{:04o}", mode & MODE_MASK)
}

/// `-rw-r--r--`, `drwxrwxrwt`, `-rwsr-xr-x`, `-rw-r-Sr--`.
///
/// The setuid/setgid/sticky bit replaces the class's execute character with
/// `s`/`t` when execute is also set and the upper-case `S`/`T` when it is not,
/// exactly as `ls -l` renders it.
pub fn format_symbolic(mode: u32, kind: EntryKind) -> String {
    let mode = mode & MODE_MASK;
    let mut out = String::with_capacity(10);
    out.push(kind.type_char());
    push_triplet(
        &mut out,
        mode & 0o400 != 0,
        mode & 0o200 != 0,
        mode & 0o100 != 0,
        if mode & 0o4000 != 0 { Some('s') } else { None },
    );
    push_triplet(
        &mut out,
        mode & 0o040 != 0,
        mode & 0o020 != 0,
        mode & 0o010 != 0,
        if mode & 0o2000 != 0 { Some('s') } else { None },
    );
    push_triplet(
        &mut out,
        mode & 0o4 != 0,
        mode & 0o2 != 0,
        mode & 0o1 != 0,
        if mode & 0o1000 != 0 { Some('t') } else { None },
    );
    out
}

fn push_triplet(out: &mut String, read: bool, write: bool, execute: bool, special: Option<char>) {
    out.push(if read { 'r' } else { '-' });
    out.push(if write { 'w' } else { '-' });
    match special {
        Some(flag) => out.push(if execute {
            flag
        } else if flag == 't' {
            'T'
        } else {
            'S'
        }),
        None => out.push(if execute { 'x' } else { '-' }),
    }
}

/// Why a mode string could not be parsed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeParseError {
    /// Not the 3/4 octal digits or 10 symbolic characters the format uses.
    Length,
    /// The leading character is not `-`, `d` or `l`.
    Kind,
    /// A character is not one of the bits allowed in that position.
    Character,
    /// The octal value is out of range.
    Range,
}

/// Parse `"644"` or `"0644"` (three or four octal digits, no sign, no prefix).
///
/// The wire shape for a change is the structured [`ModeSpec`]; this parser is
/// the inverse of [`format_octal`] and exists so both spellings used by
/// operators and by `ls -l` can be round-trip tested against the same model.
#[allow(dead_code)]
pub fn parse_octal(text: &str) -> Result<u32, ModeParseError> {
    if !(3..=4).contains(&text.len()) {
        return Err(ModeParseError::Length);
    }
    if !text.bytes().all(|byte| (b'0'..=b'7').contains(&byte)) {
        return Err(ModeParseError::Character);
    }
    let value = u32::from_str_radix(text, 8).map_err(|_| ModeParseError::Range)?;
    if value > MODE_MASK {
        return Err(ModeParseError::Range);
    }
    Ok(value)
}

/// Parse the ten-character form [`format_symbolic`] produces.
///
/// Like [`parse_octal`], this is the tested inverse of the rendering, not a
/// handler input path.
#[allow(dead_code)]
pub fn parse_symbolic(text: &str) -> Result<u32, ModeParseError> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() != 10 {
        return Err(ModeParseError::Length);
    }
    let mut mode = 0u32;
    let mut specials = 0u32;

    // Each class is read/write then an execute slot that may carry the
    // setuid (user), setgid (group) or sticky (other) bit instead.
    for (class, (read_bit, write_bit, exec_bit, special_bit)) in [
        (0o400, 0o200, 0o100, 0o4000),
        (0o040, 0o020, 0o010, 0o2000),
        (0o004, 0o002, 0o001, 0o1000),
    ]
    .into_iter()
    .enumerate()
    {
        let base = 1 + class * 3;
        match chars[base] {
            'r' => mode |= read_bit,
            '-' => {}
            _ => return Err(ModeParseError::Character),
        }
        match chars[base + 1] {
            'w' => mode |= write_bit,
            '-' => {}
            _ => return Err(ModeParseError::Character),
        }
        let (lower, upper) = match class {
            0 => ('s', 'S'),
            1 => ('s', 'S'),
            _ => ('t', 'T'),
        };
        match chars[base + 2] {
            'x' => mode |= exec_bit,
            '-' => {}
            flag if flag == lower => {
                mode |= exec_bit;
                specials |= special_bit;
            }
            flag if flag == upper => {
                specials |= special_bit;
            }
            _ => return Err(ModeParseError::Character),
        }
    }
    if !matches!(chars[0], '-' | 'd' | 'l') {
        return Err(ModeParseError::Kind);
    }
    Ok(mode | specials)
}

// ── Protected paths ─────────────────────────────────────────────────────────

/// `/var/lib/atnas` holds the engine's own state (auth tokens, settings,
/// backups of them). It is not under `/fs`, so the Files API cannot reach it,
/// but the rule is stated here so a future caller with a different root cannot
/// make it other-writable.
pub const ENGINE_STATE_ROOT: &str = "/var/lib/atnas";

/// True for the engine's state tree and anything inside it.
pub fn is_engine_state_path(path: &Path) -> bool {
    path.starts_with(ENGINE_STATE_ROOT)
}

/// A refusal with a stable code the WebUI translates.
///
/// The code is part of the API surface: `file-permissions.ts` maps it to a
/// catalogue key, so the dialog never has to show an English sentence the
/// engine produced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// `uid` and `gid` were both omitted.
    ChownNeedsId,
    /// A recursive change whose target is not a directory.
    RecursiveNotDirectory,
    /// Only regular files and directories have a mode this API may change.
    UnsupportedType,
    /// A symbolic link: its target is never followed and the link itself has
    /// no mode to change on Linux.
    Symlink,
    /// The recycle bin is engine-managed.
    Trash,
    /// `/var/lib/atnas`.
    EngineState,
    /// Inside a block subvolume (`vol.img`): managed on the Subvolumes page.
    BlockSubvolume,
    /// A filesystem or subvolume root.
    StorageRoot,
    /// `0777` on a directory the engine manages.
    ManagedDirectory0777,
    /// A recursive change whose tree contains another subvolume root.
    SubvolumeInside,
    /// The subvolume list could not be read, so a recursive change cannot
    /// prove it would not cross into one.
    SubvolumesUnavailable,
    /// Setuid/setgid on a file was requested without `allow_special`.
    SetuidRequiresFlag,
    /// The change would clear a directory's sticky bit.
    ClearingSticky,
    /// The walk hit its entry/depth bound; nothing was changed.
    TooLarge,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::ChownNeedsId => "chown_needs_id",
            Self::RecursiveNotDirectory => "recursive_not_directory",
            Self::UnsupportedType => "unsupported_type",
            Self::Symlink => "symlink",
            Self::Trash => "trash",
            Self::EngineState => "engine_state",
            Self::BlockSubvolume => "block_subvolume",
            Self::StorageRoot => "storage_root",
            Self::ManagedDirectory0777 => "managed_dir_0777",
            Self::SubvolumeInside => "subvolume_inside",
            Self::SubvolumesUnavailable => "subvolumes_unavailable",
            Self::SetuidRequiresFlag => "setuid_requires_flag",
            Self::ClearingSticky => "clearing_sticky",
            Self::TooLarge => "too_large",
        }
    }

    /// The English diagnostic. The WebUI prefers [`Self::code`] for display;
    /// this text is for logs and API consumers.
    pub fn message(self) -> &'static str {
        match self {
            Self::ChownNeedsId => "uid, gid or both are required",
            Self::RecursiveNotDirectory => "A recursive change needs a directory",
            Self::UnsupportedType => "Only regular files and directories are supported",
            Self::Symlink => "Symbolic links are not followed",
            Self::Trash => "The recycle bin is managed by the engine",
            Self::EngineState => "This is engine state and cannot be changed here",
            Self::BlockSubvolume => {
                "Cannot change block subvolume contents — manage via the Subvolumes page"
            }
            Self::StorageRoot => {
                "Cannot change ownership of filesystem or subvolume roots — use the Subvolumes page"
            }
            Self::ManagedDirectory0777 => "Mode 0777 is not allowed on an engine-managed directory",
            Self::SubvolumeInside => {
                "The folder contains a subvolume root — change it on the Subvolumes page"
            }
            Self::SubvolumesUnavailable => "Cannot verify the subvolume layout; try again",
            Self::SetuidRequiresFlag => {
                "Setting setuid/setgid on a file requires the explicit special-bits flag"
            }
            Self::ClearingSticky => "The sticky bit of a directory cannot be cleared here",
            Self::TooLarge => "Too many entries to change in one request",
        }
    }
}

/// The facts the handler resolved about the target, before any change.
#[derive(Debug, Clone, Default)]
pub struct TargetFacts {
    pub is_dir: bool,
    pub is_symlink: bool,
    /// Current permission bits (`st_mode & 0o7777`).
    pub mode: u32,
    pub is_storage_root: bool,
    pub inside_block_subvolume: bool,
    pub in_trash: bool,
    pub in_engine_state: bool,
}

/// What a recursive walk found, including the facts the refusal rules need.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TreeFacts {
    /// Entries the change would apply to: the target plus every regular file
    /// and directory below it. Symlinks and special files are not counted.
    pub entries: u64,
    pub files: u64,
    pub dirs: u64,
    pub skipped_symlinks: u64,
    /// Directories (including the target) that currently carry the sticky bit.
    pub sticky_dirs: u64,
    /// Subvolume roots below the target. Changing them belongs to the
    /// Subvolumes page, so a recursive change that would reach one is refused.
    pub subvolume_roots: u64,
    /// The walk stopped at its entry or depth bound.
    pub too_large: bool,
}

/// Checks that apply to every change (chmod and chown).
pub fn check_target(facts: &TargetFacts) -> Result<(), Refusal> {
    if facts.is_symlink {
        return Err(Refusal::Symlink);
    }
    if facts.in_engine_state {
        return Err(Refusal::EngineState);
    }
    if facts.in_trash {
        return Err(Refusal::Trash);
    }
    if facts.inside_block_subvolume {
        return Err(Refusal::BlockSubvolume);
    }
    Ok(())
}

/// Refusals for one chmod request, before anything is touched.
///
/// `allow_special` is the separate explicit flag the API requires for
/// setuid/setgid on a file: those bits make a binary run with another
/// identity, and a mode editor is not the place to create that by accident.
pub fn check_chmod(
    facts: &TargetFacts,
    mode: u32,
    recursive: bool,
    allow_special: bool,
) -> Result<(), Refusal> {
    check_target(facts)?;
    if facts.is_storage_root && mode & MODE_MASK == 0o777 {
        return Err(Refusal::ManagedDirectory0777);
    }
    if recursive && !facts.is_dir {
        return Err(Refusal::RecursiveNotDirectory);
    }
    if facts.is_dir && facts.mode & 0o1000 != 0 && mode & 0o1000 == 0 {
        return Err(Refusal::ClearingSticky);
    }
    if !recursive && !facts.is_dir && mode & 0o6000 != 0 && !allow_special {
        return Err(Refusal::SetuidRequiresFlag);
    }
    Ok(())
}

/// Refusals that need the recursive walk's result.
pub fn check_chmod_tree(tree: &TreeFacts, mode: u32, allow_special: bool) -> Result<(), Refusal> {
    if tree.too_large {
        return Err(Refusal::TooLarge);
    }
    if tree.subvolume_roots > 0 {
        return Err(Refusal::SubvolumeInside);
    }
    if tree.sticky_dirs > 0 && mode & 0o1000 == 0 {
        return Err(Refusal::ClearingSticky);
    }
    if tree.files > 0 && mode & 0o6000 != 0 && !allow_special {
        return Err(Refusal::SetuidRequiresFlag);
    }
    Ok(())
}

/// Refusals for one chown request. Changing ownership is root-equivalent, so
/// the role gate is the handler's job; this is the path rule.
///
/// Storage roots are refused outright: they are the mount/subvolume roots the
/// Subvolumes page creates with a mode the sharing layer depends on, and
/// handing one to another uid silently changes who may read every share on it.
pub fn check_chown(facts: &TargetFacts, recursive: bool) -> Result<(), Refusal> {
    check_target(facts)?;
    if facts.is_storage_root {
        return Err(Refusal::StorageRoot);
    }
    if recursive && !facts.is_dir {
        return Err(Refusal::RecursiveNotDirectory);
    }
    Ok(())
}

/// Recursive chown refusals that need the walk's result.
pub fn check_chown_tree(tree: &TreeFacts) -> Result<(), Refusal> {
    if tree.too_large {
        return Err(Refusal::TooLarge);
    }
    if tree.subvolume_roots > 0 {
        return Err(Refusal::SubvolumeInside);
    }
    Ok(())
}

/// Why the WebUI should refuse to open an editable dialog for this path, or
/// `None` when a change is allowed.
pub fn chmod_denial(facts: &TargetFacts) -> Option<Refusal> {
    if facts.is_symlink {
        return Some(Refusal::Symlink);
    }
    if facts.in_engine_state {
        return Some(Refusal::EngineState);
    }
    if facts.in_trash {
        return Some(Refusal::Trash);
    }
    if facts.inside_block_subvolume {
        return Some(Refusal::BlockSubvolume);
    }
    None
}

/// As [`chmod_denial`], plus the storage-root rule chown has and chmod does
/// not (chmod may still tighten a root's mode; chown may not hand it away).
pub fn chown_denial(facts: &TargetFacts) -> Option<Refusal> {
    chmod_denial(facts).or_else(|| facts.is_storage_root.then_some(Refusal::StorageRoot))
}

// ── uid/gid names ───────────────────────────────────────────────────────────

/// Which NSS database to ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdKind {
    User,
    Group,
}

impl IdKind {
    fn database(self) -> &'static str {
        match self {
            Self::User => "passwd",
            Self::Group => "group",
        }
    }
}

/// Resolve a uid/gid to its name through `getent`, so NSS (LDAP/AD on a
/// domain-joined NAS) answers the same way `ls -l` would. `None` means "no
/// name", which the UI renders as `#<id>`.
pub async fn resolve_name(kind: IdKind, id: u32) -> Option<String> {
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::process::Command::new("getent")
            .arg(kind.database())
            .arg(id.to_string())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_getent_name(&String::from_utf8_lossy(&output.stdout), id)
}

/// Extract the name from a `getent passwd|group <id>` line.
///
/// `getent` may also answer a numeric query with a *different* record (for
/// example `getent passwd 0` is root's line, but `getent passwd 999` can fall
/// through to a username lookup). The id field is checked, not assumed.
pub fn parse_getent_name(output: &str, expected_id: u32) -> Option<String> {
    let line = output.lines().next()?;
    let mut fields = line.split(':');
    let name = fields.next()?;
    let _password = fields.next()?;
    let id: u32 = fields.next()?.parse().ok()?;
    (id == expected_id && !name.is_empty()).then(|| name.to_string())
}

// ── Descriptor-relative mutation ────────────────────────────────────────────

/// A file or directory opened without following a symlink.
#[derive(Debug)]
struct OpenedNode {
    handle: File,
    kind: EntryKind,
    mode: u32,
    /// The pathname this node was opened from. Only the non-Linux fallback
    /// needs it to list a directory; the Linux walk is descriptor-relative.
    #[cfg(not(target_os = "linux"))]
    path: std::path::PathBuf,
}

/// Open `path` itself without following a symlink in any component.
///
/// The parent is pinned first (the same helper the upload path uses), so only
/// the leaf is looked up relative to a stable directory descriptor. The leaf is
/// opened `O_PATH | O_NOFOLLOW`, which opens a symlink as a symlink instead of
/// its target; the type is then read from that descriptor.
fn open_target(path: &Path) -> Result<OpenedNode, PermError> {
    let (_parent, pinned) = crate::file_boundary::pin_parent(path).map_err(PermError::Io)?;
    open_path(&pinned)
}

fn open_path(path: &Path) -> Result<OpenedNode, PermError> {
    #[cfg(target_os = "linux")]
    let handle = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(map_open_error)?;
    #[cfg(not(target_os = "linux"))]
    let handle = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(map_open_error)?;

    let metadata = handle.metadata().map_err(PermError::Io)?;
    let kind = if metadata.file_type().is_symlink() {
        EntryKind::Symlink
    } else if metadata.is_dir() {
        EntryKind::Directory
    } else if metadata.is_file() {
        EntryKind::File
    } else {
        return Err(PermError::Refusal(Refusal::UnsupportedType));
    };
    Ok(OpenedNode {
        mode: metadata.permissions().mode() & MODE_MASK,
        handle,
        kind,
        #[cfg(not(target_os = "linux"))]
        path: path.to_path_buf(),
    })
}

fn map_open_error(error: io::Error) -> PermError {
    if error.raw_os_error() == Some(libc::ELOOP) {
        PermError::Refusal(Refusal::Symlink)
    } else {
        PermError::Io(error)
    }
}

/// Reopen an `O_PATH` descriptor for the change syscalls.
///
/// `fchmod`/`fchown` need a real descriptor, and `O_PATH` descriptors do not
/// accept them. Reopening through `/proc/self/fd` keeps the identity that was
/// inspected above instead of resolving the pathname again.
#[cfg(target_os = "linux")]
fn reopen(node: &OpenedNode) -> Result<File, PermError> {
    use std::os::fd::AsRawFd;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(format!("/proc/self/fd/{}", node.handle.as_raw_fd()))
        .map_err(PermError::Io)
}

/// Change the mode of one entry, never following a symlink.
pub fn chmod_one(path: &Path, mode: u32) -> Result<(), PermError> {
    let node = open_target(path)?;
    chmod_node(&node, mode)
}

fn chmod_node(node: &OpenedNode, mode: u32) -> Result<(), PermError> {
    if node.kind == EntryKind::Symlink {
        return Err(PermError::Refusal(Refusal::Symlink));
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        reopen(node)?
            .set_permissions(std::fs::Permissions::from_mode(mode & MODE_MASK))
            .map_err(PermError::Io)
    }
    #[cfg(not(target_os = "linux"))]
    {
        node.handle
            .set_permissions(std::fs::Permissions::from_mode(mode & MODE_MASK))
            .map_err(PermError::Io)
    }
}

/// Change the owner and/or group of one entry, never following a symlink.
/// `None` leaves that side unchanged (`-1` to the kernel).
pub fn chown_one(path: &Path, uid: Option<u32>, gid: Option<u32>) -> Result<(), PermError> {
    let node = open_target(path)?;
    chown_node(&node, uid, gid)
}

fn chown_node(node: &OpenedNode, uid: Option<u32>, gid: Option<u32>) -> Result<(), PermError> {
    if node.kind == EntryKind::Symlink {
        return Err(PermError::Refusal(Refusal::Symlink));
    }
    #[cfg(target_os = "linux")]
    let target = reopen(node)?;
    #[cfg(not(target_os = "linux"))]
    let target = &node.handle;
    #[cfg(target_os = "linux")]
    let raw = {
        use std::os::fd::AsRawFd;
        target.as_raw_fd()
    };
    #[cfg(not(target_os = "linux"))]
    let raw = {
        use std::os::fd::AsRawFd;
        target.as_raw_fd()
    };
    let uid = uid.unwrap_or(u32::MAX);
    let gid = gid.unwrap_or(u32::MAX);
    // SAFETY: `raw` is an open descriptor and fchown is async-signal-safe.
    let result = unsafe { libc::fchown(raw, uid, gid) };
    if result == 0 {
        Ok(())
    } else {
        Err(PermError::Io(io::Error::last_os_error()))
    }
}

// ── Recursive walk ──────────────────────────────────────────────────────────

/// Bounds for one recursive walk. The defaults are the constants above; the
/// tests shrink them to exercise the stop conditions.
#[derive(Debug, Clone, Copy)]
pub struct WalkLimits {
    pub max_entries: u64,
    pub max_depth: usize,
}

impl Default for WalkLimits {
    fn default() -> Self {
        Self {
            max_entries: MAX_RECURSIVE_ENTRIES,
            max_depth: MAX_RECURSIVE_DEPTH,
        }
    }
}

/// What one recursive change did. `failures` holds at most a handful of
/// `path: error` strings; the count is what the UI reports.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ApplyReport {
    pub changed: u64,
    pub failed: u64,
    pub skipped_symlinks: u64,
    pub failures: Vec<String>,
    pub too_large: bool,
}

/// Count what a recursive change would touch, without changing anything.
///
/// Symlinks and special files are skipped and never followed; a recycle bin
/// directory is skipped entirely (it is engine-managed, not user content);
/// a descendant subvolume root is counted so the caller can refuse the whole
/// change instead of rewriting a subvolume the Subvolumes page owns.
pub fn inspect_tree(
    root: &Path,
    limits: WalkLimits,
    subvolume_paths: &[String],
) -> Result<TreeFacts, PermError> {
    let node = open_target(root)?;
    if node.kind != EntryKind::Directory {
        return Err(PermError::Refusal(Refusal::RecursiveNotDirectory));
    }
    let mut facts = TreeFacts {
        entries: 1,
        dirs: 1,
        sticky_dirs: if node.mode & 0o1000 != 0 { 1 } else { 0 },
        ..TreeFacts::default()
    };
    let mut budget = limits;
    walk_dir(&node, root, 0, &mut budget, subvolume_paths, &mut facts)?;
    Ok(facts)
}

fn walk_dir(
    dir: &OpenedNode,
    absolute: &Path,
    depth: usize,
    limits: &mut WalkLimits,
    subvolume_paths: &[String],
    facts: &mut TreeFacts,
) -> Result<(), PermError> {
    if facts.too_large {
        return Ok(());
    }
    let entries = read_names(dir)?;
    for name in entries {
        if name == crate::file_trash::TRASH_DIR_NAME {
            continue;
        }
        if facts.entries >= limits.max_entries {
            facts.too_large = true;
            return Ok(());
        }
        let child_path = absolute.join(&name);
        let child = match open_entry(dir, &name) {
            Ok(child) => child,
            Err(PermError::Refusal(Refusal::Symlink)) => {
                facts.skipped_symlinks += 1;
                continue;
            }
            Err(PermError::Refusal(Refusal::UnsupportedType)) => continue,
            Err(error) => return Err(error),
        };
        match child.kind {
            EntryKind::Symlink => facts.skipped_symlinks += 1,
            EntryKind::File => {
                facts.entries += 1;
                facts.files += 1;
            }
            EntryKind::Directory => {
                facts.entries += 1;
                facts.dirs += 1;
                if child.mode & 0o1000 != 0 {
                    facts.sticky_dirs += 1;
                }
                if subvolume_paths
                    .iter()
                    .any(|known| Path::new(known) == child_path)
                {
                    facts.subvolume_roots += 1;
                }
                if depth + 1 >= limits.max_depth {
                    facts.too_large = true;
                    return Ok(());
                }
                walk_dir(
                    &child,
                    &child_path,
                    depth + 1,
                    limits,
                    subvolume_paths,
                    facts,
                )?;
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn read_names(dir: &OpenedNode) -> Result<Vec<std::ffi::OsString>, PermError> {
    use std::os::fd::AsRawFd;
    let mut names = Vec::new();
    for entry in std::fs::read_dir(format!("/proc/self/fd/{}", dir.handle.as_raw_fd()))
        .map_err(PermError::Io)?
    {
        names.push(entry.map_err(PermError::Io)?.file_name());
    }
    Ok(names)
}

#[cfg(not(target_os = "linux"))]
fn read_names(dir: &OpenedNode) -> Result<Vec<std::ffi::OsString>, PermError> {
    // Dev-only fallback: the engine ships on Linux, where the descriptor walk
    // above is race-free. On macOS the pathname is reopened, which is enough
    // for a development build.
    let mut names = Vec::new();
    for entry in std::fs::read_dir(&dir.path).map_err(PermError::Io)? {
        names.push(entry.map_err(PermError::Io)?.file_name());
    }
    Ok(names)
}

#[cfg(target_os = "linux")]
fn open_entry(dir: &OpenedNode, name: &OsStr) -> Result<OpenedNode, PermError> {
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    let c_name = CString::new(name.as_bytes()).map_err(|_| {
        PermError::Io(io::Error::new(
            io::ErrorKind::InvalidInput,
            "file name contains a NUL byte",
        ))
    })?;
    let fd = unsafe {
        libc::openat(
            dir.handle.as_raw_fd(),
            c_name.as_ptr(),
            libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(map_open_error(io::Error::last_os_error()));
    }
    // SAFETY: openat returned a fresh descriptor we own.
    let handle = unsafe { <File as std::os::fd::FromRawFd>::from_raw_fd(fd) };
    let metadata = handle.metadata().map_err(PermError::Io)?;
    classify(handle, metadata)
}

#[cfg(not(target_os = "linux"))]
fn open_entry(dir: &OpenedNode, name: &OsStr) -> Result<OpenedNode, PermError> {
    open_path(&dir.path.join(name))
}

#[cfg(target_os = "linux")]
fn classify(handle: File, metadata: std::fs::Metadata) -> Result<OpenedNode, PermError> {
    let kind = if metadata.file_type().is_symlink() {
        EntryKind::Symlink
    } else if metadata.is_dir() {
        EntryKind::Directory
    } else if metadata.is_file() {
        EntryKind::File
    } else {
        return Err(PermError::Refusal(Refusal::UnsupportedType));
    };
    Ok(OpenedNode {
        mode: metadata.permissions().mode() & MODE_MASK,
        handle,
        kind,
    })
}

/// Apply `mode` to a whole tree, post-order so a restrictive mode on a
/// directory cannot stop the descent into it. Nothing is followed.
pub fn chmod_recursive(
    root: &Path,
    mode: u32,
    limits: WalkLimits,
) -> Result<ApplyReport, PermError> {
    let node = open_target(root)?;
    if node.kind != EntryKind::Directory {
        return Err(PermError::Refusal(Refusal::RecursiveNotDirectory));
    }
    let mut report = ApplyReport::default();
    let mut budget = limits;
    apply_dir(&node, root, 0, &mut budget, &mut report, |node| {
        chmod_node(node, mode)
    })?;
    if report.too_large {
        return Err(PermError::Refusal(Refusal::TooLarge));
    }
    match chmod_node(&node, mode) {
        Ok(()) => report.changed += 1,
        Err(PermError::Io(error)) => push_failure(&mut report, root, &error),
        Err(error) => return Err(error),
    }
    Ok(report)
}

/// Apply `uid`/`gid` to a whole tree, post-order like [`chmod_recursive`].
pub fn chown_recursive(
    root: &Path,
    uid: Option<u32>,
    gid: Option<u32>,
    limits: WalkLimits,
) -> Result<ApplyReport, PermError> {
    let node = open_target(root)?;
    if node.kind != EntryKind::Directory {
        return Err(PermError::Refusal(Refusal::RecursiveNotDirectory));
    }
    let mut report = ApplyReport::default();
    let mut budget = limits;
    apply_dir(&node, root, 0, &mut budget, &mut report, |node| {
        chown_node(node, uid, gid)
    })?;
    if report.too_large {
        return Err(PermError::Refusal(Refusal::TooLarge));
    }
    match chown_node(&node, uid, gid) {
        Ok(()) => report.changed += 1,
        Err(PermError::Io(error)) => push_failure(&mut report, root, &error),
        Err(error) => return Err(error),
    }
    Ok(report)
}

fn apply_dir(
    dir: &OpenedNode,
    absolute: &Path,
    depth: usize,
    limits: &mut WalkLimits,
    report: &mut ApplyReport,
    apply: impl Fn(&OpenedNode) -> Result<(), PermError> + Copy,
) -> Result<(), PermError> {
    if report.too_large {
        return Ok(());
    }
    let entries = read_names(dir)?;
    for name in entries {
        if name == crate::file_trash::TRASH_DIR_NAME {
            continue;
        }
        if report.changed + report.failed >= limits.max_entries {
            report.too_large = true;
            return Ok(());
        }
        let child_path = absolute.join(&name);
        let child = match open_entry(dir, &name) {
            Ok(child) => child,
            Err(PermError::Refusal(Refusal::Symlink)) => {
                report.skipped_symlinks += 1;
                continue;
            }
            Err(PermError::Refusal(Refusal::UnsupportedType)) => continue,
            Err(PermError::Io(error)) => {
                push_failure(report, &child_path, &error);
                continue;
            }
            Err(error) => return Err(error),
        };
        match child.kind {
            EntryKind::Symlink => report.skipped_symlinks += 1,
            EntryKind::File => match apply(&child) {
                Ok(()) => report.changed += 1,
                Err(PermError::Io(error)) => push_failure(report, &child_path, &error),
                Err(error) => return Err(error),
            },
            EntryKind::Directory => {
                if depth + 1 >= limits.max_depth {
                    report.too_large = true;
                    return Ok(());
                }
                apply_dir(&child, &child_path, depth + 1, limits, report, apply)?;
                match apply(&child) {
                    Ok(()) => report.changed += 1,
                    Err(PermError::Io(error)) => push_failure(report, &child_path, &error),
                    Err(error) => return Err(error),
                }
            }
        }
    }
    Ok(())
}

fn push_failure(report: &mut ApplyReport, path: &Path, error: &io::Error) {
    report.failed += 1;
    if report.failures.len() < 10 {
        report.failures.push(format!("{}: {error}", path.display()));
    }
}

/// A failure from the permission layer: a rule refusal or an OS error.
#[derive(Debug)]
pub enum PermError {
    Refusal(Refusal),
    Io(io::Error),
}

impl From<io::Error> for PermError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl std::fmt::Display for PermError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refusal(refusal) => formatter.write_str(refusal.message()),
            Self::Io(error) => write!(formatter, "{error}"),
        }
    }
}

// `permissions().mode()`, `custom_flags` and `File::set_permissions` come from
// these extension traits; imported at the bottom so the functions above stay
// readable.
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn bits(read: bool, write: bool, execute: bool) -> PermissionBits {
        PermissionBits {
            read,
            write,
            execute,
        }
    }

    #[test]
    fn permission_bits_encode_and_decode_the_three_bits() {
        for value in 0..=0o7 {
            let decoded = PermissionBits::from_bits(value);
            assert_eq!(decoded.to_bits(), value);
        }
        assert_eq!(bits(true, false, true), PermissionBits::from_bits(0o5));
    }

    fn facts(is_dir: bool, mode: u32) -> TargetFacts {
        TargetFacts {
            is_dir,
            is_symlink: false,
            mode,
            is_storage_root: false,
            inside_block_subvolume: false,
            in_trash: false,
            in_engine_state: false,
        }
    }

    fn set_mode(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    // ── Mode formatting and parsing, both directions, exhaustively ─────────

    #[test]
    fn every_mode_round_trips_through_the_structured_object() {
        for mode in 0..=MODE_MASK {
            let spec = ModeSpec::from_mode(mode);
            assert_eq!(spec.to_mode(), mode, "{mode:04o}");
            // The structured object carries the same bits, one class at a time.
            assert_eq!(spec.owner.to_bits(), (mode >> 6) & 0o7);
            assert_eq!(spec.group.to_bits(), (mode >> 3) & 0o7);
            assert_eq!(spec.other.to_bits(), mode & 0o7);
        }
    }

    #[test]
    fn every_mode_round_trips_through_octal_text() {
        for mode in 0..=MODE_MASK {
            let text = format_octal(mode);
            assert_eq!(text.len(), 4, "{mode:04o}");
            assert_eq!(parse_octal(&text).unwrap(), mode, "{text}");
        }
        // The three-digit spelling every chmod user knows is accepted too.
        assert_eq!(parse_octal("644").unwrap(), 0o644);
        assert_eq!(parse_octal("4755").unwrap(), 0o4755);
    }

    #[test]
    fn every_mode_round_trips_through_symbolic_text() {
        for mode in 0..=MODE_MASK {
            for kind in [EntryKind::File, EntryKind::Directory] {
                let text = format_symbolic(mode, kind);
                assert_eq!(text.len(), 10, "{mode:04o} {text}");
                assert_eq!(parse_symbolic(&text).unwrap(), mode, "{text}");
            }
        }
        // A symlink's mode is always 0777 on Linux, but the type character is
        // still part of the round trip.
        assert_eq!(format_symbolic(0o777, EntryKind::Symlink), "lrwxrwxrwx");
        assert_eq!(parse_symbolic("lrwxrwxrwx").unwrap(), 0o777);
    }

    #[test]
    fn symbolic_rendering_matches_ls_for_the_special_bits() {
        let file = |mode| format_symbolic(mode, EntryKind::File);
        let dir = |mode| format_symbolic(mode, EntryKind::Directory);
        assert_eq!(file(0o000), "----------");
        assert_eq!(file(0o644), "-rw-r--r--");
        assert_eq!(file(0o4755), "-rwsr-xr-x");
        assert_eq!(file(0o4644), "-rwSr--r--");
        assert_eq!(file(0o2755), "-rwxr-sr-x");
        assert_eq!(file(0o2644), "-rw-r-Sr--");
        assert_eq!(dir(0o755), "drwxr-xr-x");
        assert_eq!(dir(0o1777), "drwxrwxrwt");
        assert_eq!(dir(0o1666), "drw-rw-rwT");
        assert_eq!(dir(0o7777), "drwsrwsrwt");
        assert_eq!(dir(0o000), "d---------");
    }

    #[test]
    fn octal_parsing_rejects_nonsense() {
        for bad in [
            "",
            "6",
            "64",
            "00644",
            "6444x",
            "888",
            "0o644",
            "+644",
            "-644",
            " 644",
            "644 ",
            "644\n",
            "１２３",
        ] {
            assert!(parse_octal(bad).is_err(), "{bad:?} must be refused");
        }
        // 4 digits are the most a mode word holds.
        assert_eq!(parse_octal("7777").unwrap(), 0o7777);
    }

    #[test]
    fn symbolic_parsing_rejects_nonsense() {
        for bad in [
            "",
            "rw-r--r--",
            "-rw-r--r-",
            "-rw-r--r--x",
            "Xrw-r--r--",
            "-rw-r--r-z",
            "-rwxrwxrwq",
            "-rwsrwsrws",
            "drwxrwxrwT-",
        ] {
            assert!(parse_symbolic(bad).is_err(), "{bad:?} must be refused");
        }
        // `s`/`t` are only valid in their own class's execute slot.
        assert_eq!(parse_symbolic("-rwsr-xr-x").unwrap(), 0o4755);
        assert_eq!(parse_symbolic("-rwSr--r--").unwrap(), 0o4644);
        assert_eq!(parse_symbolic("drwxrwxrwt").unwrap(), 0o1777);
        assert_eq!(parse_symbolic("drw-rw-rwT").unwrap(), 0o1666);
    }

    // ── Refusal rules ──────────────────────────────────────────────────────

    #[test]
    fn setuid_or_setgid_on_a_file_needs_the_explicit_flag() {
        let file = facts(false, 0o644);
        for mode in [0o4755, 0o2755, 0o6755] {
            assert_eq!(
                check_chmod(&file, mode, false, false),
                Err(Refusal::SetuidRequiresFlag),
                "{mode:04o}"
            );
            assert_eq!(check_chmod(&file, mode, false, true), Ok(()), "{mode:04o}");
        }
        // A directory's setgid bit is group inheritance, not a setuid binary:
        // it is allowed without the flag.
        assert_eq!(
            check_chmod(&facts(true, 0o755), 0o2775, false, false),
            Ok(())
        );
        // A recursive change that reaches a regular file is still a file:
        let tree = TreeFacts {
            entries: 3,
            files: 2,
            dirs: 1,
            ..TreeFacts::default()
        };
        assert_eq!(
            check_chmod_tree(&tree, 0o4755, false),
            Err(Refusal::SetuidRequiresFlag)
        );
        assert_eq!(check_chmod_tree(&tree, 0o4755, true), Ok(()));
        // An empty directory tree has no file to make setuid.
        assert_eq!(
            check_chmod_tree(&TreeFacts { files: 0, ..tree }, 0o4755, false),
            Ok(())
        );
    }

    #[test]
    fn clearing_a_directories_sticky_bit_is_refused() {
        let sticky_dir = facts(true, 0o1777);
        assert_eq!(
            check_chmod(&sticky_dir, 0o777, false, false),
            Err(Refusal::ClearingSticky)
        );
        // Keeping it is fine, and so is a mode that is not trying to clear it.
        assert_eq!(check_chmod(&sticky_dir, 0o1777, false, false), Ok(()));
        assert_eq!(check_chmod(&sticky_dir, 0o1755, false, false), Ok(()));

        // Recursively, a sticky directory anywhere in the tree is protected,
        // even though only the target itself is checked by `check_chmod`.
        let tree = TreeFacts {
            entries: 2,
            dirs: 2,
            sticky_dirs: 1,
            ..TreeFacts::default()
        };
        assert_eq!(
            check_chmod_tree(&tree, 0o755, false),
            Err(Refusal::ClearingSticky)
        );
        assert_eq!(check_chmod_tree(&tree, 0o1755, false), Ok(()));
    }

    #[test]
    fn mode_0777_on_an_engine_managed_directory_is_refused() {
        let mut root = facts(true, 0o755);
        root.is_storage_root = true;
        assert_eq!(
            check_chmod(&root, 0o777, false, false),
            Err(Refusal::ManagedDirectory0777)
        );
        // The rule is exactly 0777; tightening a managed root is allowed.
        assert_eq!(check_chmod(&root, 0o775, false, false), Ok(()));
        assert_eq!(check_chmod(&root, 0o755, false, false), Ok(()));

        // A subvolume root inside a recursive tree belongs to the Subvolumes
        // page; the whole change is refused rather than partly applied.
        let tree = TreeFacts {
            entries: 4,
            dirs: 3,
            subvolume_roots: 1,
            ..TreeFacts::default()
        };
        assert_eq!(
            check_chmod_tree(&tree, 0o755, false),
            Err(Refusal::SubvolumeInside)
        );
    }

    #[test]
    fn symlinks_trash_block_subvolumes_and_state_are_refused() {
        let mut target = facts(false, 0o644);
        target.is_symlink = true;
        assert_eq!(
            check_chmod(&target, 0o600, false, false),
            Err(Refusal::Symlink)
        );
        assert_eq!(check_chown(&target, false), Err(Refusal::Symlink));
        assert_eq!(chmod_denial(&target), Some(Refusal::Symlink));

        let mut trash = facts(false, 0o644);
        trash.in_trash = true;
        assert_eq!(
            check_chmod(&trash, 0o600, false, false),
            Err(Refusal::Trash)
        );
        assert_eq!(check_chown(&trash, false), Err(Refusal::Trash));

        let mut block = facts(false, 0o644);
        block.inside_block_subvolume = true;
        assert_eq!(
            check_chmod(&block, 0o600, false, false),
            Err(Refusal::BlockSubvolume)
        );

        let mut state = facts(false, 0o600);
        state.in_engine_state = true;
        assert_eq!(
            check_chmod(&state, 0o644, false, false),
            Err(Refusal::EngineState)
        );
        assert!(is_engine_state_path(Path::new(
            "/var/lib/atnas/settings.json"
        )));
        assert!(!is_engine_state_path(Path::new(
            "/fs/tank/var/lib/atnas/settings.json"
        )));
    }

    #[test]
    fn chown_refuses_storage_roots_and_non_directories() {
        let mut root = facts(true, 0o755);
        root.is_storage_root = true;
        assert_eq!(check_chown(&root, false), Err(Refusal::StorageRoot));
        assert_eq!(check_chown(&root, true), Err(Refusal::StorageRoot));
        assert_eq!(chown_denial(&root), Some(Refusal::StorageRoot));
        // chmod may still tighten it.
        assert_eq!(check_chmod(&root, 0o750, false, false), Ok(()));

        let file = facts(false, 0o644);
        assert_eq!(
            check_chown(&file, true),
            Err(Refusal::RecursiveNotDirectory)
        );
    }

    #[test]
    fn owner_scoped_and_outside_filesystem_are_refused_before_touching_disk() {
        use super::super::{Session, safe_path_for_session};
        use crate::auth::Role;

        let session = |filesystem: Option<&str>, owner: Option<&str>| Session {
            token: "token".to_string(),
            username: "test".to_string(),
            role: Role::Operator,
            file_principal: None,
            filesystem: filesystem.map(str::to_string),
            owner: owner.map(str::to_string),
            created_at: 0,
            must_change_password: false,
            client_ip: None,
        };

        // An owner-scoped token cannot use the direct Files API at all: it
        // cannot know the right uid/gid (or even prove which files are its).
        assert_eq!(
            safe_path_for_session("tank/docs/a", &session(Some("tank"), Some("alice"))),
            Err(crate::StatusCode::FORBIDDEN)
        );
        // A filesystem-scoped token may only name its own filesystem. The
        // check runs on the requested text before any filesystem lookup, so a
        // sibling filesystem is refused rather than reported 404.
        assert_eq!(
            safe_path_for_session("other/docs/a", &session(Some("tank"), None)),
            Err(crate::StatusCode::FORBIDDEN)
        );
    }

    // ── Descriptor-relative mutation ───────────────────────────────────────

    #[test]
    fn chmod_changes_the_mode_of_a_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.txt");
        std::fs::write(&file, b"report").unwrap();
        set_mode(&file, 0o644);

        chmod_one(&file, 0o640).unwrap();
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & MODE_MASK,
            0o640
        );
        // The bits outside the file class are untouched by the format.
        assert_eq!(format_octal(0o640), "0640");
    }

    #[test]
    fn recursive_chmod_changes_every_entry_and_reports_the_count() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tree");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("a.txt"), b"a").unwrap();
        std::fs::write(root.join("sub/b.txt"), b"b").unwrap();
        for path in [&root, &root.join("sub")] {
            set_mode(path, 0o755);
        }
        for path in [root.join("a.txt"), root.join("sub/b.txt")] {
            set_mode(&path, 0o644);
        }

        let facts = inspect_tree(&root, WalkLimits::default(), &[]).unwrap();
        assert_eq!(
            facts,
            TreeFacts {
                entries: 4,
                files: 2,
                dirs: 2,
                ..TreeFacts::default()
            }
        );

        let report = chmod_recursive(&root, 0o750, WalkLimits::default()).unwrap();
        assert_eq!(report.changed, 4, "{report:?}");
        assert!(report.failures.is_empty());
        for path in [&root, &root.join("sub"), &root.join("a.txt")] {
            assert_eq!(
                std::fs::metadata(path).unwrap().permissions().mode() & MODE_MASK,
                0o750,
                "{}",
                path.display()
            );
        }
        assert_eq!(
            std::fs::metadata(root.join("sub/b.txt"))
                .unwrap()
                .permissions()
                .mode()
                & MODE_MASK,
            0o750
        );
    }

    #[test]
    fn recursive_count_skips_symlinks_and_the_recycle_bin() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tree");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(root.join(crate::file_trash::TRASH_DIR_NAME)).unwrap();
        std::fs::write(root.join("a.txt"), b"a").unwrap();
        std::fs::write(root.join("sub/b.txt"), b"b").unwrap();
        // A file outside the tree, reached through a symlink inside it.
        let outside = dir.path().join("outside.txt");
        std::fs::write(&outside, b"outside").unwrap();
        set_mode(&outside, 0o644);
        std::os::unix::fs::symlink(&outside, root.join("link-to-outside")).unwrap();

        let facts = inspect_tree(&root, WalkLimits::default(), &[]).unwrap();
        // root + sub + two regular files; the symlink and the trash are not
        // entries this change would touch.
        assert_eq!(facts.entries, 4, "{facts:?}");
        assert_eq!(facts.files, 2);
        assert_eq!(facts.dirs, 2);
        assert_eq!(facts.skipped_symlinks, 1);

        let report = chmod_recursive(&root, 0o700, WalkLimits::default()).unwrap();
        assert_eq!(report.changed, 4);
        assert_eq!(report.skipped_symlinks, 1);
        // The symlink target is untouched — a chmod through the link would have
        // changed it.
        assert_eq!(
            std::fs::metadata(&outside).unwrap().permissions().mode() & MODE_MASK,
            0o644
        );
    }

    #[test]
    fn a_symlink_is_never_followed_for_chmod_or_chown() {
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("victim");
        let link = dir.path().join("link");
        std::fs::write(&victim, b"keep").unwrap();
        set_mode(&victim, 0o600);
        std::os::unix::fs::symlink(&victim, &link).unwrap();

        assert!(matches!(
            chmod_one(&link, 0o777),
            Err(PermError::Refusal(Refusal::Symlink))
        ));
        assert!(matches!(
            chown_one(&link, Some(12345), Some(12345)),
            Err(PermError::Refusal(Refusal::Symlink))
        ));
        // The target's mode and owner are unchanged.
        let metadata = std::fs::metadata(&victim).unwrap();
        assert_eq!(metadata.permissions().mode() & MODE_MASK, 0o600);
    }

    #[test]
    fn the_walk_bound_refuses_instead_of_changing_part_of_a_huge_tree() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tree");
        std::fs::create_dir_all(&root).unwrap();
        for index in 0..5 {
            std::fs::write(root.join(format!("f{index}")), b"x").unwrap();
        }
        let limits = WalkLimits {
            max_entries: 3,
            max_depth: MAX_RECURSIVE_DEPTH,
        };
        let facts = inspect_tree(&root, limits, &[]).unwrap();
        assert!(facts.too_large);
        assert_eq!(
            check_chmod_tree(&facts, 0o644, false),
            Err(Refusal::TooLarge)
        );
    }

    #[cfg(unix)]
    #[test]
    fn chown_changes_ownership_when_the_tests_run_as_root() {
        use std::os::unix::fs::MetadataExt;
        // The gate runs as root; a developer running `cargo test` as a normal
        // user cannot chown to an arbitrary uid, so this case is skipped there.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("owned.txt");
        std::fs::write(&file, b"x").unwrap();

        chown_one(&file, Some(12345), Some(54321)).unwrap();
        let metadata = std::fs::metadata(&file).unwrap();
        assert_eq!((metadata.uid(), metadata.gid()), (12345, 54321));
        // Leaving one side out keeps it: uid only.
        chown_one(&file, Some(23456), None).unwrap();
        let metadata = std::fs::metadata(&file).unwrap();
        assert_eq!((metadata.uid(), metadata.gid()), (23456, 54321));
    }

    #[test]
    fn getent_names_are_only_accepted_for_the_id_that_was_asked_for() {
        assert_eq!(
            parse_getent_name("root:x:0:0:root:/root:/bin/sh\n", 0),
            Some("root".to_string())
        );
        assert_eq!(
            parse_getent_name("alice:x:1000:1000::/home/alice:/bin/sh", 1000),
            Some("alice".to_string())
        );
        // A numeric query can answer with someone else's line; that is data,
        // not the name of the id we asked about.
        assert_eq!(parse_getent_name("root:x:0:0::/root:/bin/sh", 1000), None);
        assert_eq!(parse_getent_name("", 0), None);
        assert_eq!(parse_getent_name("garbage", 0), None);
    }

    #[test]
    fn engine_state_paths_are_never_under_the_files_root() {
        // Defence in depth: safe_path confines requests to /fs, so this rule is
        // unreachable from HTTP today. It is asserted so a future caller with a
        // different root cannot silently make /var/lib/atnas other-writable.
        assert!(is_engine_state_path(Path::new(ENGINE_STATE_ROOT)));
        assert!(is_engine_state_path(Path::new("/var/lib/atnas/auth.json")));
        assert!(!is_engine_state_path(Path::new("/fs/tank/atnas")));
        assert!(!is_engine_state_path(Path::new(
            "/fs/tank/var/lib/atnas/auth.json"
        )));
    }
}
