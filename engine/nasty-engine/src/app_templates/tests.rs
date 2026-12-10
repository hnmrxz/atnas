//! Tests for the app-template library: loading, self-validation, rendering,
//! parameter validation, and the render step the install path deploys.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Value, json};

use super::*;

/// A minimal well-formed template used by most tests. Tests mutate a copy of
/// this document and re-load, so each case is one wrong thing.
fn sample_metadata(id: &str) -> Value {
    json!({
        "id": id,
        "version": 1,
        "name": {"en": "Sample", "zh": "示例"},
        "description": {"en": "Sample template.", "zh": "示例模板。"},
        "category": "media",
        "icon": "sample",
        "upstream": "https://example.com",
        "hardware_accel": ["intel"],
        "params": [
            {
                "id": "data_dir",
                "kind": "filesystem_path",
                "required": true,
                "label": {"en": "Data folder", "zh": "数据目录"},
                "hint": {"en": "Somewhere under /fs.", "zh": "位于 /fs 下。"},
                "default": "{{appdata}}/sample"
            },
            {
                "id": "http_port",
                "kind": "port",
                "default": 8096,
                "label": {"en": "Web UI port", "zh": "网页端口"}
            },
            {
                "id": "tz",
                "kind": "text",
                "default": "UTC",
                "label": {"en": "Timezone", "zh": "时区"},
                "pattern": "^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)?$"
            },
            {
                "id": "gpu",
                "kind": "bool",
                "default": false,
                "label": {"en": "GPU", "zh": "GPU"}
            }
        ],
        "ports": [
            {"param": "http_port", "container": 8096, "protocol": "tcp", "label": {"en": "Web UI", "zh": "网页界面"}}
        ],
        "volumes": [{"param": "data_dir", "container": "/config"}],
        "notes": {"en": "A note.", "zh": "一条说明。"}
    })
}

const SAMPLE_COMPOSE: &str = r#"services:
  sample:
    image: example/sample:1
    restart: unless-stopped
    ports:
      - "{{http_port}}:8096"
    environment:
      TZ: "{{tz}}"
    volumes:
      - "{{data_dir}}:/config"
{{#if gpu}}
    devices:
      - "/dev/dri:/dev/dri"
{{/if}}
"#;

struct Fixture {
    dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("temp dir"),
        }
    }

    fn write(&self, slug: &str, metadata: &Value, compose: &str) -> &Self {
        self.write_raw(
            slug,
            &serde_json::to_string_pretty(metadata).unwrap(),
            compose,
        )
    }

    fn write_raw(&self, slug: &str, metadata: &str, compose: &str) -> &Self {
        let dir = self.dir.path().join(slug);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("template.json"), metadata).unwrap();
        std::fs::write(dir.join("compose.yaml"), compose).unwrap();
        self
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    async fn load(&self) -> TemplateLibrary {
        TemplateLibrary::load(self.path()).await
    }
}

fn values(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
    pairs
        .iter()
        .map(|(name, value)| ((*name).to_string(), value.clone()))
        .collect()
}

fn loaded(metadata: &Value, compose: &str) -> LoadedTemplate {
    LoadedTemplate {
        slug: metadata["id"].as_str().unwrap().to_string(),
        metadata: Some(serde_json::from_value(metadata.clone()).expect("valid metadata")),
        compose: Some(compose.to_string()),
        problems: Vec::new(),
    }
}

// ── Loader ────────────────────────────────────────────────────────────

#[tokio::test]
async fn valid_template_loads_metadata_and_compose() {
    let fixture = Fixture::new();
    fixture.write("sample", &sample_metadata("sample"), SAMPLE_COMPOSE);
    let library = fixture.load().await;

    assert_eq!(library.templates.len(), 1);
    let template = library.find("sample").expect("template is listed");
    assert!(template.valid(), "{:?}", template.problems);
    let metadata = template.metadata.as_ref().expect("metadata parsed");
    assert_eq!(metadata.id, "sample");
    assert_eq!(metadata.params.len(), 4);
    assert_eq!(metadata.ports.len(), 1);
    assert_eq!(metadata.volumes.len(), 1);
    assert!(template.compose.as_deref().unwrap().contains("services:"));

    let listing = &library.listings()[0];
    assert!(listing.valid);
    assert!(listing.problems.is_empty());
    assert_eq!(listing.id, "sample");
    assert_eq!(listing.slug, "sample");
    assert!(listing.template.is_some());
}

