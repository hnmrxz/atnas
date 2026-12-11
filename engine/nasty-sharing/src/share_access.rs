//! Pure computation of the share-access matrix: "what can principal P reach on
//! share S, and why".
//!
//! # What the system actually enforces (and therefore what this can answer)
//!
//! An SMB share's access is written by [`crate::smb::SmbShare`] into one
//! `smb.conf` section (see `render_share_conf` in `smb.rs`). Three directives
//! decide who gets in and what they may do:
//!
//! * `valid users = …` — a list of users and `@groups`. A principal that does
//!   not match cannot connect at all. Samba resolves `@group` through
//!   NSS/winbind, so group membership *is* inherited (the read-only file portal
//!   in `nasty-engine/src/user_files.rs` resolves the same membership with
//!   `id -G`).
//! * `read only = yes|no` — ONE switch for the whole share. There is no
//!   per-principal read/write level anywhere in this model.
//! * `guest ok = yes` — anonymous access, rendered together with
//!   `force user = nobody` / `force group = nogroup` and `create mask = 0666`,
//!   so a guest connection works on the filesystem as the guest account.
//!
//! Two facts make a filesystem-level answer impossible, and this module never
//! pretends otherwise:
//!
//! 1. ATNAS writes **no per-principal POSIX ACL** — there is no `setfacl`
//!    anywhere in `engine/`. The only sharing-layer filesystem write is
//!    `chmod 0777 <share root>` in `write_share_conf`, which deliberately
//!    removes filesystem distinctions.
//! 2. For an authenticated share ATNAS forces **one identity** for every
//!    connection: `force user = <first non-@ valid_users entry>`. Two listed
//!    users therefore reach the filesystem as the same uid.
//!
//! So the only real per-principal distinction is membership of `valid_users`,
//! and the only real read/write distinction is the per-share flag. The
//! `posix` source exists for the one case where the filesystem *can* be the
//! deciding factor: if the share root's mode no longer lets the forced identity
//! in (the `chmod 0777` failed, someone tightened it, or the export is
//! read-only), the config-derived answer is no longer observable. That is
//! reported as `unknown` + `posix`, never as a guess.
//!
//! Everything here is a pure function over (share config, POSIX facts,
//! principals), so it is exhaustively testable without Samba, NSS, or a
//! filesystem.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::smb::{SmbShare, share_allows_principal};

/// What a principal can do with one share.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShareAccess {
    /// Reachable; files can be read but not written.
    Read,
    /// Reachable; files can be read and written.
    Write,
    /// Not reachable.
    None,
    /// The engine cannot decide this cell from the sources it models. This is
    /// deliberately distinct from [`ShareAccess::None`]: `none` is a decision,
    /// `unknown` is the absence of one.
    Unknown,
}

/// The rule that produced a [`CellVerdict`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AccessSource {
    /// Decided by membership of the share's `valid users` list.
    ValidUsers,
    /// Decided by the share-level `read only` flag.
    ReadOnly,
    /// Decided (or made undecidable) by the share root's POSIX mode.
    Posix,
    /// Decided by `guest ok` (either granting the anonymous principal or
    /// denying it where guest access is off).
    Guest,
    /// No `valid users` restriction at all: every authenticated principal may
    /// connect.
    Implicit,
    /// The share has no `smb.conf` section because it is disabled.
    Disabled,
    /// ATNAS does not model the input that decides this cell.
    Unknown,
}

/// What kind of principal a row describes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PrincipalKind {
    /// A local/AD user account.
    User,
    /// A group. The row's `principal` carries the `@` prefix Samba uses in
    /// `valid users`.
    Group,
    /// A domain-qualified account (`DOMAIN\name`) that has no local NSS entry.
    Domain,
    /// The anonymous/guest connection (`guest ok = yes` maps it to the guest
    /// account).
    Guest,
}

/// One row/column input: a principal the matrix asks about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Principal {
    /// Canonical identity, in the spelling `valid users` uses: `alice`,
    /// `@staff`, `CORP\alice`, or `guest` for [`PrincipalKind::Guest`].
    pub principal: String,
    pub kind: PrincipalKind,
    /// Group names resolved through NSS/winbind. `None` means the lookup failed
    /// (or the identity is not resolvable locally), so a `@group` entry cannot
    /// be decided for this principal — which makes those cells `unknown`
    /// rather than `none`.
    #[serde(default)]
    pub groups: Option<Vec<String>>,
}

impl Principal {
    pub fn user(name: impl Into<String>, groups: Option<Vec<String>>) -> Self {
        Self {
            principal: name.into(),
            kind: PrincipalKind::User,
            groups,
        }
    }

    pub fn group(name: &str) -> Self {
        Self {
            principal: format!("@{name}"),
            kind: PrincipalKind::Group,
            // `/etc/group` has no nesting, so a locally-resolved group is a
            // member of no other group. A domain group's nesting is not
            // resolvable here and is reported as unknown instead.
            groups: if name.contains('\\') {
                None
            } else {
                Some(Vec::new())
            },
        }
    }

    pub fn domain(name: impl Into<String>) -> Self {
        Self {
            principal: name.into(),
            kind: PrincipalKind::Domain,
            groups: None,
        }
    }

    pub fn anonymous() -> Self {
        Self {
            principal: "guest".to_string(),
            kind: PrincipalKind::Guest,
            groups: None,
        }
    }
}

/// Filesystem facts about a share root, read by the engine with `stat`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PosixFacts {
    /// Whether the shared path exists. A configured share whose path vanished
    /// cannot serve anything, and that is not the same as "nobody may use it".
    pub path_exists: bool,
    /// `st_mode & 0o7777`. Only the world bits are consulted: at most one
    /// identity ever acts on this path, so owner/group bits cannot distinguish
    /// principals from each other.
    pub mode: u32,
}

impl PosixFacts {
    pub fn directory(mode: u32) -> Self {
        Self {
            path_exists: true,
            mode: mode & 0o7777,
        }
    }

    pub fn missing() -> Self {
        Self {
            path_exists: false,
            mode: 0,
        }
    }

