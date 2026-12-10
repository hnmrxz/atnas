//! The official app-template library: "create an app from a template".
//!
//! A template is a directory `<templates>/<slug>/` holding
//!
//!   * `template.json` — metadata: id, localized name/description, the
//!     parameter list the caller fills in, plus the ports and volumes the
//!     engine should surface to the WebUI, and
//!   * `compose.yaml` — an ordinary docker-compose document with
//!     `{{param_id}}` substitution points.
//!
//! Installing means: validate the caller's parameters, render the compose,
//! and hand the result to the same `compose_install` path
//! `apps.compose.install` uses. No YAML is parsed here — the compose body
//! stays text, exactly as it will be written to disk, and the deployment
//! pipeline's own validators decide whether it is a legal compose file.
//!
//! # Placeholder syntax
//!
//! `{{param_id}}` — two ASCII braces, the raw parameter id, nothing else.
//! Substitution is literal text replacement applied to every occurrence, so
//! `$` and `${VAR}` (compose's own interpolation) pass through untouched.
//! Values inserted by the renderer are never re-scanned, so a value cannot
//! inject further placeholders.
//!
//! `{{#if param_id}}` — `{{/if}}` on lines by themselves includes or drops a
//! block depending on a `bool` parameter. It exists because some knobs are
//! structural — mapping `/dev/dri` adds a whole `devices:` mapping, which no
//! scalar substitution can express. The directive lines themselves never
//! reach the rendered document.
//!
//! Either way, an unresolved or undeclared `{{…}}` is a refusal that names
//! the placeholder: nothing is deployed half-rendered.
//!
//! # Engine-provided placeholders
//!
//! `{{appdata}}` expands to [`nasty_apps::APPDATA_LINK`] (`/appdata`, the
//! stable symlink onto the appdata subvolume) in parameter defaults and in
//! parameter values alike. A template may not declare a parameter that
//! shadows it.

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::path::{Component, Path, PathBuf};

use chrono::Utc;
use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::AppState;
use crate::auth::EndpointAccess;
use crate::registry::MethodRole;

/// Directory the engine reads the library from when `ATNAS_TEMPLATE_DIR` is
/// unset. `environment.etc."atnas/templates"` in `nixos/modules/nasty.nix`
/// materializes it from the repository's `templates/` directory.
pub(crate) const DEFAULT_TEMPLATE_DIR: &str = "/etc/atnas/templates";

/// Override for the template directory — tests, and appliances that keep the
/// library somewhere else.
pub(crate) const TEMPLATE_DIR_ENV: &str = "ATNAS_TEMPLATE_DIR";

/// Refuse to read a template file larger than this. Templates are a few KiB;
/// anything bigger is a mistake (or a `compose.yaml` that points at the wrong
/// file), and the engine should say so instead of buffering it.
const MAX_TEMPLATE_FILE_BYTES: u64 = 1024 * 1024;

/// The closed set of parameter kinds. Anything else is a load problem: the
/// renderer and the WebUI both switch on this, so an unknown kind cannot be
/// handled correctly and must be refused rather than guessed at.
const PARAM_KINDS: &[&str] = &["filesystem_path", "port", "text", "bool", "enum"];

/// Placeholders the engine fills itself. Kept deliberately tiny: every entry
/// is a promise about the host layout that a template author can rely on.
const BUILTIN_PLACEHOLDERS: &[(&str, &str)] = &[("appdata", nasty_apps::APPDATA_LINK)];

/// The `{{#if …}}` opening directive.
const IF_OPEN_PREFIX: &str = "{{#if ";
/// The `{{/if}}` closing directive.
const IF_CLOSE: &str = "{{/if}}";

/// Resolve the template directory from the environment, falling back to
/// [`DEFAULT_TEMPLATE_DIR`]. Read once at startup into `AppState`.
pub(crate) fn template_dir_from_env() -> PathBuf {
    std::env::var_os(TEMPLATE_DIR_ENV)
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_TEMPLATE_DIR))
}

// ── Metadata schema ───────────────────────────────────────────────────

/// A string the WebUI can render in more than one language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Localized {
    pub en: String,
    pub zh: String,
}

/// One caller-supplied parameter of a template.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateParam {
    /// Placeholder name used in `compose.yaml` (`{{id}}`).
    pub id: String,
    /// One of `filesystem_path`, `port`, `text`, `bool`, `enum`.
    pub kind: String,
    /// Callers must supply a value (a default, when present, is offered
    /// instead of failing).
    #[serde(default)]
    pub required: bool,
    pub label: Localized,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<Localized>,
    /// Value used when the caller omits the parameter. Strings may contain
    /// the engine-provided `{{appdata}}` placeholder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    /// `text` only: a regular expression the value must match in full.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    /// `enum` only: the accepted values.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<String>,
}

/// A published container port, tied to the parameter that chooses the host
/// side of the mapping.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplatePort {
    /// Parameter holding the host port.
    pub param: String,
    /// Container-side port. For a parameter that sets both sides (LinuxServer.io
    /// images require host == container) this is the container-side default.
    pub container: u32,
    /// `tcp` or `udp`.
    pub protocol: String,
    pub label: Localized,
}

/// A bind mount, tied to the parameter that chooses the host directory.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateVolume {
    /// Parameter holding the host directory.
    pub param: String,
    /// Absolute path inside the container.
    pub container: String,
}

/// `template.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateMetadata {
    pub id: String,
    /// Template revision. Bump it when the compose body or the parameter list
    /// changes in a way an operator should notice.
    pub version: u32,
    pub name: Localized,
    pub description: Localized,
    pub category: String,
    pub icon: String,
    /// Upstream project page, for the "what am I installing" link.
    pub upstream: String,
    /// Acceleration this template actually wires up, e.g. `["intel"]` for a
    /// `/dev/dri` passthrough. Empty when the template ships none — it is a
    /// statement of capability, not of what the app supports in principle.
    #[serde(default)]
    pub hardware_accel: Vec<String>,
    pub params: Vec<TemplateParam>,
    #[serde(default)]
    pub ports: Vec<TemplatePort>,
    #[serde(default)]
    pub volumes: Vec<TemplateVolume>,
    /// Operator-facing caveats. Every template that has one says so here
    /// rather than leaving the UI to guess.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<Localized>,
}

// ── RPC request/result types ──────────────────────────────────────────

/// Params of `apps.template.install`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateInstallRequest {
    /// Template id (the `id` from `template.json`; the directory name is
    /// accepted too).
    pub id: String,
    /// Name for the deployed app (`[a-z0-9][a-z0-9_-]{0,62}`). Defaults to the
    /// template id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Parameter values, keyed by parameter id. An omitted parameter falls back
    /// to its default; a required parameter with neither is refused.
    #[serde(default)]
    pub params: BTreeMap<String, Value>,
    /// Put the app's data in a dedicated bcachefs subvolume. Omitted means "keep
    /// binding the host directories the parameters name", which is what every
    /// template did before provisioning existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subvolume: Option<SubvolumeProvisioning>,
    /// Bind a snapshot retention policy to the provisioned subvolume. Requires
    /// `subvolume.create`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_policy: Option<PolicyProvisioning>,
    /// Also snapshot the provisioned subvolume on a schedule. Requires
    /// `subvolume.create`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_snapshot: Option<ScheduledSnapshotProvisioning>,
}

impl TemplateInstallRequest {
    /// Does this request ask for storage provisioning at all?
    ///
    /// Drives two decisions: whether the stronger authorization gate applies, and
    /// whether the host is inspected for a target filesystem. A `subvolume` block
    /// with `create: false` is not provisioning — it is the caller spelling out
    /// "don't", and it leaves the plain install path untouched.
    pub(crate) fn provisions_storage(&self) -> bool {
        self.subvolume
            .as_ref()
            .is_some_and(|subvolume| subvolume.create)
            || self.snapshot_policy.is_some()
            || self.scheduled_snapshot.is_some()
    }
}

/// `subvolume` — give the app its own subvolume.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SubvolumeProvisioning {
    /// Create the dedicated subvolume and move the data parameters into it.
    pub create: bool,
    /// Subvolume name. Defaults to `app-<sanitised app name>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Hard quota for the subvolume, in bytes. Omitted means no limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota_bytes: Option<u64>,
    /// Use an existing subvolume of that name instead of refusing it. Defaults to
    /// `false`: silently adopting somebody's data would be the wrong default for
    /// a one-click install.
    #[serde(default)]
    pub reuse_existing: bool,
}

/// `snapshot_policy` — the retention rule bound to the new subvolume.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct PolicyProvisioning {
    /// Keep the newest N snapshots unconditionally.
    pub keep_last: u32,
    /// Keep the newest snapshot of each of the N most recent days that have one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_daily: Option<u32>,
    /// Same, per ISO week.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_weekly: Option<u32>,
    /// Same, per calendar month.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_monthly: Option<u32>,
}

/// `scheduled_snapshot` — a scheduler task that snapshots the new subvolume.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ScheduledSnapshotProvisioning {
    /// Existing scheduler grammar: `every <N>m|h|d`, `daily HH:MM`,
    /// `weekly <day> HH:MM` (UTC).
    pub schedule: String,
}

/// One row of `apps.template.list`.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct TemplateListing {
    /// Template id, or the directory name when `template.json` could not be
    /// parsed.
    pub id: String,
    /// Directory name under the templates root.
    pub slug: String,
    /// False when `problems` is non-empty — the row is still listed.
    pub valid: bool,
    /// Everything wrong with this template. Empty when `valid`.
    pub problems: Vec<String>,
    /// The parsed metadata, or absent when `template.json` did not parse.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<TemplateMetadata>,
}

/// Result of `apps.template.get`.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct TemplateDetail {
    pub id: String,
    pub slug: String,
    pub valid: bool,
    pub problems: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<TemplateMetadata>,
    /// The compose body with placeholders still in place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compose: Option<String>,
    /// Every parameter that declares a default, resolved (engine placeholders
    /// expanded, numbers and booleans normalized).
    pub defaults: BTreeMap<String, Value>,
}

/// Result of `apps.template.install`.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct InstallTemplateResult {
    /// Name of the app that was created.
    pub name: String,
    /// Template it came from.
    pub template_id: String,
    /// Template revision (`TemplateMetadata.version`) that was installed.
    pub template_version: u32,
    /// The resolved parameter map the compose document was rendered from.
    /// Persisted with the app, and returned so the caller can show exactly what
    /// was used.
    pub params: BTreeMap<String, Value>,
    /// The exact compose document handed to the deploy pipeline. This is what
    /// the UI shows as "what got deployed" — it is not re-rendered on read.
    pub compose: String,
    /// What was provisioned for this app, or absent for a plain install. The
    /// WebUI renders it so the operator can see the subvolume path and the
    /// retention rule the install actually bound.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provisioning: Option<ProvisionedStorage>,
}

/// Params of `apps.template.update`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateUpdateRequest {
    /// Name of the installed app to re-deploy.
    pub name: String,
}

/// Result of `apps.template.update`.
///
/// Diff-friendly on purpose: the caller gets the parameters that were used, the
/// versions on both sides, and one warning line per drift, instead of having to
/// read the deployed compose document to find out what changed.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct UpdateTemplateResult {
    /// Name of the app that was re-deployed.
    pub name: String,
    /// Template it was re-rendered from.
    pub template_id: String,
    /// The template revision in the library that was used now.
    pub template_version: u32,
    /// Revision recorded when the app was installed, when the record has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stored_template_version: Option<u32>,
    /// True when the library's revision differs from the recorded one.
    pub version_changed: bool,
    /// One line per thing the operator should read before assuming the update
    /// was a no-op (a version bump, an unrecorded version).
    pub warnings: Vec<String>,
    /// The parameter values the template was re-rendered with — the stored
    /// install parameters, never the template's defaults.
    pub params: BTreeMap<String, Value>,
    /// The exact compose document handed to the deploy pipeline.
    pub compose: String,
}