#[tokio::test]
async fn unknown_kind_is_reported_without_hiding_the_template() {
    let fixture = Fixture::new();
    let mut broken = sample_metadata("broken");
    broken["params"][1]["kind"] = json!("ports");
    fixture.write("broken", &broken, SAMPLE_COMPOSE);
    fixture.write("sample", &sample_metadata("sample"), SAMPLE_COMPOSE);
    let library = fixture.load().await;

    // The broken template is listed, not hidden, and the good one still loads.
    assert_eq!(library.templates.len(), 2);
    let template = library.find("broken").expect("broken template is listed");
    assert!(!template.valid());
    assert!(
        template
            .problems
            .iter()
            .any(|problem| problem.contains("unknown kind 'ports'")),
        "{:?}",
        template.problems
    );
    assert!(template.metadata.is_some(), "metadata still parses");
    assert!(library.find("sample").expect("sample").valid());

    let listing = library
        .listings()
        .into_iter()
        .find(|listing| listing.id == "broken")
        .expect("listing present");
    assert!(!listing.valid);
    assert!(!listing.problems.is_empty());
    assert!(listing.template.is_some());
}

#[tokio::test]
async fn compose_referencing_an_undeclared_placeholder_is_reported() {
    let fixture = Fixture::new();
    let compose = "services:\n  sample:\n    image: example/sample:1\n    environment:\n      UNDECLARED: \"{{mystery_value}}\"\n";
    fixture.write("sample", &sample_metadata("sample"), compose);
    let library = fixture.load().await;

    let template = library.find("sample").expect("listed");
    assert!(!template.valid());
    assert!(
        template
            .problems
            .iter()
            .any(|problem| problem.contains("undeclared placeholder '{{mystery_value}}'")),
        "{:?}",
        template.problems
    );
}

#[tokio::test]
async fn duplicate_template_id_is_reported_and_both_stay_listed() {
    let fixture = Fixture::new();
    fixture.write("alpha", &sample_metadata("alpha"), SAMPLE_COMPOSE);
    fixture.write("beta", &sample_metadata("alpha"), SAMPLE_COMPOSE);
    let library = fixture.load().await;

    assert_eq!(library.templates.len(), 2, "both directories are listed");
    let alpha = library.find("alpha").expect("alpha");
    assert!(alpha.valid(), "first claim wins: {:?}", alpha.problems);
    let beta = library
        .templates
        .iter()
        .find(|template| template.slug == "beta")
        .expect("beta is still listed");
    assert!(!beta.valid());
    assert!(
        beta.problems
            .iter()
            .any(|problem| problem.contains("duplicate template id 'alpha'")),
        "{:?}",
        beta.problems
    );
}

#[tokio::test]
async fn malformed_template_json_is_a_problem_not_a_load_failure() {
    let fixture = Fixture::new();
    fixture.write_raw("broken", "{ this is not json", SAMPLE_COMPOSE);
    fixture.write("sample", &sample_metadata("sample"), SAMPLE_COMPOSE);
    let library = fixture.load().await;

    assert_eq!(library.templates.len(), 2, "loading continued");
    let broken = library.find("broken").expect("listed by slug");
    assert!(!broken.valid());
    assert!(broken.metadata.is_none());
    assert!(
        broken
            .problems
            .iter()
            .any(|problem| problem.starts_with("template.json:")),
        "{:?}",
        broken.problems
    );
    assert_eq!(broken.id(), "broken", "falls back to the directory name");
    assert!(library.find("sample").expect("sample").valid());
}

#[tokio::test]
async fn a_template_missing_its_compose_is_reported() {
    let fixture = Fixture::new();
    let dir = fixture.path().join("sample");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("template.json"),
        serde_json::to_string(&sample_metadata("sample")).unwrap(),
    )
    .unwrap();

    let library = fixture.load().await;
    let template = library.find("sample").expect("listed");
    assert!(!template.valid());
    assert!(
        template
            .problems
            .iter()
            .any(|problem| problem.contains("missing compose.yaml")),
        "{:?}",
        template.problems
    );
}

// ── Renderer ──────────────────────────────────────────────────────────