    /// `r`+`x` on a directory is what listing/reading needs.
    fn world_can_read(&self) -> bool {
        self.mode & 0o005 == 0o005
    }

    /// `w`+`x` on a directory is what creating a file needs.
    fn world_can_write(&self) -> bool {
        self.mode & 0o003 == 0o003
    }
}

/// The decision for one (principal, share) cell, before it is assembled into a
/// [`PrincipalRow`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellVerdict {
    pub access: ShareAccess,
    pub source: AccessSource,
    /// Always non-empty: the evidence a human needs to trust or challenge the
    /// cell.
    pub reason: String,
}

impl CellVerdict {
    fn new(access: ShareAccess, source: AccessSource, reason: String) -> Self {
        debug_assert!(!reason.is_empty());
        Self {
            access,
            source,
            reason,
        }
    }
}

/// One cell of the serialized matrix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AccessCell {
    /// Share id (stable column key).
    pub share: String,
    pub share_name: String,
    pub access: ShareAccess,
    pub source: AccessSource,
    /// Human-readable evidence. English by design: it names Samba directives,
    /// group names and file paths, which are data rather than translation keys
    /// (the WebUI localises `access`/`source` and shows this as technical
    /// detail).
    pub reason: String,
    /// Whether the read-only WebUI file portal (`user_files.rs`) shows this
    /// share to this principal. The portal is *stricter* than SMB: it refuses
    /// guest shares, unrestricted shares and shares with raw parameters, so a
    /// cell can be `write` over SMB and still be invisible in the portal.
    pub portal: bool,
}

/// One matrix row: a principal and its cell for every share.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PrincipalRow {
    pub principal: String,
    pub kind: PrincipalKind,
    #[serde(default)]
    pub groups: Option<Vec<String>>,
    pub cells: Vec<AccessCell>,
}

/// A share plus whatever the engine managed to `stat`.
#[derive(Debug, Clone)]
pub struct ShareContext {
    pub share: SmbShare,
    /// `None` = the engine did not gather filesystem facts (tests, or a `stat`
    /// that failed for a reason other than "missing"). The config-derived
    /// answer is then reported as-is.
    pub posix: Option<PosixFacts>,
}

/// What the matrix can and cannot see. Booleans instead of prose so the WebUI
/// can state it in the operator's language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AccessModel {
    /// `false`: ATNAS writes no per-principal POSIX ACL, so a filesystem never
    /// distinguishes two principals on one share.
    pub posix_acl_managed: bool,
    /// `false`: read/write is one flag per share, not a per-principal level.
    pub per_principal_level: bool,
    /// `false`: a share is served with one forced identity, so the filesystem
    /// sees the same uid for every listed principal.
    pub per_principal_identity: bool,
    /// Protocols whose access model is a users×shares matrix (only SMB).
    pub modelled_protocols: Vec<String>,
    /// Protocols whose access model is not users×shares at all.
    pub unmodelled_protocols: Vec<String>,
}

pub fn access_model() -> AccessModel {
    AccessModel {
        posix_acl_managed: false,
        per_principal_level: false,
        per_principal_identity: false,
        modelled_protocols: vec!["smb".to_string()],
        // NFS exports are granted to *clients* (`NfsShare.clients` is a host +
        // options list, `nfs.rs:95`), not to users, so a users×shares grid has
        // nothing to say about them.
        unmodelled_protocols: vec!["nfs".to_string()],
    }
}

/// Samba directives that change who gets in or what they may do. `extra_params`
/// is rendered verbatim into the share section, so any of these makes the
/// config-derived answer unverifiable.
const ACCESS_DIRECTIVES: &[&str] = &[
    "access based share enum",
    "admin users",
    "create mask",
    "directory mask",
    "force group",
    "force user",
    "guest ok",
    "guest only",
    "hide unreadable",
    "invalid users",
    "path",
    "read list",
    "read only",
    "valid users",
    "vfs objects",
    "write list",
];

/// The first raw parameter (if any) that can override the modelled access.
pub fn access_override_parameter(share: &SmbShare) -> Option<&str> {
    share.extra_params.keys().find_map(|key| {
        let normalised = key.trim().to_ascii_lowercase();
        ACCESS_DIRECTIVES
            .contains(&normalised.as_str())
            .then_some(key.as_str())
    })
}

/// The identity every write on this share runs as, mirroring
/// `render_share_conf`: the guest account when `guest ok = yes`, otherwise the
/// first non-`@` entry of `valid users`, otherwise nobody (no `force user` at
/// all, so each connection acts as itself).
pub fn forced_user(share: &SmbShare) -> Option<&str> {
    if share.guest_ok {
        return Some("nobody");
    }
    share
        .valid_users
        .iter()
        .find(|entry| !entry.starts_with('@'))
        .map(String::as_str)
}

/// `valid users` entry matching, exactly as [`share_allows_principal`] does it:
/// an entry is a direct name match or a `@group` that the principal belongs to.
/// Names are compared ASCII-case-insensitively (Samba treats account names that
/// way) but never fuzzy-matched.
pub fn entry_matches_principal(entry: &str, principal: &Principal) -> bool {
    if entry.eq_ignore_ascii_case(&principal.principal) {
        return true;
    }
    let Some(group) = entry.strip_prefix('@') else {
        return false;
    };
    principal.groups.as_ref().is_some_and(|groups| {
        groups
            .iter()
            .any(|member_of| member_of.eq_ignore_ascii_case(group))
    })
}

/// Index of the entry that *is* this principal (removable), as opposed to an
/// entry that merely contains it through a group.
pub fn direct_entry_index(valid_users: &[String], principal: &Principal) -> Option<usize> {
    valid_users
        .iter()
        .position(|entry| entry.eq_ignore_ascii_case(&principal.principal))
}

fn groups_granting(share: &SmbShare, principal: &Principal) -> Vec<String> {
    share
        .valid_users
        .iter()
        .filter_map(|entry| entry.strip_prefix('@'))
        .filter(|group| {
            principal
                .groups
                .as_ref()
                .is_some_and(|groups| groups.iter().any(|g| g.eq_ignore_ascii_case(group)))
        })
        .map(str::to_string)
        .collect()
}