/// The storage an install provisioned, exactly as it ended up on disk.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub(crate) struct ProvisionedStorage {
    /// Filesystem that owns the subvolume.
    pub filesystem: String,
    /// Subvolume name.
    pub subvolume: String,
    /// Absolute path of the subvolume (`/fs/<filesystem>/<subvolume>`).
    pub path: String,
    /// Quota that was requested, in bytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_bytes: Option<u64>,
    /// False when an existing subvolume was reused (`reuse_existing: true`).
    pub created: bool,
    /// Parameter id → the host path it was rewritten to inside the subvolume.
    /// This is the record of where each data parameter now lives.
    pub data_paths: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_policy: Option<ProvisionedPolicy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_snapshot: Option<ProvisionedSchedule>,
}

/// The retention rule that was stored for the new subvolume.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub(crate) struct ProvisionedPolicy {
    pub keep_last: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_daily: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_weekly: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_monthly: Option<u32>,
    /// The whole rule in one line (`keep_last=7,keep_daily=7,…`), so the UI can
    /// show exactly what was bound without re-deriving it.
    pub rule: String,
}

/// The scheduler task that was created for the new subvolume.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub(crate) struct ProvisionedSchedule {
    pub task_id: String,
    pub name: String,
    pub schedule: String,
}

// ── Loaded library ────────────────────────────────────────────────────

/// One template directory, parsed as far as it can be.
#[derive(Debug, Clone)]
pub(crate) struct LoadedTemplate {
    pub slug: String,
    pub metadata: Option<TemplateMetadata>,
    pub compose: Option<String>,
    pub problems: Vec<String>,
}

impl LoadedTemplate {
    /// Metadata id when it parsed, else the directory name — so a broken
    /// template still has a stable handle in the list.
    pub(crate) fn id(&self) -> &str {
        self.metadata
            .as_ref()
            .map(|metadata| metadata.id.as_str())
            .unwrap_or(self.slug.as_str())
    }

    pub(crate) fn valid(&self) -> bool {
        self.problems.is_empty()
    }

    fn listing(&self) -> TemplateListing {
        TemplateListing {
            id: self.id().to_string(),
            slug: self.slug.clone(),
            valid: self.valid(),
            problems: self.problems.clone(),
            template: self.metadata.clone(),
        }
    }
}

/// Every template found in one directory.
#[derive(Debug, Clone)]
pub(crate) struct TemplateLibrary {
    pub templates: Vec<LoadedTemplate>,
}

impl TemplateLibrary {
    /// Read `dir` and parse every template below it. A template that fails to
    /// load is kept, with its problems, so the UI can show it as broken
    /// instead of silently losing it. A missing directory is an empty library.
    pub(crate) async fn load(dir: impl AsRef<Path>) -> Self {
        let dir = dir.as_ref().to_path_buf();
        let mut templates = Vec::new();
        let mut entries = match tokio::fs::read_dir(&dir).await {
            Ok(mut reader) => {
                let mut entries = Vec::new();
                loop {
                    match reader.next_entry().await {
                        Ok(Some(entry)) => entries.push(entry),
                        Ok(None) => break,
                        Err(error) => {
                            tracing::warn!(
                                "app templates: reading {} failed part-way: {error}",
                                dir.display()
                            );
                            break;
                        }
                    }
                }
                entries
            }
            Err(error) => {
                if error.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!("app templates: cannot read {}: {error}", dir.display());
                }
                return Self { templates };
            }
        };
        entries.sort_by_key(|entry| entry.file_name());

        // `id` -> slug of the first template that claimed it, so a duplicate
        // is reported on the later one without hiding either.
        let mut claimed: BTreeMap<String, String> = BTreeMap::new();
        for entry in entries {
            let path = entry.path();
            let is_dir = tokio::fs::metadata(&path)
                .await
                .map(|metadata| metadata.is_dir())
                .unwrap_or(false);
            if !is_dir {
                continue;
            }
            let slug = entry.file_name().to_string_lossy().to_string();
            let mut problems = Vec::new();

            let metadata = match read_template_file(&path.join("template.json")).await {
                Ok(text) => match serde_json::from_str::<TemplateMetadata>(&text) {
                    Ok(metadata) => Some(metadata),
                    Err(error) => {
                        problems.push(format!("template.json: {error}"));
                        None
                    }
                },
                Err(error) => {
                    problems.push(error);
                    None
                }
            };
            let compose = match read_template_file(&path.join("compose.yaml")).await {
                Ok(text) => Some(text),
                Err(error) => {
                    problems.push(error);
                    None
                }
            };

            if let Some(metadata) = &metadata {
                if metadata.id != slug {
                    problems.push(format!(
                        "template id '{}' does not match its directory name '{slug}'",
                        metadata.id
                    ));
                }
                match claimed.get(&metadata.id) {
                    Some(previous) => problems.push(format!(
                        "duplicate template id '{}' (also declared by '{previous}')",
                        metadata.id
                    )),
                    None => {
                        claimed.insert(metadata.id.clone(), slug.clone());
                    }
                }
            }
            if let (Some(metadata), Some(compose)) = (&metadata, &compose) {
                problems.extend(validate_template(metadata, compose));
            }

            templates.push(LoadedTemplate {
                slug,
                metadata,
                compose,
                problems,
            });
        }
        Self { templates }
    }

    /// The template a caller named. The id is the published handle; the
    /// directory name is accepted so a broken template can still be inspected
    /// by slug.
    pub(crate) fn find(&self, id: &str) -> Option<&LoadedTemplate> {
        self.templates
            .iter()
            .find(|template| template.id() == id || template.slug == id)
    }

    pub(crate) fn listings(&self) -> Vec<TemplateListing> {
        self.templates.iter().map(LoadedTemplate::listing).collect()
    }

    pub(crate) fn detail(&self, id: &str) -> Option<TemplateDetail> {
        let template = self.find(id)?;
        Some(TemplateDetail {
            id: template.id().to_string(),
            slug: template.slug.clone(),
            valid: template.valid(),
            problems: template.problems.clone(),
            template: template.metadata.clone(),
            compose: template.compose.clone(),
            defaults: template
                .metadata
                .as_ref()
                .map(resolved_defaults)
                .unwrap_or_default(),
        })
    }
}

/// Read one template file, with a size cap and a message that names the file.
async fn read_template_file(path: &Path) -> Result<String, String> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());
    let metadata = match tokio::fs::metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("missing {name}"));
        }
        Err(error) => return Err(format!("{name}: {error}")),
    };
    if !metadata.is_file() {
        return Err(format!("{name}: not a regular file"));
    }
    if metadata.len() > MAX_TEMPLATE_FILE_BYTES {
        return Err(format!(
            "{name}: larger than {MAX_TEMPLATE_FILE_BYTES} bytes — refusing to read it"
        ));
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|error| format!("{name}: {error}"))?;
    String::from_utf8(bytes).map_err(|_| format!("{name}: not valid UTF-8"))
}

// ── Template self-validation ──────────────────────────────────────────

/// Everything wrong with one template's metadata/compose pair. Every finding
/// is a `problems` entry; none of them stop the library from loading.
fn validate_template(metadata: &TemplateMetadata, compose: &str) -> Vec<String> {
    let mut problems = Vec::new();

    if !is_param_id(&metadata.id) {
        problems.push(format!(
            "id '{}' must match [a-z][a-z0-9_]* so it is usable as an app name",
            metadata.id
        ));
    }
    if metadata.version == 0 {
        problems.push("version must be 1 or greater".to_string());
    }
    if metadata.category.trim().is_empty() {
        problems.push("category must not be empty".to_string());
    }
    if metadata.icon.trim().is_empty() {
        problems.push("icon must not be empty".to_string());
    }
    if !(metadata.upstream.starts_with("https://") || metadata.upstream.starts_with("http://")) {
        problems.push(format!(
            "upstream '{}' must be an http(s) URL",
            metadata.upstream
        ));
    }
    if metadata.name.en.trim().is_empty() || metadata.name.zh.trim().is_empty() {
        problems.push("name must have non-empty en and zh strings".to_string());
    }

    let mut declared: BTreeMap<&str, &TemplateParam> = BTreeMap::new();
    for param in &metadata.params {
        if !is_param_id(&param.id) {
            problems.push(format!(
                "parameter '{}' must match [a-z][a-z0-9_]*",
                param.id
            ));
            continue;
        }
        if BUILTIN_PLACEHOLDERS
            .iter()
            .any(|(name, _value)| *name == param.id)
        {
            problems.push(format!(
                "parameter '{}' shadows an engine-provided placeholder",
                param.id
            ));
            continue;
        }
        if declared.insert(param.id.as_str(), param).is_some() {
            problems.push(format!("duplicate parameter '{}'", param.id));
        }
        if let Err(problem) = validate_param(param) {
            problems.push(problem);
        }
    }

    for (index, port) in metadata.ports.iter().enumerate() {
        match declared.get(port.param.as_str()) {
            None => problems.push(format!(
                "ports[{index}] refers to parameter '{}' which it does not declare",
                port.param
            )),
            Some(param) if param.kind != "port" => problems.push(format!(
                "ports[{index}] parameter '{}' is a {} parameter, not a port",
                port.param, param.kind
            )),
            Some(_) => {}
        }
        if port.container == 0 || port.container > 65535 {
            problems.push(format!(
                "ports[{index}] container port {} is outside 1..=65535",
                port.container
            ));
        }
        match port.protocol.as_str() {
            "tcp" | "udp" => {}
            other => problems.push(format!(
                "ports[{index}] protocol '{other}' must be tcp or udp"
            )),
        }
    }

    for (index, volume) in metadata.volumes.iter().enumerate() {
        match declared.get(volume.param.as_str()) {
            None => problems.push(format!(
                "volumes[{index}] refers to parameter '{}' which it does not declare",
                volume.param
            )),
            Some(param) if param.kind != "filesystem_path" => problems.push(format!(
                "volumes[{index}] parameter '{}' is a {} parameter, not a filesystem_path",
                volume.param, param.kind
            )),
            Some(_) => {}
        }
        if !volume.container.starts_with('/') {
            problems.push(format!(
                "volumes[{index}] container path '{}' must be absolute",
                volume.container
            ));
        }
    }

    match compose_references(compose) {
        Err(error) => problems.push(format!("compose.yaml: {error}")),
        Ok((placeholders, conditions)) => {
            for name in &placeholders {
                if BUILTIN_PLACEHOLDERS
                    .iter()
                    .any(|(builtin, _value)| builtin == name)
                {
                    continue;
                }
                match declared.get(name.as_str()) {
                    None => problems.push(format!(
                        "compose.yaml references undeclared placeholder '{{{{{name}}}}}'"
                    )),
                    Some(param) => {
                        // An optional parameter without a default has no value
                        // to substitute, so every install of this template
                        // would be refused at render time. Catch it here.
                        if !param.required && param.default.is_none() {
                            problems.push(format!(
                                "compose.yaml uses '{{{{{name}}}}}' but parameter '{name}' is optional and has no default, so it would never resolve"
                            ));
                        }
                    }
                }
            }
            for name in &conditions {
                match declared.get(name.as_str()) {
                    None => problems.push(format!(
                        "compose.yaml uses {{{{#if {name}}}}} but no parameter '{name}' is declared"
                    )),
                    Some(param) if param.kind != "bool" => problems.push(format!(
                        "compose.yaml uses {{{{#if {name}}}}} but parameter '{name}' is a {} parameter, not a bool",
                        param.kind
                    )),
                    Some(_) => {}
                }
            }
            for port in &metadata.ports {
                if !placeholders.contains(&port.param) {
                    problems.push(format!(
                        "ports[] declares parameter '{}' but compose.yaml never substitutes '{{{{{}}}}}'",
                        port.param, port.param
                    ));
                }
            }
            for volume in &metadata.volumes {
                if !placeholders.contains(&volume.param) {
                    problems.push(format!(
                        "volumes[] declares parameter '{}' but compose.yaml never substitutes '{{{{{}}}}}'",
                        volume.param, volume.param
                    ));
                }
            }
        }
    }

    problems
}

