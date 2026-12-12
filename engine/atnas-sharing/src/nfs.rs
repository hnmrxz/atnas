use std::path::{Path, PathBuf};

use atnas_common::{HasId, StateDir};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tracing::{info, warn};
use uuid::Uuid;

use crate::LiveConfig;

const ATNAS_EXPORTS_DIR: &str = "/etc/exports.d";
const STATE_DIR: &str = "/var/lib/atnas/shares/nfs";

#[derive(Debug, Error)]
pub enum NfsError {
    #[error("share not found: {0}")]
    NotFound(String),
    #[error("share already exists for path: {0}")]
    AlreadyExists(String),
    #[error("path does not exist: {0}")]
    PathNotFound(String),
    #[error("path is not within an ATNAS filesystem: {0}")]
    PathNotInFilesystem(String),
    #[error("invalid NFS client spec: {0}")]
    InvalidClient(String),
    #[error("exportfs failed: {0}")]
    ExportFailed(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

/// Validate an NFS client host. Rejects whitespace, control chars, parentheses,
/// quotes, semicolons, and commas — anything that could let a value escape its
/// position in `host(opts) host(opts) ...` and inject a fresh export entry.
fn validate_nfs_host(host: &str) -> Result<(), NfsError> {
    if host.is_empty() {
        return Err(NfsError::InvalidClient("host is empty".to_string()));
    }
    if host.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '(' | ')' | '"' | '\'' | ';' | ',' | '\\')
    }) {
        return Err(NfsError::InvalidClient(format!(
            "host '{host}' contains invalid characters"
        )));
    }
    Ok(())
}

/// Validate NFS export options. Allows the standard option grammar
/// (alphanumerics, `_`, `-`, `=`, `,`, `/`, `.`, `:`, `@`) — rejects whitespace,
/// control chars, parentheses, quotes, and semicolons.
fn validate_nfs_options(options: &str) -> Result<(), NfsError> {
    if options.chars().any(|c| {
        !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '=' | ',' | '/' | '.' | ':' | '@'))
    }) {
        return Err(NfsError::InvalidClient(format!(
            "options '{options}' contain invalid characters"
        )));
    }
    Ok(())
}

fn validate_nfs_client(client: &NfsClient) -> Result<(), NfsError> {
    validate_nfs_host(&client.host)?;
    validate_nfs_options(&client.options)?;
    Ok(())
}