/// Grant `access` unless the share root's mode says the forced identity cannot
/// actually do it. ATNAS owns no ACL, so the world bits are the only filesystem
/// input that can be read without knowing the forced identity's uid.
fn grant(
    access: ShareAccess,
    source: AccessSource,
    reason: String,
    posix: Option<&PosixFacts>,
) -> CellVerdict {
    let Some(posix) = posix else {
        return CellVerdict::new(access, source, reason);
    };
    let allowed = match access {
        ShareAccess::Write => posix.world_can_write(),
        ShareAccess::Read => posix.world_can_read(),
        _ => true,
    };
    if allowed {
        return CellVerdict::new(access, source, reason);
    }
    let needed = if access == ShareAccess::Write {
        "write (w+x)"
    } else {
        "read (r+x)"
    };
    CellVerdict::new(
        ShareAccess::Unknown,
        AccessSource::Posix,
        format!(
            "config grants {what}, but the share root's mode is {mode:04o}, which does not give \
             world {needed}: the effective permission belongs to the forced identity, and ATNAS \
             manages no per-principal ACL to state it",
            what = if access == ShareAccess::Write {
                "write"
            } else {
                "read"
            },
            mode = posix.mode
        ),
    )
}

/// Decide one cell. Precedence is fixed and documented so the answer cannot
/// drift: disabled → unmodelled raw parameters → missing path → anonymous
/// principal → guest-mapped share → unrestricted → `valid users` → POSIX.
pub fn cell_for(
    share: &SmbShare,
    posix: Option<&PosixFacts>,
    principal: &Principal,
) -> CellVerdict {
    if !share.enabled {
        return CellVerdict::new(
            ShareAccess::None,
            AccessSource::Disabled,
            format!(
                "share '{name}' is disabled, so no section is written for it and no session can \
                 connect (smb.rs write_share_conf removes the file)",
                name = share.name
            ),
        );
    }

    if let Some(key) = access_override_parameter(share) {
        return CellVerdict::new(
            ShareAccess::Unknown,
            AccessSource::Unknown,
            format!(
                "raw Samba parameter '{key}' is written into this share's section and can change \
                 who is admitted or what they may do; ATNAS does not model its effect"
            ),
        );
    }

    if let Some(posix) = posix
        && !posix.path_exists
    {
        return CellVerdict::new(
            ShareAccess::Unknown,
            AccessSource::Posix,
            format!(
                "the shared path {path} does not exist on this host, so the share cannot be \
                 opened by anyone",
                path = share.path
            ),
        );
    }

    let level = if share.read_only {
        ShareAccess::Read
    } else {
        ShareAccess::Write
    };

    if principal.kind == PrincipalKind::Guest {
        if !share.guest_ok {
            return CellVerdict::new(
                ShareAccess::None,
                AccessSource::Guest,
                "guest ok = no, so an unauthenticated connection is refused".to_string(),
            );
        }
        return grant(
            level,
            AccessSource::Guest,
            format!(
                "guest ok = yes maps this connection to the guest account (force user = nobody, \
                 read only = {})",
                if share.read_only { "yes" } else { "no" }
            ),
            posix,
        );
    }

    if share.guest_ok {
        if !share.valid_users.is_empty() {
            return CellVerdict::new(
                ShareAccess::Unknown,
                AccessSource::Unknown,
                format!(
                    "guest ok = yes and a valid users list are both set ({list}); whether a named \
                     session is admitted by the list or falls back to the guest account is Samba's \
                     decision, and ATNAS does not model that precedence",
                    list = share.valid_users.join(" ")
                ),
            );
        }
        return grant(
            level,
            AccessSource::Guest,
            "guest ok = yes with no valid users restriction; every connection, named or not, runs \
             as the guest identity"
                .to_string(),
            posix,
        );
    }

    if share.valid_users.is_empty() {
        return if share.read_only {
            grant(
                ShareAccess::Read,
                AccessSource::ReadOnly,
                "no valid users restriction, but read only = yes caps every authenticated \
                 principal at read"
                    .to_string(),
                posix,
            )
        } else {
            grant(
                ShareAccess::Write,
                AccessSource::Implicit,
                "no valid users restriction and read only = no: every authenticated principal may \
                 read and write"
                    .to_string(),
                posix,
            )
        };
    }

    if let Some(entry) = share
        .valid_users
        .iter()
        .find(|entry| entry_matches_principal(entry, principal))
    {
        return if share.read_only {
            grant(
                ShareAccess::Read,
                AccessSource::ReadOnly,
                format!("listed as '{entry}' in valid users; read only = yes caps it at read"),
                posix,
            )
        } else {
            grant(
                ShareAccess::Write,
                AccessSource::ValidUsers,
                format!("listed as '{entry}' in valid users; the share is writable"),
                posix,
            )
        };
    }

    if principal.groups.is_none() && share.valid_users.iter().any(|e| e.starts_with('@')) {
        let group_entries: Vec<&str> = share
            .valid_users
            .iter()
            .filter(|entry| entry.starts_with('@'))
            .map(String::as_str)
            .collect();
        return CellVerdict::new(
            ShareAccess::Unknown,
            AccessSource::Unknown,
            format!(
                "this principal is not listed by name, the share is limited to groups ({groups}), \
                 and its group membership could not be resolved through NSS/winbind",
                groups = group_entries.join(" ")
            ),
        );
    }

    CellVerdict::new(
        ShareAccess::None,
        AccessSource::ValidUsers,
        format!(
            "not in this share's valid users list ({list})",
            list = share.valid_users.join(" ")
        ),
    )
}