/// Per-kind checks on one parameter's declaration (not on a caller's value).
fn validate_param(param: &TemplateParam) -> Result<(), String> {
    if !PARAM_KINDS.contains(&param.kind.as_str()) {
        return Err(format!(
            "parameter '{}' has unknown kind '{}' (expected one of: {})",
            param.id,
            param.kind,
            PARAM_KINDS.join(", ")
        ));
    }
    let default = param.default.as_ref();
    match param.kind.as_str() {
        "port" => {
            if !param.values.is_empty() {
                return Err(format!(
                    "parameter '{}' is a port and cannot declare enum values",
                    param.id
                ));
            }
            if let Some(default) = default {
                parse_port(default)
                    .map_err(|error| format!("parameter '{}': {error}", param.id))?;
            }
        }
        "bool" => {
            if let Some(default) = default
                && !default.is_boolean()
                && !matches!(default, Value::String(text) if text.eq_ignore_ascii_case("true") || text.eq_ignore_ascii_case("false"))
            {
                return Err(format!(
                    "parameter '{}' is a bool with default {} — expected true or false",
                    param.id, default
                ));
            }
        }
        "enum" => {
            if param.values.is_empty() {
                return Err(format!(
                    "parameter '{}' is an enum with no values",
                    param.id
                ));
            }
            if param.pattern.is_some() {
                return Err(format!(
                    "parameter '{}' is an enum and cannot also declare a pattern",
                    param.id
                ));
            }
            if let Some(default) = default {
                let text = scalar_text(default);
                if !param.values.contains(&text) {
                    return Err(format!(
                        "parameter '{}' default '{text}' is not one of its values",
                        param.id
                    ));
                }
            }
        }
        "text" => {
            if !param.values.is_empty() {
                return Err(format!(
                    "parameter '{}' is a text parameter and cannot declare enum values",
                    param.id
                ));
            }
            if let Some(pattern) = &param.pattern {
                let compiled = Regex::new(pattern).map_err(|error| {
                    format!("parameter '{}' has an invalid pattern: {error}", param.id)
                })?;
                if let Some(default) = default {
                    let text = scalar_text(default);
                    if !compiled.is_match(&text) {
                        return Err(format!(
                            "parameter '{}' default '{text}' does not match its pattern {pattern}",
                            param.id
                        ));
                    }
                }
            }
        }
        "filesystem_path" => {
            if !param.values.is_empty() {
                return Err(format!(
                    "parameter '{}' is a filesystem_path and cannot declare enum values",
                    param.id
                ));
            }
            if let Some(default) = default {
                if !matches!(default, Value::String(_)) {
                    return Err(format!(
                        "parameter '{}' is a filesystem_path but its default is not a string",
                        param.id
                    ));
                }
                let resolved = resolve_builtins(&scalar_text(default));
                validate_filesystem_path(&resolved)
                    .map_err(|error| format!("parameter '{}': {error}", param.id))?;
            }
        }
        _ => unreachable!("kind checked against PARAM_KINDS above"),
    }
    Ok(())
}

// ── Caller-parameter validation ───────────────────────────────────────

/// Everything install needs to know before any Docker work happens.
#[derive(Debug, Clone)]
pub(crate) struct PreparedInstall {
    pub name: String,
    pub template_id: String,
    /// The rendered compose body — exactly what the deploy pipeline receives.
    pub compose: String,
    /// Host ports the template publishes, resolved from the caller's values.
    pub ports: Vec<u16>,
    /// Host device paths the rendered compose maps. Best effort: extracted
    /// from the `devices:` mappings so a missing `/dev/dri` is a clear refusal
    /// instead of a Docker error halfway through the deploy.
    pub devices: Vec<String>,
    /// Normalized parameter values the document was rendered from.
    pub params: BTreeMap<String, Value>,
}

/// Validate the caller's parameters, render the compose, and report what the
/// deploy will touch. Pure: no Docker, no host access (parameter paths are
/// checked lexically; the deploy pipeline canonicalizes them itself).
pub(crate) fn prepare(
    template: &LoadedTemplate,
    name: &str,
    supplied: &BTreeMap<String, Value>,
) -> Result<PreparedInstall, Vec<String>> {
    if !template.valid() {
        return Err(template.problems.clone());
    }
    let (Some(metadata), Some(compose)) = (&template.metadata, &template.compose) else {
        return Err(vec![format!(
            "template '{}' has no metadata or compose body",
            template.id()
        )]);
    };

    let mut problems = Vec::new();
    if let Err(error) = nasty_apps::validate_app_name(name) {
        problems.push(error.to_string());
    }
    let params = match resolve_params(metadata, supplied) {
        Ok(params) => params,
        Err(mut found) => {
            problems.append(&mut found);
            return Err(problems);
        }
    };
    if !problems.is_empty() {
        return Err(problems);
    }

    let rendered = render(compose, &params).map_err(|error| vec![error])?;
    let ports = resolved_ports(metadata, &params);
    Ok(PreparedInstall {
        name: name.to_string(),
        template_id: template.id().to_string(),
        compose: rendered.clone(),
        devices: device_sources(&rendered),
        ports,
        params,
    })
}

// ── Update-from-template (pure preparation) ───────────────────────────

/// The official-template link an install persisted, as the update path reads it
/// back from the app record (`App.template_id` / `template_version` /
/// `template_params`).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct StoredTemplateLink {
    pub template_id: String,
    /// Revision the install recorded, when the record has one.
    pub version: Option<u32>,
    /// The resolved parameter map the deployed compose document was rendered
    /// from. Never empty-by-omission: an absent map is a refusal, not defaults.
    pub params: BTreeMap<String, Value>,
}

/// Read the template link off an app record, or explain why the app cannot be
/// updated from a template.
///
/// Pure, so every refusal case is unit-testable without a Docker daemon. The
/// distinction that matters: a *link without parameters* is not an unlinked app
/// (the store still proves where it came from) but it is not updatable either —
/// re-rendering it would have to fall back to the template's defaults, which is
/// exactly the silent reconfiguration that makes an update button worse than no
/// button.
pub(crate) fn stored_template_link(
    app_name: &str,
    template_id: Option<&str>,
    template_version: Option<u32>,
    template_params: Option<&BTreeMap<String, Value>>,
) -> Result<StoredTemplateLink, String> {
    let Some(template_id) = template_id.map(str::trim).filter(|id| !id.is_empty()) else {
        return Err(format!(
            "app '{app_name}' was not installed from an app template, so there is nothing to update it from"
        ));
    };
    let Some(params) = template_params else {
        return Err(format!(
            "app '{app_name}' was installed from app template '{template_id}', but the parameters that install used were not recorded (the app predates update-from-template); reinstall it from the template to make it updatable"
        ));
    };
    Ok(StoredTemplateLink {
        template_id: template_id.to_string(),
        version: template_version,
        params: params.clone(),
    })
}

/// The template an update will re-render, or the refusal that names the app and
/// the template it is missing.
///
/// Pure, so the "the template was removed from the library" case is unit
/// testable without an `AppState`: the refusal is part of the contract, not an
/// implementation detail of the RPC.
pub(crate) fn template_for_update<'a>(
    library: &'a TemplateLibrary,
    app_name: &str,
    link: &StoredTemplateLink,
) -> Result<&'a LoadedTemplate, String> {
    library.find(&link.template_id).ok_or_else(|| {
        format!(
            "app '{app_name}' was installed from app template '{}', which is no longer in the template library; it cannot be updated from a template",
            link.template_id
        )
    })
}

/// Everything `apps.template.update` decides before any Docker work happens.
#[derive(Debug, Clone)]
pub(crate) struct PreparedUpdate {
    pub name: String,
    pub template_id: String,
    /// Revision in the library that is being deployed now.
    pub template_version: u32,
    pub stored_template_version: Option<u32>,
    pub version_changed: bool,
    /// Drift the operator should see (a version bump, an unrecorded version).
    pub warnings: Vec<String>,
    /// The resolved parameters rendered — the STORED values.
    pub params: BTreeMap<String, Value>,
    /// The rendered compose body — exactly what the deploy pipeline receives.
    pub compose: String,
    pub ports: Vec<u16>,
    pub devices: Vec<String>,
}

/// Everything wrong with a stored parameter map, judged against the template as
/// it is NOW. Every finding names the parameter.
///
/// This is the check that turns "the template changed" into an explicit refusal
/// instead of a silently different deployment:
///
///   * a stored parameter the template no longer declares would have to be
///     dropped — refuse and name it;
///   * a required parameter the record does not have cannot be invented — refuse
///     and name it;
///   * a parameter that chooses a host PORT or a host PATH must be present for
///     the same reason: falling back to the template's default is the exact
///     reconfiguration this whole operation exists to avoid.
pub(crate) fn stored_param_problems(
    metadata: &TemplateMetadata,
    stored: &BTreeMap<String, Value>,
) -> Vec<String> {
    let mut problems = Vec::new();
    let declared: BTreeMap<&str, &TemplateParam> = metadata
        .params
        .iter()
        .map(|param| (param.id.as_str(), param))
        .collect();
    for name in stored.keys() {
        if !declared.contains_key(name.as_str()) {
            problems.push(format!(
                "stored parameter '{name}' no longer exists in template '{}' (version {}); refusing to drop it silently",
                metadata.id, metadata.version
            ));
        }
    }
    // Host ports and bind paths are the two things a wrong update changes
    // invisibly, so a missing one is its own refusal with its own wording.
    let port_params: BTreeSet<&str> = metadata
        .ports
        .iter()
        .map(|port| port.param.as_str())
        .collect();
    let volume_params: BTreeSet<&str> = metadata
        .volumes
        .iter()
        .map(|volume| volume.param.as_str())
        .collect();
    for param in &metadata.params {
        if stored.contains_key(&param.id) {
            continue;
        }
        if param.required {
            problems.push(format!(
                "template '{}' now requires parameter '{}', which this app's install did not store; refusing to fall back to the template default",
                metadata.id, param.id
            ));
        } else if port_params.contains(param.id.as_str()) {
            problems.push(format!(
                "stored parameters are missing '{}', which chooses a host port; refusing to fall back to the template default",
                param.id
            ));
        } else if volume_params.contains(param.id.as_str()) {
            problems.push(format!(
                "stored parameters are missing '{}', which chooses a host path; refusing to fall back to the template default",
                param.id
            ));
        }
    }
    problems
}

/// Validate the STORED parameters against the current template and render the
/// compose body the update will deploy. Pure: no Docker, no host access.
///
/// The values rendered are `link.params` — the parameters the install used — so
/// the deployed host ports and bind paths are reproduced rather than reset. A
/// stored value the current template would now refuse (a tightened pattern, a
/// value no longer in an enum, a path rule) is a refusal that names it, because
/// silently substituting the new default would move the app.
pub(crate) fn prepare_update(
    template: &LoadedTemplate,
    name: &str,
    link: &StoredTemplateLink,
) -> Result<PreparedUpdate, Vec<String>> {
    if !template.valid() {
        return Err(template.problems.clone());
    }
    let (Some(metadata), Some(compose)) = (&template.metadata, &template.compose) else {
        return Err(vec![format!(
            "template '{}' has no metadata or compose body",
            template.id()
        )]);
    };

    let mut problems = Vec::new();
    if let Err(error) = nasty_apps::validate_app_name(name) {
        problems.push(error.to_string());
    }
    problems.extend(stored_param_problems(metadata, &link.params));
    if !problems.is_empty() {
        return Err(problems);
    }

    let params = resolve_params(metadata, &link.params)?;
    // `stored_param_problems` already rejected undeclared ids, so every stored
    // value is represented in `params`; assert the property that makes the
    // deployed document reproduce the recorded install rather than the template.
    debug_assert!(
        link.params
            .keys()
            .all(|id| params.contains_key(id.as_str())),
        "a stored parameter was dropped while resolving the update"
    );

    let rendered = render(compose, &params).map_err(|error| vec![error])?;
    let ports = resolved_ports(metadata, &params);
    let stored_template_version = link.version;
    let version_changed = stored_template_version
        .map(|stored| stored != metadata.version)
        .unwrap_or(false);
    let mut warnings = Vec::new();
    match stored_template_version {
        Some(stored) if stored != metadata.version => warnings.push(format!(
            "template '{}' is now version {}; this app was installed from version {stored}. The parameters recorded at install are kept.",
            metadata.id, metadata.version
        )),
        None => warnings.push(format!(
            "the template version this app was installed from was not recorded; deploying version {} from the stored parameters",
            metadata.version
        )),
        _ => {}
    }

    Ok(PreparedUpdate {
        name: name.to_string(),
        template_id: template.id().to_string(),
        template_version: metadata.version,
        stored_template_version,
        version_changed,
        warnings,
        params,
        compose: rendered.clone(),
        devices: device_sources(&rendered),
        ports,
    })
}

