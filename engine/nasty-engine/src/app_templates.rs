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
use std::path::{Component, Path, PathBuf};

use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::AppState;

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
    /// The exact compose document handed to the deploy pipeline. This is what
    /// the UI shows as "what got deployed" — it is not re-rendered on read.
    pub compose: String,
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
                if !param.values.iter().any(|value| *value == text) {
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
            if !param.values.iter().any(|value| *value == text) {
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
            if !placeholders.iter().any(|seen| *seen == inner) {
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

/// Validate, render, check the host, and hand the document to the same deploy
/// path `apps.compose.install` uses.
///
/// The checks before the deploy are the reasons a one-click install is worth
/// having: a port that is taken, a device that is not there, a bind source on
/// an unmounted filesystem, and a compose document Docker would reject are all
/// reported before anything is written or pulled.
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
    // The values the document was rendered from are the only record of what a
    // one-click install actually chose; keep them in the journal next to the
    // deploy itself.
    tracing::debug!(
        template = %prepared.template_id,
        app = %prepared.name,
        params = ?prepared.params,
        "installing app from official template"
    );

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

    let app = state
        .apps
        .compose_install(nasty_apps::InstallComposeRequest {
            name: prepared.name.clone(),
            compose_file: prepared.compose.clone(),
            env_file: None,
            registry_credential_ids: None,
        })
        .await
        .map_err(|error| InstallFailure::Deploy(error.to_string()))?;

    Ok(InstallTemplateResult {
        name: app.name,
        template_id: prepared.template_id,
        compose: prepared.compose,
    })
}

#[cfg(test)]
mod tests;