/// Build the whole matrix. One row per principal, one cell per share, in the
/// order the caller supplied so the UI can control the ordering.
pub fn compute_matrix(shares: &[ShareContext], principals: &[Principal]) -> Vec<PrincipalRow> {
    principals
        .iter()
        .map(|principal| PrincipalRow {
            principal: principal.principal.clone(),
            kind: principal.kind,
            groups: principal.groups.clone(),
            cells: shares
                .iter()
                .map(|context| {
                    let verdict = cell_for(&context.share, context.posix.as_ref(), principal);
                    AccessCell {
                        share: context.share.id.clone(),
                        share_name: context.share.name.clone(),
                        access: verdict.access,
                        source: verdict.source,
                        reason: verdict.reason,
                        portal: portal_visible(&context.share, principal),
                    }
                })
                .collect(),
        })
        .collect()
}

/// The read-only file portal's own, stricter decision (`user_files.rs`).
fn portal_visible(share: &SmbShare, principal: &Principal) -> bool {
    if principal.kind == PrincipalKind::Guest {
        return false;
    }
    let groups = principal.groups.clone().unwrap_or_default();
    share_allows_principal(share, &principal.principal, &groups)
}

/// Why a requested change cannot be expressed. Every variant states what the
/// system can do instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeRefusal {
    /// The cell is not decided, so changing it would be acting on a guess.
    Indeterminate,
    /// `access: unknown` is not a target.
    UnknownTarget,
    /// A disabled share has no live section to reload.
    Disabled,
    /// `guest ok = yes` forces the guest identity; `valid users` cannot add a
    /// named principal to it.
    GuestMapped,
    /// Raw `extra_params` can override `valid users`; rewriting the list would
    /// not describe the result.
    RawParameters,
    /// The anonymous row is not a named principal.
    Anonymous,
    /// No `valid users` list: empty means "every authenticated user", so adding
    /// a restriction (or removing the last entry) changes everyone's access.
    Unrestricted,
    /// Removing the only listed entry would leave the share unrestricted.
    LastPrincipal,
    /// Access arrives through a `@group` entry; it cannot be revoked for one
    /// member without changing the group's access.
    GroupGranted { groups: Vec<String> },
    /// Samba has one `read only` flag per share, so granting `read` on a
    /// writable share cannot be expressed.
    ReadOnWritableShare,
    /// …and granting `write` on a read-only share likewise.
    WriteOnReadOnlyShare,
}

impl ChangeRefusal {
    /// English explanation for the RPC error; it names the directive and the
    /// alternative rather than only saying "no".
    pub fn message(&self) -> String {
        match self {
            Self::Indeterminate => "this cell's current access cannot be determined from the \
                 sources ATNAS models (see the matrix reason), so changing it would be acting on a \
                 guess; fix the share configuration first"
                .to_string(),
            Self::UnknownTarget => "an unknown cell is not a writable target".to_string(),
            Self::Disabled => "this share is disabled, so there is no live section to reload; \
                 enable the share first"
                .to_string(),
            Self::GuestMapped => "this share is mapped to the guest account (guest ok = yes), so \
                 every connection already uses one identity; revoke guest access or use a \
                 different share instead of editing valid users"
                .to_string(),
            Self::RawParameters => "this share carries raw Samba parameters, which can override \
                 valid users; remove them from the share first"
                .to_string(),
            Self::Anonymous => {
                "the guest row is the anonymous connection, not a named principal".to_string()
            }
            Self::Unrestricted => {
                "this share has no valid users restriction, which Samba reads as 'every \
                 authenticated user'. Revoking one principal cannot be expressed: restrict the list \
                 to the principals that should keep access first"
                    .to_string()
            }
            Self::LastPrincipal => {
                "this is the only entry in valid users; removing it would leave \
                 the list empty and open the share to every authenticated user. Add the principals \
                 that should keep access first"
                    .to_string()
            }
            Self::GroupGranted { groups } => format!(
                "this principal reaches the share through {groups}, so its access is the group's \
                 access; remove the group entry (or the group membership) instead of this user",
                groups = groups.join(", ")
            ),
            Self::ReadOnWritableShare => {
                "this share is writable, and Samba has ONE read only flag \
                 per share: making only this principal read-only while everyone else writes cannot \
                 be expressed. Turn the whole share read-only, or give it its own share"
                    .to_string()
            }
            Self::WriteOnReadOnlyShare => {
                "this share is read only, and Samba has ONE read only flag \
                 per share: giving only this principal write access cannot be expressed. Turn the \
                 whole share writable, or give it its own share"
                    .to_string()
            }
        }
    }
}

/// The result of planning a per-principal access change: the replacement
/// `valid_users` list and who the share will run as afterwards.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MembershipChange {
    pub valid_users: Vec<String>,
    /// False when the requested access is already in effect.
    pub changed: bool,
    pub forced_user_before: Option<String>,
    pub forced_user_after: Option<String>,
}

impl MembershipChange {
    /// True when this edit changes the uid every write on the share runs as —
    /// a side effect worth surfacing, because it can silently change file
    /// ownership for everyone listed.
    pub fn forced_user_moves(&self) -> bool {
        self.forced_user_before != self.forced_user_after
    }
}

fn entry_for(principal: &Principal) -> String {
    principal.principal.clone()
}