/// Normalize and check every parameter value, falling back to defaults.
///
/// Returns *all* problems, not the first: a form with two mistakes should
/// report two.
pub(crate) fn resolve_params(
    metadata: &TemplateMetadata,
    supplied: &BTreeMap<String, Value>,
) -> Result<BTreeMap<String, Value>, Vec<String>> {
    let mut problems = Vec::new();
    let declared: BTreeSet<&str> = metadata
        .params
        .iter()
        .map(|param| param.id.as_str())
        .collect();
    for name in supplied.keys() {
        if !declared.contains(name.as_str()) {
            problems.push(format!(
                "unknown parameter '{name}' for template '{}' (declared: {})",
                metadata.id,
                declaration_list(metadata)
            ));
        }
    }

    let mut resolved = BTreeMap::new();
    for param in &metadata.params {
        let raw = match supplied.get(&param.id).or(param.default.as_ref()) {
            Some(raw) => raw,
            None if param.required => {
                problems.push(format!("missing required parameter '{}'", param.id));
                continue;
            }
            None => continue,
        };
        match normalize_value(param, raw) {
            Ok(value) => {
                resolved.insert(param.id.clone(), value);
            }
            Err(problem) => problems.push(problem),
        }
    }

    // Two parameters that resolve to the same host port would make Docker
    // refuse the deploy with a much less obvious message.
    let mut claimed: BTreeMap<u16, &str> = BTreeMap::new();
    for port in &metadata.ports {
        let Some(value) = resolved.get(&port.param).and_then(Value::as_u64) else {
            continue;
        };
        let port_number = u16::try_from(value).unwrap_or(0);
        if let Some(previous) = claimed.insert(port_number, port.param.as_str())
            && previous != port.param.as_str()
        {
            problems.push(format!(
                "parameters '{previous}' and '{}' both resolve to host port {port_number}",
                port.param
            ));
        }
    }

    if problems.is_empty() {
        Ok(resolved)
    } else {
        Err(problems)
    }
}

/// Coerce one raw value (a caller's value or a declared default) into the
/// normalized JSON value the renderer substitutes.
fn normalize_value(param: &TemplateParam, raw: &Value) -> Result<Value, String> {
    // A caller may paste a default back verbatim, so engine placeholders are
    // expanded here too, not only in `resolved_defaults`.
    let raw = match raw {
        Value::String(text) => Value::String(resolve_builtins(text)),
        other => other.clone(),
    };
    let label = &param.id;
    match param.kind.as_str() {
        "port" => {
            let port = parse_port(&raw).map_err(|error| format!("parameter '{label}': {error}"))?;
            Ok(json!(port))
        }
        "bool" => match &raw {
            Value::Bool(value) => Ok(Value::Bool(*value)),
            Value::String(text) if text.trim().eq_ignore_ascii_case("true") => {
                Ok(Value::Bool(true))
            }
            Value::String(text) if text.trim().eq_ignore_ascii_case("false") => {
                Ok(Value::Bool(false))
            }
            other => Err(format!(
                "parameter '{label}' must be true or false (got {})",
                scalar_text(other)
            )),
        },
        "filesystem_path" => {
            let Value::String(path) = &raw else {
                return Err(format!("parameter '{label}' must be a path string"));
            };
            validate_filesystem_path(path)
                .map_err(|error| format!("parameter '{label}': {error}"))?;
            yaml_scalar_guard(label, path)?;
            Ok(Value::String(path.clone()))
        }
        "enum" => {
            let text = scalar_text(&raw);
            if !param.values.contains(&text) {
                return Err(format!(
                    "parameter '{label}' must be one of {} (got '{text}')",
                    param.values.join(", ")
                ));
            }
            yaml_scalar_guard(label, &text)?;
            Ok(Value::String(text))
        }
        "text" => {
            if raw.is_array() || raw.is_object() || raw.is_null() {
                return Err(format!("parameter '{label}' must be a single text value"));
            }
            let text = scalar_text(&raw);
            if let Some(pattern) = &param.pattern {
                let compiled = Regex::new(pattern).map_err(|error| {
                    format!("parameter '{label}' has an invalid pattern: {error}")
                })?;
                if !compiled.is_match(&text) {
                    return Err(format!(
                        "parameter '{label}' value '{text}' does not match the required pattern {pattern}"
                    ));
                }
            }
            yaml_scalar_guard(label, &text)?;
            Ok(Value::String(text))
        }
        other => Err(format!(
            "parameter '{label}' has unsupported kind '{other}'"
        )),
    }
}

/// Defaults as the UI should show them: normalized, engine placeholders
/// expanded. An invalid default (only possible on an already-broken template)
/// is passed through raw so the operator can still see what was written.
fn resolved_defaults(metadata: &TemplateMetadata) -> BTreeMap<String, Value> {
    let mut defaults = BTreeMap::new();
    for param in &metadata.params {
        let Some(default) = param.default.as_ref() else {
            continue;
        };
        let value = normalize_value(param, default).unwrap_or_else(|_| default.clone());
        defaults.insert(param.id.clone(), value);
    }
    defaults
}

fn declaration_list(metadata: &TemplateMetadata) -> String {
    let ids: Vec<&str> = metadata
        .params
        .iter()
        .map(|param| param.id.as_str())
        .collect();
    join_or_none(&ids)
}

fn join_or_none(items: &[&str]) -> String {
    if items.is_empty() {
        "none".to_string()
    } else {
        items.join(", ")
    }
}

/// Ports the template publishes, in the order the metadata lists them.
fn resolved_ports(metadata: &TemplateMetadata, params: &BTreeMap<String, Value>) -> Vec<u16> {
    let mut ports = Vec::new();
    for port in &metadata.ports {
        let Some(value) = params.get(&port.param).and_then(Value::as_u64) else {
            continue;
        };
        if let Ok(port_number) = u16::try_from(value)
            && !ports.contains(&port_number)
        {
            ports.push(port_number);
        }
    }
    ports
}

/// Parse a port value (JSON number or a numeric string) and bound-check it.
/// The bound is the required 1..=65535: port 0 means "any free port" to
/// Docker, which is not something a one-click template should silently do.
fn parse_port(raw: &Value) -> Result<u16, String> {
    let parsed = match raw {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    };
    match parsed {
        Some(value) if (1..=65535).contains(&value) => Ok(value as u16),
        _ => Err(format!(
            "must be a port between 1 and 65535 (got {})",
            scalar_text(raw)
        )),
    }
}

/// Reject a filesystem_path that is not absolute or that would leave `/fs`.
///
/// This is the same shape as the file-browser's boundary check
/// (`main.rs::safe_path`): absolute, no `..`, and inside the files tree.
/// `APPDATA_LINK` is allowed as well because it is the stable symlink onto the
/// appdata subvolume that every compose bind uses. Existence is not required —
/// the deploy pipeline pre-creates a missing directory — and the canonical
/// re-check (symlink escapes) happens there, in `nasty-apps`, before anything
/// is created or chowned.
fn validate_filesystem_path(value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err("path must not be empty".to_string());
    }
    if !value.starts_with('/') {
        return Err(format!("'{value}' is not an absolute path"));
    }
    if value.contains('\\') {
        return Err(format!(
            "'{value}' contains a backslash; use '/' separators"
        ));
    }
    let path = Path::new(value);
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(format!(
            "'{value}' contains '..' and could escape the filesystem root"
        ));
    }
    let normalized: PathBuf = path.components().collect();
    let normalized = normalized.to_string_lossy().to_string();
    if normalized == "/" {
        return Err("'/' (the host root) is not a valid target".to_string());
    }
    let appdata_root = nasty_apps::APPDATA_LINK;
    if normalized == "/fs" || normalized == appdata_root {
        return Err(format!(
            "'{normalized}' is a filesystem root, not a directory inside one"
        ));
    }
    if normalized.starts_with("/var/lib/nasty") {
        return Err(format!("'{value}' targets engine state"));
    }
    let under_appdata = format!("{appdata_root}/");
    if !(normalized.starts_with("/fs/") || normalized.starts_with(&under_appdata)) {
        return Err(format!(
            "'{value}' is outside /fs and {appdata_root}, the only host locations an app may bind"
        ));
    }
    Ok(())
}

/// A value is substituted into a YAML document as literal text. Quotes,
/// backslashes and control characters would let a caller change the document
/// structure instead of just filling in a value, so they are refused.
fn yaml_scalar_guard(label: &str, text: &str) -> Result<(), String> {
    if text
        .chars()
        .any(|character| character == '"' || character == '\\' || character.is_control())
    {
        return Err(format!(
            "parameter '{label}' contains a quote, backslash or control character, which would change the rendered YAML document"
        ));
    }
    Ok(())
}

/// Expand the engine-provided placeholders a template author may use in a
/// parameter default or value.
fn resolve_builtins(text: &str) -> String {
    let mut resolved = text.to_string();
    for (name, value) in BUILTIN_PLACEHOLDERS {
        resolved = resolved.replace(&format!("{{{{{name}}}}}"), value);
    }
    resolved
}

/// Text form of a JSON scalar, as it will appear in the compose document.
fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn is_param_id(candidate: &str) -> bool {
    let mut characters = candidate.chars();
    match characters.next() {
        Some(first) if first.is_ascii_lowercase() => {}
        _ => return false,
    }
    characters.all(|character| {
        character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
    })
}

// ── Rendering ─────────────────────────────────────────────────────────

/// Render `compose` with `values`, honouring `{{#if}}`/`{{/if}}` blocks.
///
/// Any `{{…}}` left without a value is an error naming it — a template that
/// half-renders is never deployed.
pub(crate) fn render(compose: &str, values: &BTreeMap<String, Value>) -> Result<String, String> {
    let mut rendered = String::with_capacity(compose.len());
    // One frame per open `{{#if}}`; a frame is false when it or any enclosing
    // block is false, so nesting behaves the obvious way.
    let mut include: Vec<bool> = Vec::new();
    for line in compose.split_inclusive('\n') {
        let trimmed = line.trim();
        if let Some(name) = if_directive(trimmed) {
            let enabled = match values.get(name) {
                Some(Value::Bool(enabled)) => *enabled,
                Some(_) => {
                    return Err(format!(
                        "{{{{#if {name}}}}} needs true/false, but parameter '{name}' is not a bool"
                    ));
                }
                None => {
                    return Err(format!(
                        "{{{{#if {name}}}}} names parameter '{name}', which has no value"
                    ));
                }
            };
            let enclosing = include.last().copied().unwrap_or(true);
            include.push(enclosing && enabled);
            continue;
        }
        if trimmed == IF_CLOSE {
            if include.pop().is_none() {
                return Err("{{/if}} without a matching {{#if}}".to_string());
            }
            continue;
        }
        if !include.last().copied().unwrap_or(true) {
            continue;
        }
        rendered.push_str(&substitute(line, values)?);
    }
    if !include.is_empty() {
        return Err("a {{#if}} block is never closed with {{/if}}".to_string());
    }
    Ok(rendered)
}