#[test]
fn render_substitutes_every_occurrence_exactly() {
    let values = values(&[
        ("host", json!("/fs/tank/apps")),
        ("port", json!(8096)),
        ("gpu", json!(true)),
        ("flag", json!(false)),
    ]);
    let rendered = render(
        "a: \"{{host}}/x\"\nb: {{host}}/x\nc: \"{{port}}:{{port}}\"\nd: {{flag}}\n",
        &values,
    )
    .expect("renders");
    assert_eq!(
        rendered,
        "a: \"/fs/tank/apps/x\"\nb: /fs/tank/apps/x\nc: \"8096:8096\"\nd: false\n"
    );
}

#[test]
fn render_refuses_a_leftover_placeholder_with_its_name() {
    let values = values(&[("known", json!("ok"))]);
    let error = render("a: {{known}}\nb: {{forgotten}}\n", &values)
        .expect_err("leftover placeholder must be refused");
    assert!(error.contains("{{forgotten}}"), "{error}");
    assert!(
        error.contains("was not substituted"),
        "the refusal explains itself: {error}"
    );
}

#[test]
fn render_honours_bool_blocks_without_leaving_the_directives() {
    let compose =
        "services:\n  app:\n{{#if gpu}}\n    devices:\n      - \"/dev/dri:/dev/dri\"\n{{/if}}\n";
    let on = render(compose, &values(&[("gpu", json!(true))])).expect("renders");
    assert!(on.contains("/dev/dri"));
    assert!(!on.contains("#if"), "{on}");

    let off = render(compose, &values(&[("gpu", json!(false))])).expect("renders");
    assert!(!off.contains("/dev/dri"), "{off}");
    assert_eq!(off, "services:\n  app:\n");
}

#[test]
fn render_nests_bool_blocks() {
    let compose = "{{#if outer}}\na: 1\n{{#if inner}}\nb: {{inner}}\n{{/if}}\n{{/if}}\n";
    let rendered = render(
        compose,
        &values(&[("outer", json!(true)), ("inner", json!(true))]),
    )
    .expect("renders");
    assert_eq!(rendered, "a: 1\nb: true\n");

    let outer_only = render(
        compose,
        &values(&[("outer", json!(true)), ("inner", json!(false))]),
    )
    .expect("renders");
    assert_eq!(outer_only, "a: 1\n");
}

#[test]
fn render_refuses_an_unclosed_block() {
    let error = render("{{#if gpu}}\na: 1\n", &values(&[("gpu", json!(true))]))
        .expect_err("unbalanced block");
    assert!(error.contains("never closed"), "{error}");
}

// ── Template self-validation ──────────────────────────────────────────

#[tokio::test]
async fn optional_parameter_without_a_default_that_the_compose_uses_is_reported() {
    let fixture = Fixture::new();
    let mut metadata = sample_metadata("sample");
    metadata["params"][2]
        .as_object_mut()
        .unwrap()
        .remove("default");
    metadata["params"][2]["required"] = json!(false);
    fixture.write("sample", &metadata, SAMPLE_COMPOSE);
    let library = fixture.load().await;

    let template = library.find("sample").expect("listed");
    assert!(
        template
            .problems
            .iter()
            .any(|problem| problem.contains("parameter 'tz' is optional and has no default")),
        "{:?}",
        template.problems
    );
}

#[tokio::test]
async fn a_broken_yaml_placeholder_is_reported_with_its_line() {
    let fixture = Fixture::new();
    fixture.write(
        "sample",
        &sample_metadata("sample"),
        "services:\n  sample:\n    image: example/sample:1\n    environment:\n      BAD: \"{{not a param}}\"\n",
    );
    let library = fixture.load().await;

    let template = library.find("sample").expect("listed");
    assert!(
        template
            .problems
            .iter()
            .any(|problem| problem.contains("malformed placeholder")),
        "{:?}",
        template.problems
    );
}

// ── Parameter validation ──────────────────────────────────────────────

#[test]
fn filesystem_path_must_be_absolute() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let error = prepare(
        &template,
        "sample",
        &values(&[("data_dir", json!("relative/dir"))]),
    )
    .expect_err("relative path refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("is not an absolute path")),
        "{error:?}"
    );
}