/// Plan a per-principal change against the way the system can actually express
/// it: membership of `valid_users` (plus the share-level `read only` flag,
/// which must already agree). A change that cannot be expressed is refused
/// instead of being approximated.
pub fn plan_membership(
    share: &SmbShare,
    principal: &Principal,
    target: ShareAccess,
) -> Result<MembershipChange, ChangeRefusal> {
    if target == ShareAccess::Unknown {
        return Err(ChangeRefusal::UnknownTarget);
    }
    if !share.enabled {
        return Err(ChangeRefusal::Disabled);
    }
    if !share.extra_params.is_empty() {
        return Err(ChangeRefusal::RawParameters);
    }
    if share.guest_ok {
        return Err(ChangeRefusal::GuestMapped);
    }
    if principal.kind == PrincipalKind::Guest {
        return Err(ChangeRefusal::Anonymous);
    }

    let current = cell_for(share, None, principal).access;
    if current == ShareAccess::Unknown {
        return Err(ChangeRefusal::Indeterminate);
    }

    let before = forced_user(share).map(str::to_string);
    let unchanged = MembershipChange {
        valid_users: share.valid_users.clone(),
        changed: false,
        forced_user_before: before.clone(),
        forced_user_after: before.clone(),
    };

    if current == target {
        return Ok(unchanged);
    }

    match target {
        ShareAccess::None => {
            if share.valid_users.is_empty() {
                return Err(ChangeRefusal::Unrestricted);
            }
            let Some(index) = direct_entry_index(&share.valid_users, principal) else {
                let groups = groups_granting(share, principal);
                if groups.is_empty() {
                    // Current access was not `none`/`unknown`, so the only way
                    // to get here is an entry this planner cannot address.
                    return Ok(unchanged);
                }
                return Err(ChangeRefusal::GroupGranted { groups });
            };
            let mut valid_users = share.valid_users.clone();
            valid_users.remove(index);
            if valid_users.is_empty() {
                return Err(ChangeRefusal::LastPrincipal);
            }
            Ok(MembershipChange {
                forced_user_after: forced_user_of(&valid_users),
                valid_users,
                changed: true,
                forced_user_before: before,
            })
        }
        ShareAccess::Read | ShareAccess::Write => {
            let level_matches = if target == ShareAccess::Read {
                share.read_only
            } else {
                !share.read_only
            };
            if !level_matches {
                return Err(if target == ShareAccess::Read {
                    ChangeRefusal::ReadOnWritableShare
                } else {
                    ChangeRefusal::WriteOnReadOnlyShare
                });
            }
            // No "unrestricted share" refusal is reachable here: on a share with
            // no `valid users` list the current cell already equals the share's
            // own level, so a matching target returned as a no-op above and a
            // mismatched one was just refused by the `read only` flag. Revoking
            // from an unrestricted share is refused in the `None` arm.
            let mut valid_users = share.valid_users.clone();
            valid_users.push(entry_for(principal));
            Ok(MembershipChange {
                forced_user_after: forced_user_of(&valid_users),
                valid_users,
                changed: true,
                forced_user_before: before,
            })
        }
        ShareAccess::Unknown => unreachable!("handled above"),
    }
}