/// Replace every `{{name}}` in one line. Values are inserted verbatim and are
/// never re-scanned.
fn substitute(line: &str, values: &BTreeMap<String, Value>) -> Result<String, String> {
    if !line.contains("{{") {
        return Ok(line.to_string());
    }
    let mut out = String::with_capacity(line.len());
    let mut cursor = 0;
    while let Some((start, end, inner)) = next_placeholder(line, cursor)? {
        out.push_str(&line[cursor..start]);
        match lookup(values, &inner) {
            Some(value) => out.push_str(&scalar_text(&value)),
            None => {
                return Err(format!(
                    "compose placeholder '{{{{{inner}}}}}' was not substituted — the template declares no value for it"
                ));
            }
        }
        cursor = end;
    }
    out.push_str(&line[cursor..]);
    Ok(out)
}

fn lookup(values: &BTreeMap<String, Value>, name: &str) -> Option<Value> {
    if let Some(value) = values.get(name) {
        return Some(value.clone());
    }
    BUILTIN_PLACEHOLDERS
        .iter()
        .find(|(builtin, _value)| *builtin == name)
        .map(|(_name, value)| Value::String((*value).to_string()))
}

/// Find the next `{{…}}` at or after `from`, returning `(start, end, inner)`.
fn next_placeholder(text: &str, from: usize) -> Result<Option<(usize, usize, String)>, String> {
    let Some(start) = text[from..].find("{{").map(|index| from + index) else {
        return Ok(None);
    };
    let inner_start = start + 2;
    let Some(offset) = text[inner_start..].find("}}") else {
        return Err(format!(
            "unterminated '{{{{' at byte {start} of the compose line"
        ));
    };
    let end = inner_start + offset;
    Ok(Some((start, end + 2, text[inner_start..end].to_string())))
}

/// `{{#if name}}` on a line of its own.
fn if_directive(trimmed_line: &str) -> Option<&str> {
    let rest = trimmed_line.strip_prefix(IF_OPEN_PREFIX)?;
    let name = rest.strip_suffix("}}")?.trim();
    if name.is_empty() || !is_param_id(name) {
        return None;
    }
    Some(name)
}

/// Every placeholder and every `{{#if}}` condition the compose body uses.
/// Errors are authoring mistakes (malformed or unterminated placeholders,
/// unbalanced blocks), reported with a line number.
fn compose_references(compose: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let mut placeholders: Vec<String> = Vec::new();
    let mut conditions: Vec<String> = Vec::new();
    let mut depth = 0usize;
    for (index, line) in compose.lines().enumerate() {
        let number = index + 1;
        let trimmed = line.trim();
        if let Some(name) = if_directive(trimmed) {
            if !conditions.iter().any(|seen| seen == name) {
                conditions.push(name.to_string());
            }
            depth += 1;
            continue;
        }
        if trimmed == IF_CLOSE {
            if depth == 0 {
                return Err(format!("line {number}: {IF_CLOSE} without {{#if}}"));
            }
            depth -= 1;
            continue;
        }
        let mut cursor = 0;
        while let Some((start, end, inner)) =
            next_placeholder(line, cursor).map_err(|error| format!("line {number}: {error}"))?
        {
            let _ = start;
            if inner.starts_with('#') || inner == "/if" {
                return Err(format!(
                    "line {number}: the '{{{{{inner}}}}}' directive must be on a line by itself"
                ));
            }
            if !is_param_id(&inner) {
                return Err(format!(
                    "line {number}: malformed placeholder '{{{{{inner}}}}}' (expected a parameter id)"
                ));
            }
            if !placeholders.contains(&inner) {
                placeholders.push(inner);
            }
            cursor = end;
        }
    }
    if depth != 0 {
        return Err("a {{#if}} block is never closed with {{/if}}".to_string());
    }
    Ok((placeholders, conditions))
}

/// Host device paths mapped by a rendered compose body. Best effort, and
/// deliberately narrow: it only recognises `devices:` mappings (inline or as a
/// `- "/host:/container"` list), which is where a container gets access to a
/// host device. Anything it misses is caught by Docker at start time.
fn device_sources(compose: &str) -> Vec<String> {
    let mut devices: Vec<String> = Vec::new();
    let mut in_devices = false;
    let mut devices_indent = 0usize;
    for raw in compose.lines() {
        let line = raw.trim_end();
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if let Some(rest) = trimmed.strip_prefix("devices:") {
            in_devices = true;
            devices_indent = indent;
            let rest = rest.trim();
            if let Some(inline) = rest.strip_prefix('[') {
                for item in inline.trim_end_matches(']').split(',') {
                    push_device(item, &mut devices);
                }
                in_devices = false;
            }
            continue;
        }
        if !in_devices {
            continue;
        }
        if indent < devices_indent || (indent == devices_indent && !trimmed.starts_with('-')) {
            in_devices = false;
            continue;
        }
        if let Some(item) = trimmed.strip_prefix('-') {
            push_device(item, &mut devices);
        }
    }
    devices
}

fn push_device(spec: &str, devices: &mut Vec<String>) {
    let spec = spec.trim().trim_matches('"').trim_matches('\'');
    let host = spec.split(':').next().unwrap_or_default().trim();
    if host.starts_with('/') && !devices.iter().any(|seen| seen == host) {
        devices.push(host.to_string());
    }
}

// ── Refusals shared with the install path ─────────────────────────────

/// The refusal for a port that another app or a system listener already owns,
/// or `None` when nothing conflicts.
fn port_conflict_refusal(conflicts: &[nasty_apps::PortConflict]) -> Option<String> {
    let conflict = conflicts.first()?;
    Some(format!(
        "port {} is already in use by {} — choose another one",
        conflict.port, conflict.used_by
    ))
}

/// The refusal for a device the rendered compose maps but the host does not
/// have, or `None` when every device exists.
fn device_refusal(missing: &[nasty_apps::DeviceMissing]) -> Option<String> {
    let device = missing.first()?;
    Some(if device.parent_exists {
        format!(
            "device '{}' does not exist on this host (its parent directory does, so the driver may not be loaded) — turn the passthrough off or load the driver",
            device.path
        )
    } else {
        format!(
            "device '{}' does not exist on this host — turn the passthrough off",
            device.path
        )
    })
}

/// The refusal for a bind source inside an unmounted `/fs/<name>`, or `None`
/// when every source is usable. Ownership mismatches are not refused: the
/// deploy pipeline pre-creates and chowns missing directories itself.
fn volume_refusal(mismatches: &[nasty_apps::VolumeMismatch]) -> Option<String> {
    let mismatch = mismatches
        .iter()
        .find(|mismatch| mismatch.filesystem_missing)?;
    Some(format!(
        "volume source '{}' is not on a mounted filesystem — pick a directory that exists under /fs",
        mismatch.host_path
    ))
}

// ── Storage provisioning ──────────────────────────────────────────────
//
// A template install can optionally give the app a subvolume of its own instead
// of a plain host directory. That is the thing a storage appliance can offer and
// a Docker one-click page cannot: the app's data gets its own quota, its own
// snapshot lineage and its own retention policy.
//
// Everything in this section up to [`plan_provisioning`] is pure: it is handed
// the facts `install` read from the host and either refuses the whole request or
// produces a plan the rest of the install follows mechanically.

/// Prefix every derived subvolume name carries, so a subvolume created by a
/// template install is recognisable as one.
pub(crate) const SUBVOLUME_PREFIX: &str = "app-";

/// Hard ceiling on a provisioned quota in bytes. `nasty-storage` enforces the
/// same ceiling itself (a filesystem subvolume's quota is requested through
/// `volsize_bytes`); checking it here turns "the subvolume was created and then
/// the quota was refused" into "nothing was created".
pub(crate) const MAX_QUOTA_BYTES: u64 = 256 * 1024 * 1024 * 1024 * 1024;

/// Longest accepted subvolume name, matching `nasty-storage`'s own bound.
const MAX_SUBVOLUME_NAME_BYTES: usize = 200;

/// Registry roles of the two operations storage provisioning performs.
///
/// Mirrored here so the authorization requirement can be computed without
/// building the whole registry (which walks every `JsonSchema` type in the
/// workspace). The test `the_provisioning_gate_is_the_strongest_of_the_two_registry_roles`
/// compares these constants to `registry::build_full_registry`, so the mirror
/// cannot drift.
const SUBVOLUME_CREATE_ROLE: MethodRole = MethodRole::Operator;
const SNAPSHOT_POLICY_SET_ROLE: MethodRole = MethodRole::Operator;

/// The access level a `MethodRole` implies for an RPC caller.
fn access_for_role(role: MethodRole) -> EndpointAccess {
    match role {
        MethodRole::Any => EndpointAccess::Read,
        MethodRole::Operator => EndpointAccess::Mutation,
        MethodRole::Admin => EndpointAccess::RootEquivalent,
    }
}

fn role_rank(role: MethodRole) -> u8 {
    match role {
        MethodRole::Any => 0,
        MethodRole::Operator => 1,
        MethodRole::Admin => 2,
    }
}

fn access_rank(access: EndpointAccess) -> u8 {
    match access {
        EndpointAccess::Read => 0,
        EndpointAccess::Mutation => 1,
        EndpointAccess::UnscopedMutation => 2,
        EndpointAccess::RootEquivalent => 3,
        // A session-management rule, not a data-access level: it can never be the
        // answer to "what does this operation need".
        EndpointAccess::SelfService | EndpointAccess::PortalFiles => 0,
    }
}

/// The stronger of two roles. `Any < Operator < Admin`.
pub(crate) fn stronger_role(left: MethodRole, right: MethodRole) -> MethodRole {
    if role_rank(left) >= role_rank(right) {
        left
    } else {
        right
    }
}

/// The stronger of two access levels, used to compose the plain install gate with
/// the provisioning requirement. Never returns something weaker than either
/// input.
pub(crate) fn strongest_access(left: EndpointAccess, right: EndpointAccess) -> EndpointAccess {
    if access_rank(left) >= access_rank(right) {
        left
    } else {
        right
    }
}

/// What `subvolume.create` and `snapshot_policy.set` together require — the
/// storage half of a provisioning install, on its own.
pub(crate) fn storage_access() -> EndpointAccess {
    access_for_role(stronger_role(
        SUBVOLUME_CREATE_ROLE,
        SNAPSHOT_POLICY_SET_ROLE,
    ))
}

/// The authorization a template install needs.
///
/// A request that provisions nothing keeps exactly the gate
/// `apps.compose.install` takes (root-equivalent: the deploy writes host files,
/// chowns mount sources and starts containers as root). A request that provisions
/// storage must additionally satisfy [`storage_access`], composed with that gate
/// — so provisioning can only ever raise the requirement, never lower it.
pub(crate) fn required_access(provisions_storage: bool) -> EndpointAccess {
    let compose_lifecycle = EndpointAccess::RootEquivalent;
    if !provisions_storage {
        return compose_lifecycle;
    }
    strongest_access(compose_lifecycle, storage_access())
}