/// Reject any export path containing characters that would let a maliciously-named
/// directory inject a new line or column into the exports file.
fn validate_export_path(path: &str) -> Result<(), NfsError> {
    if path
        .chars()
        .any(|c| c.is_control() || matches!(c, '\t' | '\n' | '\r' | '"' | '\'' | '\\'))
    {
        return Err(NfsError::InvalidClient(format!(
            "path '{path}' contains invalid characters for an exports file"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct NfsShare {
    /// Unique share identifier (UUID).
    pub id: String,
    /// Absolute filesystem path being exported (must be under `/fs/`).
    pub path: String,
    /// Optional description of the share.
    pub comment: Option<String>,
    /// List of allowed clients and their export options.
    pub clients: Vec<NfsClient>,
    /// Whether the share is currently active in `/etc/exports.d/nasty-<id>.exports`.
    pub enabled: bool,
}

impl HasId for NfsShare {
    fn id(&self) -> &str {
        &self.id
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct NfsClient {
    /// Network or host: "192.168.1.0/24", "10.0.0.5", "*"
    pub host: String,
    /// NFS export options: "rw,sync,no_subtree_check,no_root_squash"
    pub options: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateNfsShareRequest {
    /// Absolute path to export (must exist and be under `/fs/`).
    pub path: String,
    /// Optional description.
    pub comment: Option<String>,
    /// Allowed clients and their export options.
    pub clients: Vec<NfsClient>,
    /// Whether to enable the share immediately (default: true).
    pub enabled: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpdateNfsShareRequest {
    /// ID of the share to update.
    pub id: String,
    /// New description (optional).
    pub comment: Option<String>,
    /// Replacement client list (optional; replaces entire list when provided).
    pub clients: Option<Vec<NfsClient>>,
    /// Enable or disable the share (optional).
    pub enabled: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DeleteNfsShareRequest {
    pub id: String,
}

fn state_dir() -> StateDir {
    StateDir::new(STATE_DIR)
}

/// Every on-disk location an NFS share mutation touches.
///
/// Production uses [`NfsConfig::system`]. Unit tests point the same paths at a
/// scratch tree so a delete can be exercised without writing `/etc` or
/// `/var/lib` and without a running nfs-server.
struct NfsConfig {
    state: StateDir,
    exports_dir: PathBuf,
}

impl NfsConfig {
    fn system() -> Self {
        Self {
            state: state_dir(),
            exports_dir: PathBuf::from(ATNAS_EXPORTS_DIR),
        }
    }
}

pub struct NfsService;

impl Default for NfsService {
    fn default() -> Self {
        Self::new()
    }
}

impl NfsService {
    pub fn new() -> Self {
        Self
    }

    /// List all NFS shares
    pub async fn list(&self) -> Result<Vec<NfsShare>, NfsError> {
        Ok(state_dir().load_all().await)
    }

    /// List all exports, failing instead of silently omitting unreadable state.
    pub async fn list_strict(&self) -> Result<Vec<NfsShare>, NfsError> {
        Ok(state_dir().load_all_strict().await?)
    }

    /// Get a single share by ID
    pub async fn get(&self, id: &str) -> Result<NfsShare, NfsError> {
        state_dir()
            .load::<NfsShare>(id)
            .await
            .ok_or_else(|| NfsError::NotFound(id.to_string()))
    }

    /// Create a new NFS share
    pub async fn create(&self, req: CreateNfsShareRequest) -> Result<NfsShare, NfsError> {
        validate_export_path(&req.path)?;
        if !Path::new(&req.path).exists() {
            return Err(NfsError::PathNotFound(req.path));
        }
        let canonical = std::fs::canonicalize(&req.path)
            .map_err(|_| NfsError::PathNotFound(req.path.clone()))?;
        if !canonical.starts_with("/fs/") {
            return Err(NfsError::PathNotInFilesystem(req.path));
        }

        // Validate all client specs before writing anything
        for client in &req.clients {
            validate_nfs_client(client)?;
        }

        let shares: Vec<NfsShare> = state_dir().load_all().await;

        if let Some(existing) = shares.into_iter().find(|s| s.path == req.path) {
            info!(
                "NFS share for {} already exists, returning existing (idempotent)",
                req.path
            );
            return Ok(existing);
        }

        let share = NfsShare {
            id: Uuid::new_v4().to_string(),
            path: req.path,
            comment: req.comment,
            clients: req.clients,
            enabled: req.enabled.unwrap_or(true),
        };

        let config = NfsConfig::system();
        state_dir().save(&share.id, &share).await?;
        write_export_file(&config, &share).await?;
        reload_exports().await?;

        info!("Created NFS share '{}' for {}", share.id, share.path);
        Ok(share)
    }

    /// Update an existing NFS share
    pub async fn update(&self, req: UpdateNfsShareRequest) -> Result<NfsShare, NfsError> {
        let mut share: NfsShare = state_dir()
            .load(&req.id)
            .await
            .ok_or_else(|| NfsError::NotFound(req.id.clone()))?;

        if let Some(comment) = req.comment {
            share.comment = Some(comment);
        }
        if let Some(clients) = req.clients {
            for client in &clients {
                validate_nfs_client(client)?;
            }
            share.clients = clients;
        }
        if let Some(enabled) = req.enabled {
            share.enabled = enabled;
        }

        let config = NfsConfig::system();
        state_dir().save(&share.id, &share).await?;
        write_export_file(&config, &share).await?;
        reload_exports().await?;

        info!("Updated NFS share '{}'", share.id);
        Ok(share)
    }

    /// Delete an NFS share definition.
    ///
    /// An export definition is data; nfs-server is the service. With
    /// [`LiveConfig::Deferred`] (protocol disabled) the export file and state
    /// are removed, the `exportfs` reload is skipped because there is no nfsd
    /// to reload, and nfs-server reads `/etc/exports.d` from scratch when it
    /// is next started — so the deleted export cannot come back.
    pub async fn delete(
        &self,
        req: DeleteNfsShareRequest,
        live: LiveConfig,
    ) -> Result<(), NfsError> {
        self.delete_in(&NfsConfig::system(), req, live, reload_exports)
            .await
    }

    async fn delete_in<F, Fut>(
        &self,
        config: &NfsConfig,
        req: DeleteNfsShareRequest,
        live: LiveConfig,
        reload: F,
    ) -> Result<(), NfsError>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(), NfsError>>,
    {
        let _: NfsShare = config
            .state
            .load(&req.id)
            .await
            .ok_or_else(|| NfsError::NotFound(req.id.clone()))?;

        config.state.remove(&req.id).await?;
        remove_export_file(config, &req.id).await;
        if live.is_deferred() {
            info!(
                "NFS protocol disabled — removed share '{}' from persisted config without \
                 reloading exports; the next NFS enable reads /etc/exports.d, which no longer \
                 contains it",
                req.id
            );
        } else {
            reload().await?;
        }

        info!("Deleted NFS share '{}'", req.id);
        Ok(())
    }
}

/// Write a single export file for one share: /etc/exports.d/nasty-{id}.exports
/// Render the contents of an `/etc/exports.d/nasty-<id>.exports` file for
/// a single share. Pure: no I/O. Re-validates path and clients so anything
/// landing on disk has gone through the same belt-and-braces checks
/// regardless of which RPC produced the share.
fn render_export_file(share: &NfsShare) -> Result<String, NfsError> {
    validate_export_path(&share.path)?;
    for client in &share.clients {
        validate_nfs_client(client)?;
    }

    let fsid = stable_fsid(&share.id);

    let clients: Vec<String> = share
        .clients
        .iter()
        .map(|c| {
            let mut opts = c.options.clone();
            if !opts.contains("fsid=") {
                opts = format!("{opts},fsid={fsid}");
            }
            if !opts.contains("insecure") && !opts.contains("secure") {
                opts = format!("{opts},insecure");
            }
            format!("{}({})", c.host, opts)
        })
        .collect();

    Ok(format!(
        "# ATNAS share {}\n{}\t{}\n",
        share.id,
        share.path,
        clients.join(" ")
    ))
}

async fn write_export_file(config: &NfsConfig, share: &NfsShare) -> Result<(), NfsError> {
    tokio::fs::create_dir_all(&config.exports_dir).await?;

    let path = export_file_path(config, &share.id);

    if !share.enabled || !Path::new(&share.path).exists() {
        // Disabled or stale — remove the file if it exists
        let _ = tokio::fs::remove_file(&path).await;
        return Ok(());
    }

    let content = render_export_file(share)?;
    tokio::fs::write(&path, &content).await?;
    Ok(())
}

/// Remove the export file for a share.
async fn remove_export_file(config: &NfsConfig, id: &str) {
    let path = export_file_path(config, id);
    if let Err(e) = tokio::fs::remove_file(&path).await
        && e.kind() != std::io::ErrorKind::NotFound
    {
        warn!("Failed to remove export file {}: {e}", path.display());
    }
}

/// Path to the per-share export file.
fn export_file_path(config: &NfsConfig, id: &str) -> PathBuf {
    config.exports_dir.join(format!("nasty-{id}.exports"))
}

/// Derive a stable numeric fsid (1–2^31) from a share ID string.
/// NFS needs fsid to identify non-root filesystems like bcachefs subvolumes.
fn stable_fsid(id: &str) -> u32 {
    let mut hash: u32 = 5381;
    for b in id.bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(b as u32);
    }
    // Keep in range 1..2^31 (0 is reserved for root fs)
    (hash % 0x7FFF_FFFE) + 1
}

async fn reload_exports() -> Result<(), NfsError> {
    let output = tokio::process::Command::new("exportfs")
        .args(["-ra"])
        .output()
        .await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        // If exportfs fails due to stale paths, log the warning but don't
        // fail the operation — the current share's export was already written
        // and will take effect on the next successful reload.
        if stderr.contains("Failed to stat") {
            warn!("exportfs reported stale paths (non-fatal): {stderr}");
            return Ok(());
        }
        return Err(NfsError::ExportFailed(stderr.to_string()));
    }

    info!("NFS exports reloaded");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn share_with(clients: Vec<NfsClient>) -> NfsShare {
        NfsShare {
            id: "abc".to_string(),
            path: "/fs/p/data".to_string(),
            comment: None,
            clients,
            enabled: true,
        }
    }

    fn client(host: &str, options: &str) -> NfsClient {
        NfsClient {
            host: host.to_string(),
            options: options.to_string(),
        }
    }

    // ── validators ─────────────────────────────────────────────────

    #[test]
    fn validate_nfs_host_accepts_valid_forms() {
        assert!(validate_nfs_host("192.168.1.5").is_ok());
        assert!(validate_nfs_host("192.168.1.0/24").is_ok());
        assert!(validate_nfs_host("fd00::1/64").is_ok());
        assert!(validate_nfs_host("client.example.com").is_ok());
        assert!(validate_nfs_host("*").is_ok());
    }

    #[test]
    fn validate_nfs_host_rejects_injection() {
        assert!(validate_nfs_host("").is_err());
        assert!(validate_nfs_host("host with space").is_err());
        assert!(validate_nfs_host("host\nnewline").is_err());
        assert!(validate_nfs_host("host(opts)").is_err());
        assert!(validate_nfs_host("host;evil").is_err());
        assert!(validate_nfs_host("host\"quoted").is_err());
    }

    #[test]
    fn validate_nfs_options_accepts_standard_grammar() {
        assert!(validate_nfs_options("rw,sync,no_subtree_check,no_root_squash").is_ok());
        assert!(validate_nfs_options("ro,fsid=42,sec=sys:krb5").is_ok());
        assert!(validate_nfs_options("").is_ok());
    }

    #[test]
    fn validate_nfs_options_rejects_injection() {
        assert!(validate_nfs_options("rw\nsync").is_err());
        assert!(validate_nfs_options("rw sync").is_err());
        assert!(validate_nfs_options("rw;evil").is_err());
        assert!(validate_nfs_options("rw,(opts)").is_err());
    }

    #[test]
    fn validate_export_path_rejects_dangerous_chars() {
        assert!(validate_export_path("/fs/p/data").is_ok());
        assert!(validate_export_path("/fs/p/data with spaces").is_ok()); // spaces allowed
        assert!(validate_export_path("/fs/p\nlinejection").is_err());
        assert!(validate_export_path("/fs/p\"quoted").is_err());
        assert!(validate_export_path("/fs/p\\back").is_err());
    }

    // ── render_export_file ─────────────────────────────────────────

    #[test]
    fn render_export_file_single_client_auto_injects_fsid_and_insecure() {
        let share = share_with(vec![client("192.168.1.0/24", "rw,sync")]);
        let out = render_export_file(&share).unwrap();
        let fsid = stable_fsid("abc");
        assert_eq!(
            out,
            format!(
                "# ATNAS share abc\n/fs/p/data\t192.168.1.0/24(rw,sync,fsid={fsid},insecure)\n"
            )
        );
    }

    #[test]
    fn render_export_file_multiple_clients_space_separated() {
        let share = share_with(vec![client("10.0.0.1", "rw"), client("10.0.0.2", "ro")]);
        let out = render_export_file(&share).unwrap();
        let fsid = stable_fsid("abc");
        assert_eq!(
            out,
            format!(
                "# ATNAS share abc\n/fs/p/data\t10.0.0.1(rw,fsid={fsid},insecure) 10.0.0.2(ro,fsid={fsid},insecure)\n"
            )
        );
    }

    #[test]
    fn render_export_file_preserves_explicit_fsid() {
        let share = share_with(vec![client("10.0.0.1", "rw,fsid=0")]);
        let out = render_export_file(&share).unwrap();
        // Caller-supplied fsid wins; we don't append a second one.
        assert!(out.contains("fsid=0"));
        assert_eq!(out.matches("fsid=").count(), 1);
    }

    #[test]
    fn render_export_file_preserves_explicit_secure_skips_insecure_default() {
        let share = share_with(vec![client("10.0.0.1", "rw,secure")]);
        let out = render_export_file(&share).unwrap();
        // Caller asked for secure — don't add the insecure default.
        assert!(!out.contains("insecure"));
    }

    #[test]
    fn render_export_file_rejects_bad_path() {
        let mut share = share_with(vec![client("10.0.0.1", "rw")]);
        share.path = "/fs/p\ninjection".to_string();
        assert!(render_export_file(&share).is_err());
    }

    #[test]
    fn render_export_file_rejects_bad_client_options() {
        let share = share_with(vec![client("10.0.0.1", "rw;evil")]);
        assert!(render_export_file(&share).is_err());
    }

    // ── delete with the protocol stopped (#19) ─────────────────────

    fn scratch_config() -> NfsConfig {
        let root = std::env::temp_dir().join(format!("atnas-nfs-delete-{}", Uuid::new_v4()));
        NfsConfig {
            state: StateDir::new(root.join("state")),
            exports_dir: root.join("exports.d"),
        }
    }

    async fn seed_share(config: &NfsConfig, id: &str) -> NfsShare {
        let data = std::env::temp_dir().join(format!("atnas-nfs-data-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&data).await.unwrap();
        let share = NfsShare {
            id: id.to_string(),
            path: data.to_string_lossy().into_owned(),
            comment: None,
            clients: vec![client("10.0.0.1", "rw")],
            enabled: true,
        };
        config.state.save(&share.id, &share).await.unwrap();
        write_export_file(config, &share).await.unwrap();
        share
    }

    #[tokio::test]
    async fn deleting_an_export_with_nfs_disabled_skips_the_reload_but_persists() {
        let config = scratch_config();
        seed_share(&config, "delete-me").await;
        seed_share(&config, "keep-me").await;

        let reloads = std::cell::Cell::new(0);
        NfsService::new()
            .delete_in(
                &config,
                DeleteNfsShareRequest {
                    id: "delete-me".to_string(),
                },
                LiveConfig::Deferred,
                || async {
                    reloads.set(reloads.get() + 1);
                    Ok(())
                },
            )
            .await
            .expect("deleting an export must not depend on nfs-server running");

        assert_eq!(
            reloads.get(),
            0,
            "a disabled protocol has nothing to reload"
        );
        assert!(config.state.load::<NfsShare>("delete-me").await.is_none());
        assert!(
            !export_file_path(&config, "delete-me").exists(),
            "the export section must be gone from /etc/exports.d"
        );
        assert!(export_file_path(&config, "keep-me").exists());
    }

    #[tokio::test]
    async fn enabling_nfs_after_a_deferred_delete_does_not_recreate_the_export() {
        let config = scratch_config();
        seed_share(&config, "delete-me").await;
        NfsService::new()
            .delete_in(
                &config,
                DeleteNfsShareRequest {
                    id: "delete-me".to_string(),
                },
                LiveConfig::Deferred,
                || async { Ok(()) },
            )
            .await
            .unwrap();

        // nfs-server re-reads /etc/exports.d every time it starts; the deleted
        // share's file is already gone, so a fresh enable cannot recreate it.
        let mut entries = tokio::fs::read_dir(&config.exports_dir).await.unwrap();
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            assert!(!name.contains("delete-me"), "stale export file: {name}");
        }
        assert!(!export_file_path(&config, "delete-me").exists());
    }

    #[tokio::test]
    async fn deleting_an_export_with_nfs_enabled_still_reloads() {
        let config = scratch_config();
        seed_share(&config, "delete-me").await;

        let reloads = std::cell::Cell::new(0);
        NfsService::new()
            .delete_in(
                &config,
                DeleteNfsShareRequest {
                    id: "delete-me".to_string(),
                },
                LiveConfig::Apply,
                || async {
                    reloads.set(reloads.get() + 1);
                    Ok(())
                },
            )
            .await
            .unwrap();

        assert_eq!(reloads.get(), 1, "an enabled protocol must still reload");
        assert!(config.state.load::<NfsShare>("delete-me").await.is_none());
    }

    #[tokio::test]
    async fn deleting_a_missing_export_is_not_found_not_an_internal_error() {
        let config = scratch_config();
        let result = NfsService::new()
            .delete_in(
                &config,
                DeleteNfsShareRequest {
                    id: "never-existed".to_string(),
                },
                LiveConfig::Deferred,
                || async { Ok(()) },
            )
            .await;

        assert!(matches!(result, Err(NfsError::NotFound(id)) if id == "never-existed"));
    }
}
