//! Protocol sharing management: NFS, SMB, iSCSI, NVMe-oF

pub mod iscsi;
pub mod nfs;
pub mod nvmeof;
pub mod share_access;
pub mod smb;
pub(crate) mod v6;

pub use iscsi::IscsiService;
pub use nfs::NfsService;
pub use nvmeof::NvmeofService;
pub use smb::SmbService;

/// Whether a share mutation should also apply itself to the protocol's live
/// daemon.
///
/// A share definition is data; the protocol is a service. Deleting a share must
/// not depend on the service being up — with [`LiveConfig::Deferred`] the change
/// is persisted only, and the protocol rebuilds its live configuration from that
/// persisted state the next time it is enabled.
///
/// Issue #19: the most natural cleanup order is "disable the protocol, then
/// remove its shares", which used to fail with `500 protocol is not enabled`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveConfig {
    /// The protocol is enabled — rewrite/apply its live configuration now.
    Apply,
    /// The protocol is disabled — persist the change only. There is no daemon
    /// to reload, and the config it loads on the next enable comes from the
    /// persisted state this mutation just wrote.
    Deferred,
}

impl LiveConfig {
    /// True when the protocol's live configuration must not be touched.
    pub fn is_deferred(self) -> bool {
        matches!(self, Self::Deferred)
    }
}