/// Does this request ask for storage provisioning, read from the raw JSON?
///
/// The authorization gate is chosen *before* the payload is parsed, so a caller
/// without the role gets a permission refusal rather than a parse diagnostic.
/// This only selects the gate (and the audit reason); whether the install really
/// provisions anything is decided by
/// [`TemplateInstallRequest::provisions_storage`] after parsing, which is what
/// `install` follows.
pub(crate) fn request_provisions_storage(request: &nasty_common::Request) -> bool {
    let Some(params) = request.params.as_ref() else {
        return false;
    };
    let present = |key: &str| params.get(key).is_some_and(|value| !value.is_null());
    params
        .get("subvolume")
        .and_then(|subvolume| subvolume.get("create"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || present("snapshot_policy")
        || present("scheduled_snapshot")
}

// ── Provisioning plan (pure) ──────────────────────────────────────────

/// The reason a provisioning plan exists: everything the install will do to the
/// host's storage, decided before the first change.
#[derive(Debug, Clone)]
pub(crate) struct ProvisioningPlan {
    /// Filesystem that owns the subvolume.
    pub filesystem: String,
    /// Subvolume name.
    pub subvolume: String,
    /// Absolute path of the subvolume (`/fs/<filesystem>/<subvolume>`).
    pub path: String,
    /// Quota to request, in bytes.
    pub quota_bytes: Option<u64>,
    /// False when an existing subvolume is reused; a reused subvolume is never
    /// deleted if the install later fails.
    pub create_subvolume: bool,
    /// Parameter id → the path the compose will be rendered with.
    pub data_paths: BTreeMap<String, String>,
    /// The retention rule, already validated exactly as `snapshot_policy.set`
    /// would validate it.
    pub policy: Option<crate::router::snapshot_policy::SnapshotPolicy>,
    /// The scheduler task to create.
    pub schedule: Option<ScheduledSnapshotPlan>,
}

impl ProvisioningPlan {
    /// `filesystem/subvolume`, for error messages.
    pub(crate) fn label(&self) -> String {
        format!("{}/{}", self.filesystem, self.subvolume)
    }
}

/// The scheduler task a provisioning plan will create.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ScheduledSnapshotPlan {
    /// Task name (the scheduler's own 100-character rule is applied here).
    pub name: String,
    /// Raw schedule string, validated against the existing grammar.
    pub schedule: String,
    /// `snapshot` action parameters (`filesystem`, `subvolume`, `prefix`).
    pub params: Value,
}

/// The data parameters of a template, resolved: `(param id, host path)`.
fn data_parameters<'a>(
    metadata: &'a TemplateMetadata,
    params: &'a BTreeMap<String, Value>,
) -> Vec<(&'a str, &'a str)> {
    metadata
        .params
        .iter()
        .filter(|param| param.kind == "filesystem_path")
        .filter_map(|param| {
            params
                .get(&param.id)
                .and_then(Value::as_str)
                .map(|path| (param.id.as_str(), path))
        })
        .collect()
}

/// `app-<slug>`: the default subvolume name for an app.
///
/// The app name is already restricted to `[a-z0-9][a-z0-9_-]*` for a *new* app,
/// but the sanitising is kept anyway: it makes the derivation total (an older
/// app name may carry dots or capitals) and it is what a caller sees when the
/// engine picks the name for them.
pub(crate) fn derive_subvolume_name(app_name: &str) -> String {
    let slug = sanitize_name_component(app_name);
    let slug = if slug.is_empty() {
        "app".to_string()
    } else {
        slug
    };
    let mut name = format!("{SUBVOLUME_PREFIX}{slug}");
    if name.len() > MAX_SUBVOLUME_NAME_BYTES {
        name.truncate(MAX_SUBVOLUME_NAME_BYTES);
        while name.ends_with('-') || name.ends_with('.') || name.ends_with('_') {
            name.pop();
        }
    }
    name
}

/// Lowercase ASCII, a single `-` per run of anything else, no leading or trailing
/// `-`. Deliberately stricter than the storage layer: the result becomes a path
/// component of a rendered YAML document.
fn sanitize_name_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        let mapped = match character {
            'a'..='z' | '0'..='9' | '_' => character,
            'A'..='Z' => character.to_ascii_lowercase(),
            other if other.is_ascii_alphanumeric() => other.to_ascii_lowercase(),
            _ => '-',
        };
        if mapped == '-' && (out.is_empty() || out.ends_with('-')) {
            continue;
        }
        out.push(mapped);
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

/// The storage layer's own rules, plus the two this install adds because the name
/// becomes a path component of a rendered YAML document: one path component, and
/// a conservative alphabet.
pub(crate) fn validate_provisioned_subvolume_name(name: &str) -> Result<(), String> {
    if name.trim() != name {
        return Err("must not have leading or trailing whitespace".to_string());
    }
    nasty_storage::subvolume::validate_subvolume_name(name).map_err(|error| error.to_string())?;
    if name.contains('/') {
        return Err("must be one path component (no '/')".to_string());
    }
    let mut characters = name.chars();
    match characters.next() {
        Some(first) if first.is_ascii_lowercase() || first.is_ascii_digit() => {}
        _ => {
            return Err(
                "must start with a lowercase letter or a digit (no leading '.', '-', '_' or '@')"
                    .to_string(),
            );
        }
    }
    if let Some(bad) = characters.find(|character| {
        !(character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || matches!(character, '-' | '_' | '.'))
    }) {
        return Err(format!(
            "contains '{bad}'; only lowercase letters, digits, '-', '_' and '.' are allowed"
        ));
    }
    Ok(())
}

/// The filesystem a data path lives on.
///
/// `/fs/<name>/…` names it directly. `/appdata/…` names the appdata subvolume,
/// whose filesystem only the appliance's own symlink knows — `install` resolves it
/// and passes it in, so this stays pure.
fn data_filesystem(path: &str, appdata_filesystem: Option<&str>) -> Result<String, String> {
    if path.strip_prefix("/appdata").is_some() {
        return appdata_filesystem.map(str::to_string).ok_or_else(|| {
            format!(
                "'{path}' is on the /appdata link, which could not be resolved to a filesystem; \
                 choose a path under /fs/<filesystem>/ instead"
            )
        });
    }
    let rest = path
        .strip_prefix("/fs/")
        .ok_or_else(|| format!("'{path}' is outside /fs"))?;
    let name = rest.split('/').next().unwrap_or_default();
    if name.is_empty() {
        return Err(format!("'{path}' names no filesystem"));
    }
    Ok(name.to_string())
}

/// The part of `path` below its filesystem root, or `None` when the path *is* the
/// root.
fn path_below_filesystem_root(path: &str) -> Option<&str> {
    if let Some(rest) = path.strip_prefix("/appdata") {
        return Some(rest.trim_start_matches('/'));
    }
    let rest = path.strip_prefix("/fs/")?;
    match rest.split_once('/') {
        Some((_filesystem, tail)) => Some(tail),
        None => Some(""),
    }
}

/// Where a data parameter moves to: the same relative location inside the new
/// subvolume.
///
/// `/fs/tank/nextcloud` becomes `/fs/tank/app-nextcloud/nextcloud`, and
/// `/appdata/aria2/data` becomes `/fs/tank/app-aria2/aria2/data`. Keeping the
/// relative path (rather than flattening to a basename) is what makes two data
/// parameters stay two distinct directories instead of colliding.
fn rewrite_data_path(old: &str, subvolume_root: &str) -> String {
    match path_below_filesystem_root(old) {
        Some("") | None => subvolume_root.to_string(),
        Some(relative) => format!("{subvolume_root}/{relative}"),
    }
}

/// Resolve which filesystem a provisioning request would use, refusing every
/// incoherent request before any host lookup happens.
///
/// Returns `Ok(None)` when the request does not provision storage (including the
/// explicit `subvolume: { create: false }` spelling), `Ok(Some(filesystem))` when
/// it does, or every reason it cannot.
pub(crate) fn provisioning_filesystem(
    metadata: &TemplateMetadata,
    params: &BTreeMap<String, Value>,
    request: &TemplateInstallRequest,
    appdata_filesystem: Option<&str>,
) -> Result<Option<String>, Vec<String>> {
    let mut problems = Vec::new();
    let Some(subvolume) = request.subvolume.as_ref() else {
        if request.snapshot_policy.is_some() {
            problems.push(
                "snapshot_policy requires subvolume.create: true — a retention policy needs a \
                 subvolume to apply to"
                    .to_string(),
            );
        }
        if request.scheduled_snapshot.is_some() {
            problems.push(
                "scheduled_snapshot requires subvolume.create: true — there is no subvolume to \
                 snapshot otherwise"
                    .to_string(),
            );
        }
        return if problems.is_empty() {
            Ok(None)
        } else {
            Err(problems)
        };
    };
    if !subvolume.create {
        if request.snapshot_policy.is_some() || request.scheduled_snapshot.is_some() {
            return Err(vec![
                "snapshot_policy and scheduled_snapshot require subvolume.create: true".to_string(),
            ]);
        }
        return Ok(None);
    }

    let data = data_parameters(metadata, params);
    if data.is_empty() {
        return Err(vec![format!(
            "template '{}' declares no resolved filesystem_path parameter, so there is no data to \
             put in a dedicated subvolume",
            metadata.id
        )]);
    }

    let mut filesystem: Option<String> = None;
    for (id, path) in &data {
        match data_filesystem(path, appdata_filesystem) {
            Ok(found) => match &filesystem {
                Some(existing) if existing != &found => problems.push(format!(
                    "parameter '{id}' is on filesystem '{found}', but this app's other data is on \
                     '{existing}'; one subvolume cannot hold both"
                )),
                Some(_) => {}
                None => filesystem = Some(found),
            },
            Err(problem) => problems.push(format!("parameter '{id}': {problem}")),
        }
    }
    if problems.is_empty() {
        Ok(filesystem)
    } else {
        Err(problems)
    }
}

/// Turn the request into a plan, given the filesystem [`provisioning_filesystem`]
/// resolved and the state of that filesystem.
///
/// Refusals are collected rather than short-circuited: a form with a bad name and
/// a quota of zero should name both. Nothing here writes, spawns or awaits.
pub(crate) fn plan_provisioning(
    metadata: &TemplateMetadata,
    app_name: &str,
    params: &BTreeMap<String, Value>,
    request: &TemplateInstallRequest,
    filesystem: &str,
    existing_subvolumes: &[String],
    existing_policy_subvolumes: &[String],
) -> Result<ProvisioningPlan, Vec<String>> {
    let mut problems = Vec::new();
    let subvolume_request = request
        .subvolume
        .as_ref()
        .expect("plan_provisioning is only called for a request with a subvolume block");

    let name = subvolume_request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| derive_subvolume_name(app_name));
    if let Err(problem) = validate_provisioned_subvolume_name(&name) {
        problems.push(format!("subvolume name '{name}': {problem}"));
    }

    if let Some(bytes) = subvolume_request.quota_bytes {
        if bytes == 0 {
            problems.push(
                "quota_bytes must be greater than zero — omit it for an unlimited subvolume"
                    .to_string(),
            );
        } else if bytes > MAX_QUOTA_BYTES {
            problems.push(format!(
                "quota_bytes {bytes} exceeds the maximum of {MAX_QUOTA_BYTES} bytes (256 TiB)"
            ));
        }
    }

    let exists = existing_subvolumes.contains(&name);
    if exists && !subvolume_request.reuse_existing {
        problems.push(format!(
            "subvolume '{name}' already exists on filesystem '{filesystem}'; choose another name \
             or set reuse_existing to true"
        ));
    }
    if exists && subvolume_request.reuse_existing && subvolume_request.quota_bytes.is_some() {
        problems.push(format!(
            "quota_bytes cannot be applied to the reused subvolume '{name}'; change its quota from \
             the Subvolumes page"
        ));
    }

    let mut policy = None;
    if let Some(requested) = &request.snapshot_policy {
        let params = crate::router::snapshot_policy::SetPolicyParams {
            filesystem: filesystem.to_string(),
            subvolume: name.clone(),
            keep_last: requested.keep_last,
            keep_daily: requested.keep_daily,
            keep_weekly: requested.keep_weekly,
            keep_monthly: requested.keep_monthly,
            // A policy that was just created for a new subvolume is armed for
            // the scheduled run; it still deletes nothing until something applies
            // it.
            enabled: true,
        };
        match crate::router::snapshot_policy::prepare_policy(None, &params, Utc::now()) {
            Ok(prepared) => {
                if existing_policy_subvolumes.contains(&name) {
                    problems.push(format!(
                        "a snapshot retention policy already exists for '{filesystem}/{name}'; \
                         refusing to overwrite it"
                    ));
                }
                policy = Some(prepared);
            }
            Err(problem) => problems.push(format!("snapshot policy: {problem}")),
        }
    }

    let mut schedule = None;
    if let Some(requested) = &request.scheduled_snapshot {
        match crate::router::scheduler::Schedule::parse(&requested.schedule) {
            Ok(_) => {
                let task_name = format!("{app_name} snapshots");
                let task_params = json!({
                    "filesystem": filesystem,
                    "subvolume": name,
                    "prefix": snapshot_prefix(app_name),
                });
                let valid = if task_name.chars().count() > 100 {
                    Err("the derived task name is longer than 100 characters".to_string())
                } else {
                    crate::router::scheduler::Action::Snapshot.validate_params(&task_params)
                };
                match valid {
                    Ok(()) => {
                        schedule = Some(ScheduledSnapshotPlan {
                            name: task_name,
                            schedule: requested.schedule.trim().to_string(),
                            params: task_params,
                        })
                    }
                    Err(problem) => problems.push(format!("scheduled snapshot: {problem}")),
                }
            }
            Err(problem) => problems.push(format!("scheduled snapshot: {problem}")),
        }
    }

    if !problems.is_empty() {
        return Err(problems);
    }

    let root = format!("/fs/{filesystem}/{name}");
    let data_paths: BTreeMap<String, String> = data_parameters(metadata, params)
        .into_iter()
        .map(|(id, path)| (id.to_string(), rewrite_data_path(path, &root)))
        .collect();

    Ok(ProvisioningPlan {
        filesystem: filesystem.to_string(),
        subvolume: name,
        path: root,
        quota_bytes: subvolume_request.quota_bytes,
        create_subvolume: !exists,
        data_paths,
        policy,
        schedule,
    })
}