fn forced_user_of(valid_users: &[String]) -> Option<String> {
    valid_users
        .iter()
        .find(|entry| !entry.starts_with('@'))
        .map(|entry| entry.to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn share(read_only: bool, guest_ok: bool, valid_users: &[&str]) -> SmbShare {
        SmbShare {
            id: format!("id-{}", valid_users.join("-")),
            name: "share1".to_string(),
            path: "/fs/p/data".to_string(),
            comment: None,
            read_only,
            browseable: true,
            guest_ok,
            valid_users: valid_users.iter().map(|u| u.to_string()).collect(),
            extra_params: HashMap::new(),
            time_machine: false,
            time_machine_max_size_gib: None,
            enabled: true,
        }
    }

    fn alice() -> Principal {
        Principal::user("alice", Some(vec!["staff".to_string()]))
    }

    fn bob() -> Principal {
        Principal::user("bob", Some(vec!["users".to_string()]))
    }

    // ── valid_users: the only per-principal gate ───────────────────────

    #[test]
    fn a_valid_user_of_a_read_only_share_gets_read() {
        let verdict = cell_for(&share(true, false, &["alice"]), None, &alice());
        assert_eq!(verdict.access, ShareAccess::Read);
        assert_eq!(verdict.source, AccessSource::ReadOnly);
        assert!(verdict.reason.contains("read only = yes"));
    }

    #[test]
    fn a_valid_user_of_a_writable_share_gets_write() {
        let verdict = cell_for(&share(false, false, &["alice"]), None, &alice());
        assert_eq!(verdict.access, ShareAccess::Write);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
        assert!(verdict.reason.contains("'alice'"));
    }

    #[test]
    fn a_principal_outside_valid_users_gets_none() {
        let verdict = cell_for(&share(false, false, &["alice"]), None, &bob());
        assert_eq!(verdict.access, ShareAccess::None);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
        assert!(verdict.reason.contains("not in this share's valid users"));
    }

    #[test]
    fn valid_users_matching_is_case_insensitive_and_never_fuzzy() {
        let share = share(false, false, &["Alice"]);
        assert_eq!(
            cell_for(&share, None, &Principal::user("alice", Some(vec![]))).access,
            ShareAccess::Write
        );
        assert_eq!(
            cell_for(&share, None, &Principal::user("alice2", Some(vec![]))).access,
            ShareAccess::None
        );
    }

    // ── groups: Samba resolves @group through NSS, so membership inherits ──

    #[test]
    fn a_group_entry_grants_every_resolved_member() {
        let share = share(false, false, &["@staff"]);
        let verdict = cell_for(&share, None, &alice());
        assert_eq!(verdict.access, ShareAccess::Write);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
        assert!(verdict.reason.contains("@staff"));
    }

    #[test]
    fn a_user_outside_the_listed_group_is_denied() {
        let verdict = cell_for(&share(false, false, &["@staff"]), None, &bob());
        assert_eq!(verdict.access, ShareAccess::None);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
    }

    #[test]
    fn an_unresolvable_principal_makes_group_only_shares_unknown() {
        // NSS/winbind did not answer: the engine must not claim "none", because
        // the answer may be "yes".
        let verdict = cell_for(
            &share(false, false, &["@staff"]),
            None,
            &Principal::user("alice", None),
        );
        assert_eq!(verdict.access, ShareAccess::Unknown);
        assert_eq!(verdict.source, AccessSource::Unknown);
        assert!(verdict.reason.contains("could not be resolved"));
    }

    #[test]
    fn an_unresolvable_principal_still_gets_a_decided_no_on_list_only_shares() {
        // With no @group entries, group membership cannot change the answer.
        let verdict = cell_for(
            &share(false, false, &["carol"]),
            None,
            &Principal::user("alice", None),
        );
        assert_eq!(verdict.access, ShareAccess::None);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
    }

    #[test]
    fn a_group_row_reports_the_group_access_itself() {
        let verdict = cell_for(
            &share(true, false, &["@staff"]),
            None,
            &Principal::group("staff"),
        );
        assert_eq!(verdict.access, ShareAccess::Read);
        assert_eq!(verdict.source, AccessSource::ReadOnly);
    }

    // ── no restriction at all ──────────────────────────────────────────

    #[test]
    fn an_unrestricted_share_is_implicit_write_for_every_authenticated_principal() {
        let share = share(false, false, &[]);
        for principal in [alice(), bob(), Principal::user("carol", None)] {
            let verdict = cell_for(&share, None, &principal);
            assert_eq!(verdict.access, ShareAccess::Write, "{principal:?}");
            assert_eq!(verdict.source, AccessSource::Implicit);
        }
    }

    #[test]
    fn an_unrestricted_read_only_share_is_implicit_read() {
        let share = share(true, false, &[]);
        let verdict = cell_for(&share, None, &alice());
        assert_eq!(verdict.access, ShareAccess::Read);
        assert_eq!(verdict.source, AccessSource::ReadOnly);
    }

    #[test]
    fn an_anonymous_connection_is_denied_on_an_unrestricted_share() {
        // "no valid users restriction" means every *authenticated* principal;
        // guest ok = no still refuses the anonymous connection.
        let verdict = cell_for(&share(false, false, &[]), None, &Principal::anonymous());
        assert_eq!(verdict.access, ShareAccess::None);
        assert_eq!(verdict.source, AccessSource::Guest);
    }

    // ── guest ──────────────────────────────────────────────────────────

    #[test]
    fn guest_ok_grants_the_anonymous_principal_guest_read() {
        let verdict = cell_for(&share(true, true, &[]), None, &Principal::anonymous());
        assert_eq!(verdict.access, ShareAccess::Read);
        assert_eq!(verdict.source, AccessSource::Guest);
        assert!(verdict.reason.contains("nobody"));
    }

    #[test]
    fn a_writable_guest_share_grants_the_anonymous_principal_write() {
        let verdict = cell_for(&share(false, true, &[]), None, &Principal::anonymous());
        assert_eq!(verdict.access, ShareAccess::Write);
        assert_eq!(verdict.source, AccessSource::Guest);
    }

    #[test]
    fn a_named_principal_reaches_a_guest_share_as_the_guest_identity() {
        let verdict = cell_for(&share(false, true, &[]), None, &alice());
        assert_eq!(verdict.access, ShareAccess::Write);
        assert_eq!(verdict.source, AccessSource::Guest);
        assert!(verdict.reason.contains("guest identity"));
    }

    #[test]
    fn guest_ok_combined_with_valid_users_is_undeterminable() {
        let verdict = cell_for(&share(false, true, &["alice"]), None, &alice());
        assert_eq!(verdict.access, ShareAccess::Unknown);
        assert_eq!(verdict.source, AccessSource::Unknown);
        assert!(verdict.reason.contains("precedence"));
    }

    // ── disabled ───────────────────────────────────────────────────────

    #[test]
    fn a_disabled_share_denies_everyone() {
        let mut share = share(false, false, &["alice"]);
        share.enabled = false;
        for principal in [alice(), Principal::anonymous()] {
            let verdict = cell_for(&share, None, &principal);
            assert_eq!(verdict.access, ShareAccess::None);
            assert_eq!(verdict.source, AccessSource::Disabled);
        }
    }

    // ── raw Samba parameters ───────────────────────────────────────────

    #[test]
    fn a_raw_access_directive_makes_every_cell_unknown() {
        let mut share = share(false, false, &["alice"]);
        share
            .extra_params
            .insert("Valid Users".to_string(), "bob".to_string());
        for principal in [alice(), bob(), Principal::anonymous()] {
            let verdict = cell_for(&share, None, &principal);
            assert_eq!(verdict.access, ShareAccess::Unknown);
            assert_eq!(verdict.source, AccessSource::Unknown);
            assert!(verdict.reason.contains("Valid Users"));
        }
    }

    #[test]
    fn a_harmless_raw_parameter_does_not_hide_the_answer() {
        let mut share = share(false, false, &["alice"]);
        share
            .extra_params
            .insert("veto files".to_string(), "/.DS_Store/".to_string());
        assert_eq!(cell_for(&share, None, &alice()).access, ShareAccess::Write);
    }

    #[test]
    fn access_directives_are_recognised_case_insensitively() {
        for key in ["guest ok", "VFS Objects", " force user ", "read only"] {
            let mut share = share(false, false, &["alice"]);
            share.extra_params.insert(key.to_string(), "x".to_string());
            assert!(access_override_parameter(&share).is_some(), "{key}");
        }
    }

    // ── posix: a uniform cap, never a per-principal distinction ────────

    #[test]
    fn a_world_writable_root_leaves_the_config_answer_alone() {
        let share = share(false, false, &["alice"]);
        // What ATNAS itself writes: chmod 0777 on the share root.
        let verdict = cell_for(&share, Some(&PosixFacts::directory(0o777)), &alice());
        assert_eq!(verdict.access, ShareAccess::Write);
        assert_eq!(verdict.source, AccessSource::ValidUsers);
    }

    #[test]
    fn a_root_without_world_write_makes_write_undeterminable() {
        let writable = share(false, false, &["alice"]);
        let verdict = cell_for(&writable, Some(&PosixFacts::directory(0o755)), &alice());
        assert_eq!(verdict.access, ShareAccess::Unknown);
        assert_eq!(verdict.source, AccessSource::Posix);
        assert!(verdict.reason.contains("0755"));
        // …and the read answer on a read-only share with the same root is still
        // decidable, because only the missing write bit mattered.
        let read = cell_for(
            &share(true, false, &["alice"]),
            Some(&PosixFacts::directory(0o755)),
            &alice(),
        );
        assert_eq!(read.access, ShareAccess::Read);
    }

    #[test]
    fn a_root_without_world_read_makes_read_undeterminable() {
        let share = share(true, false, &["alice"]);
        let verdict = cell_for(&share, Some(&PosixFacts::directory(0o700)), &alice());
        assert_eq!(verdict.access, ShareAccess::Unknown);
        assert_eq!(verdict.source, AccessSource::Posix);
    }

    #[test]
    fn a_missing_share_path_is_unknown_not_none() {
        let verdict = cell_for(
            &share(false, false, &["alice"]),
            Some(&PosixFacts::missing()),
            &alice(),
        );
        assert_eq!(verdict.access, ShareAccess::Unknown);
        assert_eq!(verdict.source, AccessSource::Posix);
        assert!(verdict.reason.contains("/fs/p/data"));
    }

    // ── the assembled matrix ───────────────────────────────────────────

    fn contexts() -> Vec<ShareContext> {
        vec![
            ShareContext {
                share: SmbShare {
                    id: "docs".to_string(),
                    name: "docs".to_string(),
                    ..share(true, false, &["alice", "@staff"])
                },
                posix: Some(PosixFacts::directory(0o777)),
            },
            ShareContext {
                share: SmbShare {
                    id: "media".to_string(),
                    name: "media".to_string(),
                    ..share(false, false, &[])
                },
                posix: Some(PosixFacts::directory(0o777)),
            },
            ShareContext {
                share: SmbShare {
                    id: "secret".to_string(),
                    name: "secret".to_string(),
                    ..share(false, false, &["carol"])
                },
                posix: Some(PosixFacts::directory(0o777)),
            },
        ]
    }

    #[test]
    fn every_cell_carries_a_reason_and_a_source() {
        let principals = [
            alice(),
            bob(),
            Principal::anonymous(),
            Principal::domain("CORP\\alice"),
        ];
        let rows = compute_matrix(&contexts(), &principals);
        assert_eq!(rows.len(), principals.len());
        for row in &rows {
            assert_eq!(row.cells.len(), 3);
            for cell in &row.cells {
                assert!(
                    !cell.reason.trim().is_empty(),
                    "empty reason for {} / {}",
                    row.principal,
                    cell.share_name
                );
            }
        }
    }

    #[test]
    fn the_matrix_answers_the_operators_question_for_one_principal() {
        let rows = compute_matrix(&contexts(), &[alice()]);
        let cells: Vec<(ShareAccess, AccessSource)> =
            rows[0].cells.iter().map(|c| (c.access, c.source)).collect();
        assert_eq!(
            cells,
            vec![
                (ShareAccess::Read, AccessSource::ReadOnly), // docs: listed + read only
                (ShareAccess::Write, AccessSource::Implicit), // media: unrestricted
                (ShareAccess::None, AccessSource::ValidUsers), // secret: someone else only
            ]
        );
    }

    #[test]
    fn the_portal_flag_reports_the_stricter_portal_policy() {
        let principals = [alice(), Principal::anonymous()];
        let rows = compute_matrix(&contexts(), &principals);
        // docs: restricted, authenticated, no raw params → the portal shows it.
        assert!(rows[0].cells[0].portal);
        // media: unrestricted → share_allows_principal refuses it.
        assert!(!rows[0].cells[1].portal);
        // secret: alice is not in the list.
        assert!(!rows[0].cells[2].portal);
        // The guest row is never a portal principal.
        assert!(rows[1].cells.iter().all(|cell| !cell.portal));
    }

    #[test]
    fn a_domain_entry_matches_the_domain_principal_and_not_the_bare_name() {
        let share = share(false, false, &["CORP\\alice"]);
        assert_eq!(
            cell_for(&share, None, &Principal::domain("CORP\\alice")).access,
            ShareAccess::Write
        );
        // The local user `alice` is a different principal in Samba.
        assert_eq!(
            cell_for(&share, None, &Principal::user("alice", Some(vec![]))).access,
            ShareAccess::None
        );
    }

    #[test]
    fn wire_names_are_the_published_contract() {
        // The WebUI switches on these strings; renaming a variant silently
        // breaks every cell's label, so pin them.
        for (variant, wire) in [
            (ShareAccess::Read, "\"read\""),
            (ShareAccess::Write, "\"write\""),
            (ShareAccess::None, "\"none\""),
            (ShareAccess::Unknown, "\"unknown\""),
        ] {
            assert_eq!(serde_json::to_string(&variant).unwrap(), wire);
        }
        for (variant, wire) in [
            (AccessSource::ValidUsers, "\"valid_users\""),
            (AccessSource::ReadOnly, "\"read_only\""),
            (AccessSource::Posix, "\"posix\""),
            (AccessSource::Guest, "\"guest\""),
            (AccessSource::Implicit, "\"implicit\""),
            (AccessSource::Disabled, "\"disabled\""),
            (AccessSource::Unknown, "\"unknown\""),
        ] {
            assert_eq!(serde_json::to_string(&variant).unwrap(), wire);
        }
    }

    #[test]
    fn the_model_states_what_is_not_managed() {
        let model = access_model();
        assert!(!model.posix_acl_managed);
        assert!(!model.per_principal_level);
        assert!(!model.per_principal_identity);
        assert_eq!(model.modelled_protocols, vec!["smb".to_string()]);
        assert_eq!(model.unmodelled_protocols, vec!["nfs".to_string()]);
    }

    #[test]
    fn the_forced_identity_is_the_first_listed_user_or_the_guest_account() {
        let mut restricted = share(false, false, &["@staff", "alice", "bob"]);
        assert_eq!(forced_user(&restricted), Some("alice"));
        restricted.guest_ok = true;
        assert_eq!(forced_user(&restricted), Some("nobody"));
        let groups_only = share(false, false, &["@staff"]);
        assert_eq!(forced_user(&groups_only), None);
    }

    // ── the write planner ──────────────────────────────────────────────

    #[test]
    fn revoking_one_entry_rewrites_the_list() {
        let share = share(false, false, &["alice", "bob"]);
        let change = plan_membership(&share, &alice(), ShareAccess::None).unwrap();
        assert!(change.changed);
        assert_eq!(change.valid_users, vec!["bob".to_string()]);
        // Removing the first non-@ entry moves the forced identity.
        assert_eq!(change.forced_user_before.as_deref(), Some("alice"));
        assert_eq!(change.forced_user_after.as_deref(), Some("bob"));
        assert!(change.forced_user_moves());
    }

    #[test]
    fn revoking_the_last_entry_is_refused_instead_of_opening_the_share() {
        let share = share(false, false, &["alice"]);
        assert_eq!(
            plan_membership(&share, &alice(), ShareAccess::None),
            Err(ChangeRefusal::LastPrincipal)
        );
    }

    #[test]
    fn revoking_on_an_unrestricted_share_is_refused() {
        assert_eq!(
            plan_membership(&share(false, false, &[]), &alice(), ShareAccess::None),
            Err(ChangeRefusal::Unrestricted)
        );
    }

    #[test]
    fn granting_read_on_a_read_only_share_appends_the_entry() {
        let share = share(true, false, &["bob"]);
        let change = plan_membership(&share, &alice(), ShareAccess::Read).unwrap();
        assert!(change.changed);
        assert_eq!(
            change.valid_users,
            vec!["bob".to_string(), "alice".to_string()]
        );
    }

    #[test]
    fn granting_read_on_a_writable_share_is_refused() {
        assert_eq!(
            plan_membership(&share(false, false, &["bob"]), &alice(), ShareAccess::Read),
            Err(ChangeRefusal::ReadOnWritableShare)
        );
    }

    #[test]
    fn granting_write_on_a_read_only_share_is_refused() {
        assert_eq!(
            plan_membership(&share(true, false, &["bob"]), &alice(), ShareAccess::Write),
            Err(ChangeRefusal::WriteOnReadOnlyShare)
        );
    }

    #[test]
    fn granting_on_an_unrestricted_share_is_a_no_op_or_a_flag_refusal() {
        // An unrestricted share already gives every authenticated principal the
        // share's own level, so granting that level changes nothing and granting
        // the other one is refused by the per-share `read only` flag (Samba has
        // no per-principal level). The "unrestricted share" refusal itself
        // belongs to revoking — see `revoking_on_an_unrestricted_share_is_refused`.
        let writable = share(false, false, &[]);
        assert_eq!(
            plan_membership(&writable, &alice(), ShareAccess::Write).map(|change| change.changed),
            Ok(false)
        );
        assert_eq!(
            plan_membership(&writable, &alice(), ShareAccess::Read),
            Err(ChangeRefusal::ReadOnWritableShare)
        );

        let read_only = share(true, false, &[]);
        assert_eq!(
            plan_membership(&read_only, &alice(), ShareAccess::Read).map(|change| change.changed),
            Ok(false)
        );
        assert_eq!(
            plan_membership(&read_only, &alice(), ShareAccess::Write),
            Err(ChangeRefusal::WriteOnReadOnlyShare)
        );
    }

    #[test]
    fn a_change_already_in_effect_is_a_no_op() {
        let share = share(false, false, &["alice"]);
        let change = plan_membership(&share, &alice(), ShareAccess::Write).unwrap();
        assert!(!change.changed);
        assert_eq!(change.valid_users, share.valid_users);
    }

    #[test]
    fn a_group_grant_cannot_be_revoked_for_one_member() {
        let share = share(false, false, &["@staff"]);
        assert_eq!(
            plan_membership(&share, &alice(), ShareAccess::None),
            Err(ChangeRefusal::GroupGranted {
                groups: vec!["staff".to_string()]
            })
        );
    }

    #[test]
    fn guest_mapped_disabled_and_raw_parameter_shares_are_refused() {
        let mut guest = share(false, true, &["bob"]);
        assert_eq!(
            plan_membership(&guest, &alice(), ShareAccess::Write),
            Err(ChangeRefusal::GuestMapped)
        );
        let mut disabled = share(false, false, &["bob"]);
        disabled.enabled = false;
        assert_eq!(
            plan_membership(&disabled, &alice(), ShareAccess::Write),
            Err(ChangeRefusal::Disabled)
        );
        let mut raw = share(false, false, &["bob"]);
        raw.extra_params
            .insert("valid users".to_string(), "carol".to_string());
        assert_eq!(
            plan_membership(&raw, &alice(), ShareAccess::Write),
            Err(ChangeRefusal::RawParameters)
        );
        guest.guest_ok = false;
        assert_eq!(
            plan_membership(&guest, &Principal::anonymous(), ShareAccess::Write),
            Err(ChangeRefusal::Anonymous)
        );
    }

    #[test]
    fn an_unknown_target_or_indeterminate_cell_is_refused() {
        assert_eq!(
            plan_membership(
                &share(false, false, &["bob"]),
                &alice(),
                ShareAccess::Unknown
            ),
            Err(ChangeRefusal::UnknownTarget)
        );
        // Group-only share + unresolvable membership: the current cell is
        // unknown, so no edit is planned.
        assert_eq!(
            plan_membership(
                &share(false, false, &["@staff"]),
                &Principal::user("alice", None),
                ShareAccess::Write
            ),
            Err(ChangeRefusal::Indeterminate)
        );
    }

    #[test]
    fn every_refusal_says_what_to_do_instead() {
        let refusals = [
            ChangeRefusal::Indeterminate,
            ChangeRefusal::UnknownTarget,
            ChangeRefusal::Disabled,
            ChangeRefusal::GuestMapped,
            ChangeRefusal::RawParameters,
            ChangeRefusal::Anonymous,
            ChangeRefusal::Unrestricted,
            ChangeRefusal::LastPrincipal,
            ChangeRefusal::GroupGranted {
                groups: vec!["@staff".to_string()],
            },
            ChangeRefusal::ReadOnWritableShare,
            ChangeRefusal::WriteOnReadOnlyShare,
        ];
        for refusal in refusals {
            let message = refusal.message();
            assert!(message.len() > 20, "{refusal:?}: {message}");
            assert!(
                ["share", "principal", "cell", "entry", "valid users"]
                    .iter()
                    .any(|word| message.contains(word)),
                "{refusal:?}: {message}"
            );
        }
    }
}