#[test]
fn filesystem_path_must_stay_inside_fs() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    for (path, expected) in [
        ("/etc/ssl", "outside /fs and /appdata"),
        ("/fs/tank/../../etc", "contains '..'"),
        ("/fs", "filesystem root"),
        ("/var/lib/nasty/apps", "targets engine state"),
    ] {
        let error = prepare(&template, "sample", &values(&[("data_dir", json!(path))]))
            .expect_err("escaping path refused");
        assert!(
            error.iter().any(|problem| problem.contains(expected)),
            "{path} -> {error:?}"
        );
    }

    // /fs and the appdata symlink are the two host locations a template may bind.
    for path in ["/fs/tank/media", "/appdata/jellyfin"] {
        prepare(&template, "sample", &values(&[("data_dir", json!(path))]))
            .unwrap_or_else(|problems| panic!("{path} should be accepted: {problems:?}"));
    }
}

#[test]
fn port_must_be_inside_one_to_65535() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    for port in [json!(0), json!(65536), json!(-1), json!("nope")] {
        let error = prepare(&template, "sample", &values(&[("http_port", port.clone())]))
            .expect_err("port out of range refused");
        assert!(
            error
                .iter()
                .any(|problem| problem.contains("between 1 and 65535")),
            "{port} -> {error:?}"
        );
    }
    let prepared = prepare(
        &template,
        "sample",
        &values(&[("http_port", json!("9000"))]),
    )
    .expect("a numeric string is a port");
    assert_eq!(prepared.ports, vec![9000]);
}

#[test]
fn port_claimed_by_another_app_is_a_refusal() {
    // `check_ports` itself needs Docker/`ss`; the install path feeds this
    // helper with its result, so the refusal is what is pinned here.
    let conflict = nasty_apps::PortConflict {
        port: 8096,
        used_by: "app:jellyfin".to_string(),
    };
    let refusal = port_conflict_refusal(&[conflict]).expect("a conflict is a refusal");
    assert!(refusal.contains("8096"), "{refusal}");
    assert!(refusal.contains("app:jellyfin"), "{refusal}");
    assert!(port_conflict_refusal(&[]).is_none());
}

#[test]
fn two_parameters_resolving_to_one_host_port_are_refused() {
    let mut metadata = sample_metadata("sample");
    metadata["params"].as_array_mut().unwrap().push(json!({
        "id": "http_port_alt",
        "kind": "port",
        "default": 8096,
        "label": {"en": "Alt port", "zh": "备用端口"}
    }));
    metadata["ports"]
        .as_array_mut()
        .unwrap()
        .push(json!({"param": "http_port_alt", "container": 9000, "protocol": "tcp", "label": {"en": "Alt", "zh": "备用"}}));
    let compose = format!("{SAMPLE_COMPOSE}    extra_ports: \"{{{{http_port_alt}}}}\"\n");
    let template = loaded(&metadata, &compose);
    let error = prepare(&template, "sample", &BTreeMap::new()).expect_err("duplicate host port");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("both resolve to host port 8096")),
        "{error:?}"
    );
}

#[test]
fn text_value_must_match_its_pattern() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let error = prepare(
        &template,
        "sample",
        &values(&[("tz", json!("not a timezone"))]),
    )
    .expect_err("pattern violation refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("does not match the required pattern")),
        "{error:?}"
    );
    prepare(
        &template,
        "sample",
        &values(&[("tz", json!("Europe/Berlin"))]),
    )
    .expect("a valid timezone is accepted");
}

#[test]
fn text_value_with_a_quote_is_refused() {
    // No pattern on this one, so the refusal is the YAML guard rather than the
    // pattern check: a quote would end the surrounding YAML scalar.
    let mut metadata = sample_metadata("sample");
    metadata["params"][2]
        .as_object_mut()
        .unwrap()
        .remove("pattern");
    let template = loaded(&metadata, SAMPLE_COMPOSE);
    let error = prepare(
        &template,
        "sample",
        &values(&[("tz", json!("UTC\"; privileged: true"))]),
    )
    .expect_err("a value that would change the YAML is refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("would change the rendered YAML")),
        "{error:?}"
    );
}

#[test]
fn missing_required_parameter_is_refused() {
    let mut metadata = sample_metadata("sample");
    metadata["params"][0]
        .as_object_mut()
        .unwrap()
        .remove("default");
    let template = loaded(&metadata, SAMPLE_COMPOSE);
    let error = prepare(&template, "sample", &BTreeMap::new()).expect_err("required parameter");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("missing required parameter 'data_dir'")),
        "{error:?}"
    );
}