/// The snapshot prefix for a schedule task: the app name, sanitised to the
/// snapshot-name rules (`validate_snapshot_prefix` adds the length and shape
/// checks). App names are already one safe component, so this is a total
/// function that only has to handle the empty case.
fn snapshot_prefix(app_name: &str) -> String {
    let trimmed = app_name.trim();
    if trimmed.is_empty() {
        "scheduled".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Resolve the filesystem behind the engine's `/appdata` link.
///
/// A template whose data parameter defaults to `{{appdata}}/…` names a subvolume,
/// not a filesystem. `canonicalize` resolves the symlink (or confirms the
/// directory) in one step; `read_link` is the fallback for a link that exists but
/// cannot be followed.
async fn appdata_filesystem() -> Option<String> {
    let path = match tokio::fs::canonicalize(nasty_apps::APPDATA_LINK).await {
        Ok(path) => path,
        Err(_) => tokio::fs::read_link(nasty_apps::APPDATA_LINK).await.ok()?,
    };
    let text = path.to_string_lossy();
    let rest = text.strip_prefix("/fs/")?;
    let name = rest.split('/').next()?;
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// Run the post-creation half of a provisioned install, removing the subvolume
/// again when it fails.
///
/// Choice, stated explicitly: a subvolume this install created is **removed**. It
/// was created seconds ago, nothing has been written into it (the deploy that
/// would write is exactly what failed), and leaving an empty `app-…` subvolume
/// behind would make a refused install look half-done in the Subvolumes page. A
/// *reused* subvolume is never removed — it predates this request and may hold
/// data. If the removal itself fails, the error says exactly what was left and
/// why, and is classified as a deploy failure because the appliance is no longer
/// in its pre-request state.
pub(crate) async fn deploy_provisioned<T, D, FutD, R, FutR>(
    plan: &ProvisioningPlan,
    deploy: D,
    remove: R,
) -> Result<T, InstallFailure>
where
    D: FnOnce() -> FutD,
    FutD: Future<Output = Result<T, InstallFailure>>,
    R: FnOnce() -> FutR,
    FutR: Future<Output = Result<(), String>>,
{
    match deploy().await {
        Ok(value) => Ok(value),
        Err(failure) if !plan.create_subvolume => Err(match failure {
            InstallFailure::Refused(message) => InstallFailure::Refused(format!(
                "{message}; the reused subvolume '{}' was left in place",
                plan.label()
            )),
            InstallFailure::Deploy(message) => InstallFailure::Deploy(format!(
                "{message}; the reused subvolume '{}' was left in place",
                plan.label()
            )),
        }),
        Err(failure) => Err(rollback_failure(plan, failure, remove().await)),
    }
}

/// Combine "the install failed" with "the cleanup did or did not work" into the
/// error the caller sees.
pub(crate) fn rollback_failure(
    plan: &ProvisioningPlan,
    failure: InstallFailure,
    cleanup: Result<(), String>,
) -> InstallFailure {
    let refused = matches!(failure, InstallFailure::Refused(_));
    let message = failure.to_string();
    match cleanup {
        Ok(()) => {
            let detail = format!(
                "{message}; the provisioned subvolume '{}' was removed again",
                plan.label()
            );
            if refused {
                InstallFailure::Refused(detail)
            } else {
                InstallFailure::Deploy(detail)
            }
        }
        Err(error) => InstallFailure::Deploy(format!(
            "{message}; the provisioned subvolume '{}' could not be removed and was left in \
             place: {error}",
            plan.label()
        )),
    }
}

// ── Install ───────────────────────────────────────────────────────────

/// Why an install did not happen.
///
/// The RPC layer answers these differently — a refused parameter set is the
/// caller's to fix (`InvalidParams`), a failed deploy is not
/// (`InternalError`) — so the distinction is carried out of the flow instead of
/// being flattened into one string.
#[derive(Debug)]
pub(crate) enum InstallFailure {
    /// Input or template refused before anything was written or pulled.
    Refused(String),
    /// Every check passed and the deploy itself failed.
    Deploy(String),
}

impl std::fmt::Display for InstallFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(message) | Self::Deploy(message) => formatter.write_str(message),
        }
    }
}

/// The compose-install request a template install hands the deploy pipeline.
///
/// Both the plain and the provisioned install path build their request here, so
/// there is exactly one place the engine-side template link enters `nasty-apps`
/// — and one place that a test can assert it is not dropped. The id is the same
/// `prepared.template_id` the install reports back to the caller, and the
/// parameters are exactly the ones the compose document was rendered from
/// (after any provisioning rewrite), so the install result, the deployed
/// document and the persisted `App` record cannot disagree.
///
/// `env_file` / `registry_credential_ids` stay at their historical values: a
/// template install has never sent them.
fn compose_install_request(
    template_id: &str,
    template_version: u32,
    params: &BTreeMap<String, Value>,
    name: &str,
    compose: String,
) -> nasty_apps::InstallComposeRequest {
    nasty_apps::InstallComposeRequest {
        name: name.to_string(),
        compose_file: compose,
        env_file: None,
        registry_credential_ids: None,
        template_id: Some(template_id.to_string()),
        template_version: Some(template_version),
        template_params: Some(params.clone()),
    }
}

/// Validate, render, check the host, and hand the document to the same deploy
/// path `apps.compose.install` uses.
///
/// The checks before the deploy are the reasons a one-click install is worth
/// having: a port that is taken, a device that is not there, a bind source on
/// an unmounted filesystem, and a compose document Docker would reject are all
/// reported before anything is written or pulled.
///
/// # Ordering with storage provisioning
///
/// Every refusal — template, parameters, provisioning plan, ports, devices, bind
/// sources — happens before the first change to the host. Only then, in this
/// order: create the subvolume (a), render the compose against the rewritten
/// paths (b), deploy the app (c), set the retention policy (d), create the
/// scheduled-snapshot task (e). If (a) through (c) fail after the subvolume
/// exists, the subvolume is removed again ([`deploy_provisioned`]); a failure in
/// (d) or (e) leaves the installed app alone and reports exactly what was and was
/// not provisioned, because tearing down a working app to undo one rule would be
/// worse than saying so.
pub(crate) async fn install(
    state: &AppState,
    request: &TemplateInstallRequest,
) -> Result<InstallTemplateResult, InstallFailure> {
    let refused = InstallFailure::Refused;
    let library = TemplateLibrary::load(&state.template_dir).await;
    let template = library
        .find(&request.id)
        .ok_or_else(|| refused(format!("unknown app template '{}'", request.id)))?;
    if !template.valid() {
        return Err(refused(format!(
            "template '{}' is not usable: {}",
            template.id(),
            template.problems.join("; ")
        )));
    }
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| template.id())
        .to_string();
    let prepared = prepare(template, &name, &request.params)
        .map_err(|problems| refused(problems.join("; ")))?;
    let metadata = template
        .metadata
        .as_ref()
        .expect("a valid template carries metadata");
    let compose_template = template
        .compose
        .as_deref()
        .expect("a valid template carries a compose body");
    // The values the document was rendered from are what makes the app
    // updatable later, so they are no longer only journal material: the deploy
    // request carries them into the compose project's sidecar record (see
    // `compose_install_request`). The debug line stays as the install journal.
    tracing::debug!(
        template = %prepared.template_id,
        app = %prepared.name,
        params = ?prepared.params,
        "installing app from official template"
    );

    // ── Storage provisioning: decide everything before changing anything ──
    //
    // `provisioning_filesystem` resolves the target filesystem purely; the two
    // reads below are the only host interaction, and they only answer "does this
    // name already exist" and "is a retention policy already bound". A refusal
    // here leaves the appliance untouched.
    let provisioning = if request.provisions_storage() {
        let appdata = appdata_filesystem().await;
        match provisioning_filesystem(metadata, &prepared.params, request, appdata.as_deref()) {
            Err(problems) => return Err(refused(problems.join("; "))),
            Ok(None) => None,
            Ok(Some(filesystem)) => {
                let existing: Vec<String> = state
                    .subvolumes
                    .list(&filesystem, None)
                    .await
                    .map_err(|error| {
                        refused(format!(
                            "cannot list the subvolumes of filesystem '{filesystem}': {error}"
                        ))
                    })?
                    .into_iter()
                    .map(|subvolume| subvolume.name)
                    .collect();
                let policies: Vec<String> = crate::router::snapshot_policy::service()
                    .filtered(Some(&filesystem), None)
                    .await
                    .into_iter()
                    .map(|policy| policy.subvolume)
                    .collect();
                Some(
                    plan_provisioning(
                        metadata,
                        &prepared.name,
                        &prepared.params,
                        request,
                        &filesystem,
                        &existing,
                        &policies,
                    )
                    .map_err(|problems| refused(problems.join("; ")))?,
                )
            }
        }
    } else {
        None
    };

    // Same security validator the `apps.compose.install` arm runs before it
    // delegates. `allow_unsafe` is true for the same reason it is there: the
    // arm is already root-equivalent gated, and GPU passthrough is a device
    // mapping.
    crate::app_deploy::validate_compose(&prepared.compose, &prepared.name, true)
        .map_err(|error| refused(format!("rendered compose rejected: {error}")))?;

    let checked = state
        .apps
        .check_compose(nasty_apps::CheckComposeRequest {
            compose: prepared.compose.clone(),
        })
        .await;
    if !checked.valid {
        let detail: Vec<String> = checked
            .diagnostics
            .iter()
            .take(5)
            .map(|diagnostic| diagnostic.message.clone())
            .collect();
        return Err(refused(format!(
            "rendered compose is not a valid compose file: {}",
            detail.join("; ")
        )));
    }

    let conflicts = state
        .apps
        .check_ports(nasty_apps::CheckPortsRequest {
            ports: prepared.ports.clone(),
            exclude_app: Some(prepared.name.clone()),
        })
        .await;
    if let Some(refusal) = port_conflict_refusal(&conflicts) {
        return Err(refused(refusal));
    }

    let missing = state
        .apps
        .check_devices(nasty_apps::CheckDevicesRequest {
            paths: prepared.devices.clone(),
        })
        .await;
    if let Some(refusal) = device_refusal(&missing) {
        return Err(refused(refusal));
    }

    let mismatches = state
        .apps
        .check_volumes(nasty_apps::CheckVolumesRequest {
            compose: prepared.compose.clone(),
        })
        .await;
    if let Some(refusal) = volume_refusal(&mismatches) {
        return Err(refused(refusal));
    }

    // `stored_params` is the map the DEPLOYED document was rendered from: the
    // caller's resolved parameters for a plain install, or those with the data
    // paths rewritten into the provisioned subvolume. It is what gets persisted
    // with the app, so a later `apps.template.update` re-renders the same paths
    // instead of the pre-provisioning ones.
    let (app, compose, provisioned, stored_params) = match provisioning {
        None => {
            let app = state
                .apps
                .compose_install(compose_install_request(
                    &prepared.template_id,
                    metadata.version,
                    &prepared.params,
                    &prepared.name,
                    prepared.compose.clone(),
                ))
                .await
                .map_err(|error| InstallFailure::Deploy(error.to_string()))?;
            (app, prepared.compose.clone(), None, prepared.params.clone())
        }
        Some(plan) => {
            // (a) The subvolume, or the reuse check. Nothing has been written to
            // the filesystem by this install yet.
            if plan.create_subvolume {
                let created = state
                    .subvolumes
                    .create(
                        nasty_storage::subvolume::CreateSubvolumeRequest {
                            filesystem: plan.filesystem.clone(),
                            name: plan.subvolume.clone(),
                            subvolume_type: nasty_storage::subvolume::SubvolumeType::Filesystem,
                            // For a filesystem subvolume this is the project-quota
                            // limit; `nasty-storage` rounds it to KiB and applies
                            // it through the project quota it always assigns.
                            volsize_bytes: plan.quota_bytes,
                            compression: None,
                            comments: Some(format!("ATNAS app: {}", prepared.name)),
                            direct_io: None,
                            foreground_target: None,
                            background_target: None,
                            promote_target: None,
                            metadata_target: None,
                            data_replicas: None,
                            block_filesystem: None,
                        },
                        None,
                    )
                    .await
                    .map_err(|error| {
                        refused(format!(
                            "cannot create the subvolume '{}': {error}",
                            plan.label()
                        ))
                    })?;
                if !created.created {
                    // `create` is idempotent on an existing destination. If the
                    // name appeared between the planning read and this call,
                    // adopting it would put the app's data into somebody else's
                    // subvolume — refuse, and do not remove it: it is not ours.
                    return Err(refused(format!(
                        "subvolume '{}' was created by another request while this install was \
                         being planned; refusing to adopt it",
                        plan.label()
                    )));
                }
            } else {
                match state
                    .subvolumes
                    .get(&plan.filesystem, &plan.subvolume, None)
                    .await
                {
                    Ok(existing)
                        if existing.subvolume_type
                            == nasty_storage::subvolume::SubvolumeType::Filesystem => {}
                    Ok(_) => {
                        return Err(refused(format!(
                            "subvolume '{}' exists but is not a filesystem subvolume, so it cannot \
                             hold app data",
                            plan.label()
                        )));
                    }
                    Err(error) => {
                        return Err(refused(format!(
                            "cannot reuse subvolume '{}': {error}",
                            plan.label()
                        )));
                    }
                }
            }

            // (b) render against the rewritten paths, (c) deploy — and remove
            // the subvolume again if either fails.
            let (app, compose, stored_params) = deploy_provisioned(
                &plan,
                || async {
                    let mut params = prepared.params.clone();
                    for (id, path) in &plan.data_paths {
                        params.insert(id.clone(), Value::String(path.clone()));
                    }
                    let rendered = render(compose_template, &params).map_err(|error| {
                        refused(format!(
                            "rendering the compose inside subvolume '{}' failed: {error}",
                            plan.label()
                        ))
                    })?;
                    crate::app_deploy::validate_compose(&rendered, &prepared.name, true)
                        .map_err(|error| refused(format!("rendered compose rejected: {error}")))?;
                    let checked = state
                        .apps
                        .check_compose(nasty_apps::CheckComposeRequest {
                            compose: rendered.clone(),
                        })
                        .await;
                    if !checked.valid {
                        let detail: Vec<String> = checked
                            .diagnostics
                            .iter()
                            .take(5)
                            .map(|diagnostic| diagnostic.message.clone())
                            .collect();
                        return Err(refused(format!(
                            "rendered compose is not a valid compose file: {}",
                            detail.join("; ")
                        )));
                    }
                    let mismatches = state
                        .apps
                        .check_volumes(nasty_apps::CheckVolumesRequest {
                            compose: rendered.clone(),
                        })
                        .await;
                    if let Some(refusal) = volume_refusal(&mismatches) {
                        return Err(refused(refusal));
                    }
                    let app = state
                        .apps
                        .compose_install(compose_install_request(
                            &prepared.template_id,
                            metadata.version,
                            &params,
                            &prepared.name,
                            rendered.clone(),
                        ))
                        .await
                        .map_err(|error| InstallFailure::Deploy(error.to_string()))?;
                    // The rewritten paths ARE the parameters this deployment
                    // used, so they are what the record stores for a later
                    // update. Handing back the pre-rewrite map would make an
                    // update move the app's data out of its subvolume.
                    Ok((app, rendered, params))
                },
                || async {
                    state
                        .subvolumes
                        .delete(
                            nasty_storage::subvolume::DeleteSubvolumeRequest {
                                filesystem: plan.filesystem.clone(),
                                name: plan.subvolume.clone(),
                            },
                            None,
                        )
                        .await
                        .map(|_| ())
                        .map_err(|error| error.to_string())
                },
            )
            .await?;

            // (d) The retention policy. The app is installed by now, so a
            // failure here reports rather than rolls anything back.
            let snapshot_policy = match &plan.policy {
                None => None,
                Some(prepared_policy) => {
                    let params = crate::router::snapshot_policy::SetPolicyParams {
                        filesystem: plan.filesystem.clone(),
                        subvolume: plan.subvolume.clone(),
                        keep_last: prepared_policy.keep_last,
                        keep_daily: prepared_policy.keep_daily,
                        keep_weekly: prepared_policy.keep_weekly,
                        keep_monthly: prepared_policy.keep_monthly,
                        enabled: true,
                    };
                    let stored = crate::router::snapshot_policy::service()
                        .set(&params)
                        .await
                        .map_err(|error| {
                            InstallFailure::Deploy(format!(
                                "app '{}' was installed, but the snapshot retention policy for '{}' \
                                 could not be set: {error}",
                                app.name,
                                plan.label()
                            ))
                        })?;
                    let _ = state.events.send("snapshot".to_string());
                    Some(ProvisionedPolicy {
                        keep_last: stored.keep_last,
                        keep_daily: stored.keep_daily,
                        keep_weekly: stored.keep_weekly,
                        keep_monthly: stored.keep_monthly,
                        rule: stored.describe(),
                    })
                }
            };

            // (e) The scheduled snapshot, on the existing scheduler grammar.
            let scheduled_snapshot = match &plan.schedule {
                None => None,
                Some(schedule) => {
                    let task = crate::router::scheduler::service()
                        .create(&crate::router::scheduler::CreateTaskRequest {
                            name: schedule.name.clone(),
                            schedule: schedule.schedule.clone(),
                            action: "snapshot".to_string(),
                            params: Some(schedule.params.clone()),
                            enabled: true,
                        })
                        .await
                        .map_err(|error| {
                            InstallFailure::Deploy(format!(
                                "app '{}' was installed, but the scheduled snapshot for '{}' could \
                                 not be created: {error}",
                                app.name,
                                plan.label()
                            ))
                        })?;
                    Some(ProvisionedSchedule {
                        task_id: task.id,
                        name: task.name,
                        schedule: task.schedule,
                    })
                }
            };

            let provisioned = ProvisionedStorage {
                filesystem: plan.filesystem.clone(),
                subvolume: plan.subvolume.clone(),
                path: plan.path.clone(),
                quota_bytes: plan.quota_bytes,
                created: plan.create_subvolume,
                data_paths: plan.data_paths.clone(),
                snapshot_policy,
                scheduled_snapshot,
            };
            (app, compose, Some(provisioned), stored_params)
        }
    };

    Ok(InstallTemplateResult {
        name: app.name,
        template_id: prepared.template_id,
        template_version: metadata.version,
        params: stored_params,
        compose,
        provisioning: provisioned,
    })
}

/// `apps.template.update`: re-render the template an app was installed from with
/// the parameters that install recorded, and deploy it through exactly the
/// pipeline `apps.compose.update` uses.
///
/// This is the safe half of the app store's lifecycle, and every refusal below
/// exists so a button can never quietly reconfigure an app:
///
///   * the app must have a persisted template link — a hand-written compose app
///     gets a message saying so, not a generic error;
///   * the link must carry the parameters the install used. An app installed by
///     a build that only recorded the id is NOT updatable, because re-rendering
///     it would have to fall back to the template's defaults;
///   * the template must still exist in the library;
///   * every stored parameter must still be valid for the template as it is now
///     (no removed parameter, no newly required one, no missing port/path
///     parameter); a version bump is reported but does not by itself block the
///     update, because the stored values still describe the running app.
///
/// The host checks (compose validity, port conflicts, devices, bind sources) are
/// the same ones a template install runs, so an update cannot create a
/// deployment an install would have refused.
pub(crate) async fn update(
    state: &AppState,
    request: &TemplateUpdateRequest,
) -> Result<UpdateTemplateResult, InstallFailure> {
    let refused = InstallFailure::Refused;
    let app = state.apps.get(&request.name).await.map_err(|error| {
        refused(format!(
            "cannot update app '{}' from a template: {error}",
            request.name
        ))
    })?;
    // The link the engine persisted with the compose project. Both messages name
    // the app and say what to do; neither is a generic failure.
    let link = stored_template_link(
        &app.name,
        app.template_id.as_deref(),
        app.template_version,
        app.template_params.as_ref(),
    )
    .map_err(refused)?;

    let library = TemplateLibrary::load(&state.template_dir).await;
    let template = template_for_update(&library, &app.name, &link).map_err(refused)?;

    let prepared = prepare_update(template, &app.name, &link)
        .map_err(|problems| refused(problems.join("; ")))?;

    // Same pre-deploy checks as `install`. Nothing is written until all of them
    // pass, so a refusal leaves the running app untouched.
    crate::app_deploy::validate_compose(&prepared.compose, &prepared.name, true)
        .map_err(|error| refused(format!("rendered compose rejected: {error}")))?;
    let checked = state
        .apps
        .check_compose(nasty_apps::CheckComposeRequest {
            compose: prepared.compose.clone(),
        })
        .await;
    if !checked.valid {
        let detail: Vec<String> = checked
            .diagnostics
            .iter()
            .take(5)
            .map(|diagnostic| diagnostic.message.clone())
            .collect();
        return Err(refused(format!(
            "rendered compose is not a valid compose file: {}",
            detail.join("; ")
        )));
    }
    let conflicts = state
        .apps
        .check_ports(nasty_apps::CheckPortsRequest {
            ports: prepared.ports.clone(),
            exclude_app: Some(prepared.name.clone()),
        })
        .await;
    if let Some(refusal) = port_conflict_refusal(&conflicts) {
        return Err(refused(refusal));
    }
    let missing = state
        .apps
        .check_devices(nasty_apps::CheckDevicesRequest {
            paths: prepared.devices.clone(),
        })
        .await;
    if let Some(refusal) = device_refusal(&missing) {
        return Err(refused(refusal));
    }
    let mismatches = state
        .apps
        .check_volumes(nasty_apps::CheckVolumesRequest {
            compose: prepared.compose.clone(),
        })
        .await;
    if let Some(refusal) = volume_refusal(&mismatches) {
        return Err(refused(refusal));
    }

    // The same deploy path `apps.compose.update` takes. The request carries the
    // link and the parameters that were used, so the record stays in step with
    // the document that was just written.
    let app = state
        .apps
        .compose_update(nasty_apps::InstallComposeRequest {
            name: prepared.name.clone(),
            compose_file: prepared.compose.clone(),
            env_file: None,
            registry_credential_ids: None,
            template_id: Some(prepared.template_id.clone()),
            template_version: Some(prepared.template_version),
            template_params: Some(prepared.params.clone()),
        })
        .await
        .map_err(|error| InstallFailure::Deploy(error.to_string()))?;

    Ok(UpdateTemplateResult {
        name: app.name,
        template_id: prepared.template_id,
        template_version: prepared.template_version,
        stored_template_version: prepared.stored_template_version,
        version_changed: prepared.version_changed,
        warnings: prepared.warnings,
        params: prepared.params,
        compose: prepared.compose,
    })
}

#[cfg(test)]
mod tests;