#[test]
fn unknown_parameter_is_refused() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let error = prepare(
        &template,
        "sample",
        &values(&[("data_dri", json!("/fs/tank/x"))]),
    )
    .expect_err("unknown parameter refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("unknown parameter 'data_dri'")),
        "{error:?}"
    );
}

#[test]
fn prepare_refuses_a_template_that_references_an_undeclared_placeholder() {
    let mut template = loaded(
        &sample_metadata("sample"),
        "services:\n  sample:\n    image: example/sample:1\n    environment:\n      MYSTERY: \"{{mystery}}\"\n",
    );
    template.problems =
        vec!["compose.yaml references undeclared placeholder '{{mystery}}'".to_string()];
    let error = prepare(&template, "sample", &BTreeMap::new()).expect_err("broken template");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("undeclared placeholder '{{mystery}}'")),
        "{error:?}"
    );
}

// ── The document that gets deployed ───────────────────────────────────

#[test]
fn prepare_renders_the_compose_it_will_deploy() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);

    // Defaults only: the GPU block is off, everything else comes from
    // template.json.
    let prepared = prepare(&template, "my-sample", &BTreeMap::new()).expect("renders");
    assert_eq!(
        prepared.compose,
        "services:\n  sample:\n    image: example/sample:1\n    restart: unless-stopped\n    ports:\n      - \"8096:8096\"\n    environment:\n      TZ: \"UTC\"\n    volumes:\n      - \"/appdata/sample:/config\"\n"
    );
    assert_eq!(prepared.name, "my-sample");
    assert_eq!(prepared.template_id, "sample");
    assert_eq!(prepared.ports, vec![8096]);
    assert!(prepared.devices.is_empty(), "{:?}", prepared.devices);
    assert_eq!(prepared.params["http_port"], json!(8096));

    // The GPU knob adds the device mapping — the reason `{{#if}}` exists.
    let prepared = prepare(&template, "my-sample", &values(&[("gpu", json!(true))]))
        .expect("renders with the device");
    assert!(
        prepared
            .compose
            .contains("    devices:\n      - \"/dev/dri:/dev/dri\"\n"),
        "{}",
        prepared.compose
    );
    assert_eq!(prepared.devices, vec!["/dev/dri".to_string()]);
    assert!(!prepared.compose.contains("{{"), "{}", prepared.compose);
}

#[test]
fn app_name_is_validated() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let error = prepare(&template, "Not An App", &BTreeMap::new()).expect_err("bad app name");
    assert!(!error.is_empty());
}

#[test]
fn device_sources_reads_list_and_inline_mappings() {
    assert_eq!(
        device_sources(
            "services:\n  app:\n    devices:\n      - \"/dev/dri:/dev/dri\"\n      - /dev/net/tun\n"
        ),
        vec!["/dev/dri".to_string(), "/dev/net/tun".to_string()]
    );
    assert_eq!(
        device_sources("services:\n  app:\n    devices: [\"/dev/dri:/dev/dri\"]\n"),
        vec!["/dev/dri".to_string()]
    );
    assert!(device_sources("services:\n  app:\n    image: x\n").is_empty());
}

#[test]
fn missing_device_is_a_refusal() {
    let refusal =
        device_refusal(&[missing_device("/dev/dri", true)]).expect("a missing device is a refusal");
    assert!(refusal.contains("/dev/dri"), "{refusal}");
    assert!(refusal.contains("driver may not be loaded"), "{refusal}");
    assert!(device_refusal(&[]).is_none());
}

fn missing_device(path: &str, parent_exists: bool) -> nasty_apps::DeviceMissing {
    nasty_apps::DeviceMissing {
        path: path.to_string(),
        parent_exists,
    }
}

#[test]
fn unmounted_filesystem_bind_source_is_a_refusal() {
    // `check_volumes` supplies these; ownership mismatches are handled by the
    // deploy pipeline, so only a missing filesystem is a refusal here.
    let mismatch = |filesystem_missing: bool| nasty_apps::VolumeMismatch {
        service: "sample".to_string(),
        host_path: "/fs/typo/data".to_string(),
        mount_path: "/config".to_string(),
        expected_uid: 1000,
        expected_gid: None,
        current_uid: None,
        current_gid: None,
        exists: false,
        filesystem_missing,
        line: Some(3),
    };
    let refusal = volume_refusal(&[mismatch(true)]).expect("unmounted filesystem is a refusal");
    assert!(refusal.contains("/fs/typo/data"), "{refusal}");
    assert!(volume_refusal(&[mismatch(false)]).is_none());
}

// ── Defaults shown to the UI ──────────────────────────────────────────

#[tokio::test]
async fn detail_exposes_metadata_compose_and_resolved_defaults() {
    let fixture = Fixture::new();
    fixture.write("sample", &sample_metadata("sample"), SAMPLE_COMPOSE);
    let library = fixture.load().await;

    let detail = library.detail("sample").expect("detail");
    assert!(detail.valid);
    assert!(detail.template.is_some());
    assert!(detail.compose.as_deref().unwrap().contains("{{http_port}}"));
    assert_eq!(detail.defaults["data_dir"], json!("/appdata/sample"));
    assert_eq!(detail.defaults["http_port"], json!(8096));
    assert_eq!(detail.defaults["tz"], json!("UTC"));
    assert_eq!(detail.defaults["gpu"], json!(false));
    assert!(library.detail("nope").is_none());
}

// ── The templates that actually ship ──────────────────────────────────

/// Walk the repository's `templates/` directory: every template must pass its
/// own validation, and the six P0 templates must be present and deployable
/// with their defaults. A future bad template fails here immediately.
#[tokio::test]
async fn every_shipped_template_is_valid() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../templates");
    assert!(
        dir.is_dir(),
        "the template library is missing at {}",
        dir.display()
    );
    let library = TemplateLibrary::load(&dir).await;
    assert!(
        !library.templates.is_empty(),
        "no templates found under {}",
        dir.display()
    );

    for template in &library.templates {
        assert!(
            template.valid(),
            "template '{}' has problems: {:#?}",
            template.slug,
            template.problems
        );
    }

    for expected in [
        "jellyfin",
        "plex",
        "qbittorrent",
        "aria2",
        "nextcloud",
        "syncthing",
    ] {
        let template = library.find(expected).unwrap_or_else(|| {
            panic!(
                "the P0 template '{expected}' is missing from {}",
                dir.display()
            )
        });
        let prepared = prepare(template, expected, &BTreeMap::new()).unwrap_or_else(|problems| {
            panic!("'{expected}' cannot deploy with defaults: {problems:#?}")
        });
        assert!(
            prepared.compose.contains("services:"),
            "'{expected}' rendered no services"
        );
        assert!(
            !prepared.compose.contains("{{"),
            "'{expected}' left a placeholder behind:\n{}",
            prepared.compose
        );
        assert!(
            prepared.compose.contains("restart: unless-stopped"),
            "'{expected}' has no restart policy"
        );
        assert!(!prepared.ports.is_empty(), "'{expected}' publishes no port");
        let metadata = template.metadata.as_ref().unwrap();
        assert!(
            !metadata.name.en.is_empty() && !metadata.name.zh.is_empty(),
            "'{expected}' is not localized"
        );
        assert!(
            !metadata.params.is_empty(),
            "'{expected}' declares no parameters"
        );
        assert!(
            !metadata.hardware_accel.is_empty() || expected != "jellyfin",
            "jellyfin is the template whose GPU passthrough must be advertised"
        );

        // The deploy pipeline's own validator must accept what the template
        // rendered — this parses the YAML in-process and applies the same
        // host-path / device / namespace policy a compose install runs.
        crate::app_deploy::validate_compose(&prepared.compose, expected, true).unwrap_or_else(
            |error| panic!("'{expected}' rendered a compose the deploy path rejects: {error}"),
        );

        // Every device knob must produce a document the deploy path still
        // accepts with the block included, not just with it dropped.
        if metadata
            .params
            .iter()
            .any(|param| param.id == "gpu" && param.kind == "bool")
        {
            let gpu = prepare(template, expected, &values(&[("gpu", json!(true))])).unwrap_or_else(
                |problems| {
                    panic!(
                        "'{expected}' cannot deploy with the device passthrough on: {problems:#?}"
                    )
                },
            );
            assert!(
                gpu.compose.contains("/dev/dri:/dev/dri"),
                "'{expected}' passthrough did not add the device:\n{}",
                gpu.compose
            );
            assert_eq!(gpu.devices, vec!["/dev/dri".to_string()]);
            crate::app_deploy::validate_compose(&gpu.compose, expected, true).unwrap_or_else(
                |error| panic!("'{expected}' device variant rejected by the deploy path: {error}"),
            );
        }
    }
}
