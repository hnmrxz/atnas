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

// ── Template linkage handed to the apps layer ─────────────────────────
//
// `install()` cannot run here (it deploys through Docker), but the things it
// controls are pure: the request it builds for `compose_install`, and the id,
// version and parameters it reports back. All of them must describe the SAME
// install, otherwise the install result, the deployed document and the app
// record the store matches on could disagree.
#[test]
fn install_request_and_result_carry_the_same_template_link() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let prepared = prepare(&template, "my-sample", &BTreeMap::new()).expect("renders");

    // This is the seam where the link used to be dropped: the request handed to
    // the deploy pipeline now carries the id, the template version and the
    // resolved parameters the document was rendered from.
    let request = compose_install_request(
        &prepared.template_id,
        template
            .metadata
            .as_ref()
            .expect("template metadata")
            .version,
        &prepared.params,
        &prepared.name,
        prepared.compose.clone(),
    );
    assert_eq!(request.name, "my-sample");
    assert_eq!(request.compose_file, prepared.compose);
    assert_eq!(
        request.template_id.as_deref(),
        Some(prepared.template_id.as_str()),
        "the deploy request must carry the template id"
    );
    assert_eq!(
        request.template_version,
        Some(1),
        "the deploy request must carry the template version it rendered"
    );
    assert_eq!(
        request.template_params.as_ref().expect("params carried"),
        &prepared.params,
        "the deploy request must carry the parameters the document was rendered from"
    );
    // The historical fields stay at their historical values.
    assert!(request.env_file.is_none());
    assert!(request.registry_credential_ids.is_none());

    // The result reports the same link, and an `App` record carrying it — as
    // `apps.list` returns it once the engine has persisted the link —
    // deserializes to the same values. So "installed from this template, with
    // these parameters" cannot drift between the result and the app.
    let result = InstallTemplateResult {
        name: prepared.name.clone(),
        template_id: prepared.template_id.clone(),
        template_version: 1,
        params: prepared.params.clone(),
        compose: prepared.compose.clone(),
        provisioning: None,
    };
    assert_eq!(result.template_id, "sample");
    let app: nasty_apps::App = serde_json::from_value(json!({
        "name": result.name,
        "image": "example/sample:1",
        "status": "running",
        "created": "",
        "kind": "compose",
        "template_id": request.template_id,
        "template_version": request.template_version,
        "template_params": request.template_params,
    }))
    .expect("app record deserializes");
    assert_eq!(
        app.template_id.as_deref(),
        Some(result.template_id.as_str()),
        "the app the store lists carries the id the install reported"
    );
    assert_eq!(
        app.template_params.as_ref().expect("params persisted"),
        &result.params,
        "the app the store lists carries the parameters the install actually used"
    );
}

// ── Update from template ──────────────────────────────────────────────
//
// `update()` needs an `AppState` (and therefore Docker), but everything it
// decides is pure: reading the persisted link, judging the stored parameters
// against the template as it is now, and rendering the document it will deploy.
// These tests pin those decisions — above all that the deployed ports and paths
// come from the STORED parameters, never from the template's defaults, which is
// the whole reason the update path exists instead of re-running install.

/// The parameters an install of the sample template would have recorded, with
/// non-default port and data path on purpose.
fn stored_sample_params() -> BTreeMap<String, Value> {
    values(&[
        ("http_port", json!(18096)),
        ("data_dir", json!("/fs/tank/app-sample/sample")),
        ("tz", json!("Europe/Berlin")),
        ("gpu", json!(false)),
    ])
}

fn stored_link(version: Option<u32>, params: BTreeMap<String, Value>) -> StoredTemplateLink {
    StoredTemplateLink {
        template_id: "sample".to_string(),
        version,
        params,
    }
}

#[test]
fn update_renders_the_stored_port_and_path_not_the_template_defaults() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    // What the defaults would deploy: 8096 and /appdata/sample.
    let defaults = prepare(&template, "my-sample", &BTreeMap::new()).expect("renders defaults");
    assert!(
        defaults.compose.contains("\"8096:8096\""),
        "{}",
        defaults.compose
    );
    assert!(
        defaults.compose.contains("/appdata/sample:/config"),
        "{}",
        defaults.compose
    );

    let prepared = prepare_update(
        &template,
        "my-sample",
        &stored_link(Some(1), stored_sample_params()),
    )
    .expect("stored parameters re-render");
    assert!(
        prepared.compose.contains("\"18096:8096\""),
        "the stored host port must be deployed, not the template default:\n{}",
        prepared.compose
    );
    assert!(
        prepared
            .compose
            .contains("/fs/tank/app-sample/sample:/config"),
        "the stored bind path must be deployed, not the template default:\n{}",
        prepared.compose
    );
    assert!(
        !prepared.compose.contains("\"8096:8096\""),
        "the default port leaked into the update:\n{}",
        prepared.compose
    );
    assert!(
        !prepared.compose.contains("/appdata/sample"),
        "the default path leaked into the update:\n{}",
        prepared.compose
    );
    assert_eq!(prepared.ports, vec![18096]);
    assert_eq!(
        prepared.params.get("http_port"),
        Some(&json!(18096)),
        "the parameters reported are the stored ones"
    );
    assert_eq!(prepared.params.get("tz"), Some(&json!("Europe/Berlin")));
    assert!(!prepared.version_changed);
    assert!(prepared.warnings.is_empty(), "{:?}", prepared.warnings);
}

#[test]
fn update_reports_a_template_version_change_but_keeps_the_stored_values() {
    let mut metadata = sample_metadata("sample");
    metadata["version"] = json!(2);
    let template = loaded(&metadata, SAMPLE_COMPOSE);

    let prepared = prepare_update(
        &template,
        "my-sample",
        &stored_link(Some(1), stored_sample_params()),
    )
    .expect("a version bump alone does not block the update");
    assert!(prepared.version_changed);
    assert_eq!(prepared.stored_template_version, Some(1));
    assert_eq!(prepared.template_version, 2);
    assert_eq!(prepared.warnings.len(), 1, "{:?}", prepared.warnings);
    assert!(
        prepared.warnings[0].contains("now version 2"),
        "{}",
        prepared.warnings[0]
    );
    assert!(
        prepared.warnings[0].contains("installed from version 1"),
        "{}",
        prepared.warnings[0]
    );
    // The warning is informational: the stored values still deploy.
    assert!(
        prepared.compose.contains("18096:8096"),
        "{}",
        prepared.compose
    );
}

#[test]
fn update_warns_when_the_recorded_version_is_unknown() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let prepared = prepare_update(
        &template,
        "my-sample",
        &stored_link(None, stored_sample_params()),
    )
    .expect("renders");
    assert!(!prepared.version_changed);
    assert!(
        prepared.warnings[0].contains("was not recorded"),
        "{}",
        prepared.warnings[0]
    );
}

#[test]
fn update_refuses_a_stored_parameter_the_template_no_longer_declares() {
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let mut params = stored_sample_params();
    params.insert("old_knob".to_string(), json!("legacy"));
    let problems = prepare_update(&template, "my-sample", &stored_link(Some(1), params))
        .expect_err("a removed parameter is a refusal, not a silent drop");
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(
        problems[0].contains("'old_knob'"),
        "the refusal must name the parameter: {}",
        problems[0]
    );
    assert!(problems[0].contains("no longer exists"), "{}", problems[0]);
}

#[test]
fn update_refuses_a_now_required_parameter_that_was_not_stored() {
    // The template gained a required parameter after the install; there is no
    // recorded value, and inventing the default would silently change the app.
    let mut metadata = sample_metadata("sample");
    metadata["params"][2]["required"] = json!(true);
    let template = loaded(&metadata, SAMPLE_COMPOSE);
    let mut params = stored_sample_params();
    params.remove("tz");

    let problems = prepare_update(&template, "my-sample", &stored_link(Some(2), params))
        .expect_err("a missing required parameter is a refusal");
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(problems[0].contains("'tz'"), "{}", problems[0]);
    assert!(problems[0].contains("did not store"), "{}", problems[0]);
}

#[test]
fn update_refuses_when_a_port_or_path_parameter_was_not_stored() {
    // The dangerous fallback: a host port with no recorded value would be
    // rendered from the template's default and move the app.
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let mut params = stored_sample_params();
    params.remove("http_port");
    let problems = prepare_update(&template, "my-sample", &stored_link(Some(1), params))
        .expect_err("a missing port parameter is a refusal");
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(problems[0].contains("'http_port'"), "{}", problems[0]);
    assert!(
        problems[0].contains("chooses a host port"),
        "{}",
        problems[0]
    );

    // `data_dir` is an optional parameter in this copy, so the volume-specific
    // refusal (rather than the generic "required" one) is what fires.
    let mut metadata = sample_metadata("sample");
    metadata["params"][0]["required"] = json!(false);
    let template = loaded(&metadata, SAMPLE_COMPOSE);
    let mut params = stored_sample_params();
    params.remove("data_dir");
    let problems = prepare_update(&template, "my-sample", &stored_link(Some(1), params))
        .expect_err("a missing bind-path parameter is a refusal");
    assert!(problems[0].contains("'data_dir'"), "{}", problems[0]);
    assert!(
        problems[0].contains("chooses a host path"),
        "{}",
        problems[0]
    );
}

#[test]
fn update_refuses_a_stored_value_the_current_template_would_now_reject() {
    // A tightened constraint is a version change that makes the stored map
    // invalid; the refusal comes from the same validator an install uses and
    // names the parameter.
    let template = loaded(&sample_metadata("sample"), SAMPLE_COMPOSE);
    let mut params = stored_sample_params();
    params.insert("http_port".to_string(), json!(70000));
    let problems = prepare_update(&template, "my-sample", &stored_link(Some(1), params))
        .expect_err("out of range port refused");
    assert!(
        problems
            .iter()
            .any(|problem| problem.contains("'http_port'")),
        "{problems:?}"
    );
}

#[test]
fn update_refuses_an_app_with_no_template_link() {
    let error = stored_template_link("plex", None, None, None).expect_err("no link");
    assert!(
        error.contains("'plex'") && error.contains("not installed from an app template"),
        "{error}"
    );
}

#[test]
fn update_refuses_a_link_that_recorded_no_parameters() {
    // The record the previous build writes: template_id, no parameters. It is
    // linked, but re-rendering it would fall back to the defaults, so it is NOT
    // updatable and the message says what to do.
    let error = stored_template_link("plex", Some("jellyfin"), Some(1), None)
        .expect_err("no recorded parameters");
    assert!(error.contains("'plex'"), "{error}");
    assert!(error.contains("'jellyfin'"), "{error}");
    assert!(error.contains("reinstall it from the template"), "{error}");
}

#[test]
fn an_empty_stored_parameter_map_is_a_record_not_a_missing_one() {
    // A template with no parameters legitimately records `{}`. That is
    // updatable; only an absent map is not.
    let empty = BTreeMap::new();
    let link = stored_template_link("plain", Some("plain"), Some(1), Some(&empty))
        .expect("an empty map is a recorded install");
    assert!(link.params.is_empty());
    assert_eq!(link.template_id, "plain");

    let metadata = {
        let mut metadata = sample_metadata("plain");
        metadata["params"] = json!([]);
        metadata["ports"] = json!([]);
        metadata["volumes"] = json!([]);
        metadata
    };
    let template = loaded(
        &metadata,
        "services:\n  plain:\n    image: example/plain:1\n",
    );
    let prepared = prepare_update(&template, "plain", &link).expect("renders with no parameters");
    assert!(prepared.compose.contains("example/plain:1"));
    assert!(prepared.params.is_empty());
    assert!(prepared.ports.is_empty());
}

#[tokio::test]
async fn update_refuses_a_template_that_is_no_longer_in_the_library() {
    let fixture = Fixture::new();
    // The library on this appliance does not have the recorded template at all.
    let library = fixture.load().await;
    let link = stored_link(Some(1), stored_sample_params());
    let error =
        template_for_update(&library, "my-sample", &link).expect_err("the template is gone");
    assert!(error.contains("'my-sample'"), "{error}");
    assert!(error.contains("'sample'"), "{error}");
    assert!(
        error.contains("no longer in the template library"),
        "{error}"
    );

    // ... and when it is there, the same function returns it.
    fixture.write("sample", &sample_metadata("sample"), SAMPLE_COMPOSE);
    let library = fixture.load().await;
    let template = template_for_update(&library, "my-sample", &link).expect("found");
    assert_eq!(template.id(), "sample");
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

// ── Storage provisioning ──────────────────────────────────────────────
//
// Two data parameters, so "every filesystem_path parameter ends up under the
// subvolume" is a property with more than one instance to miss.
fn provisioning_metadata() -> Value {
    let mut metadata = sample_metadata("sample");
    metadata["params"].as_array_mut().unwrap().push(json!({
        "id": "media_dir",
        "kind": "filesystem_path",
        "label": {"en": "Media folder", "zh": "媒体目录"},
        "default": "{{appdata}}/sample/media"
    }));
    metadata["volumes"].as_array_mut().unwrap().push(json!({
        "param": "media_dir",
        "container": "/media"
    }));
    metadata
}

const PROVISIONING_COMPOSE: &str = r#"services:
  sample:
    image: example/sample:1
    ports:
      - "{{http_port}}:8096"
    environment:
      TZ: "{{tz}}"
    volumes:
      - "{{data_dir}}:/config"
      - "{{media_dir}}:/media"
"#;

/// A template with no filesystem_path parameter at all.
fn metadata_without_data_path() -> Value {
    let mut metadata = sample_metadata("sample");
    metadata["params"] = json!([
        {"id": "http_port", "kind": "port", "default": 8096, "label": {"en": "Port", "zh": "端口"}}
    ]);
    metadata["volumes"] = json!([]);
    metadata
}

const COMPOSE_WITHOUT_DATA: &str = "services:\n  sample:\n    image: example/sample:1\n    ports:\n      - \"{{http_port}}:8096\"\n";

fn install_request(subvolume: Option<SubvolumeProvisioning>) -> TemplateInstallRequest {
    TemplateInstallRequest {
        id: "sample".to_string(),
        name: Some("sample".to_string()),
        params: BTreeMap::new(),
        subvolume,
        snapshot_policy: None,
        scheduled_snapshot: None,
    }
}

fn create_subvolume(name: Option<&str>) -> SubvolumeProvisioning {
    SubvolumeProvisioning {
        create: true,
        name: name.map(str::to_string),
        quota_bytes: None,
        reuse_existing: false,
    }
}

fn provisioning_request(name: Option<&str>) -> TemplateInstallRequest {
    install_request(Some(create_subvolume(name)))
}

fn sample_plan(create_subvolume: bool) -> ProvisioningPlan {
    ProvisioningPlan {
        filesystem: "tank".to_string(),
        subvolume: "app-sample".to_string(),
        path: "/fs/tank/app-sample".to_string(),
        quota_bytes: None,
        create_subvolume,
        data_paths: BTreeMap::new(),
        policy: None,
        schedule: None,
    }
}

/// The resolved parameter values a plan is computed from.
fn resolved(template: &LoadedTemplate) -> BTreeMap<String, Value> {
    prepare(template, "sample", &BTreeMap::new())
        .expect("the fixture template prepares with its defaults")
        .params
}

// ── Name derivation and validation ────────────────────────────────────

#[test]
fn a_subvolume_name_is_derived_from_the_app_name_and_sanitised() {
    assert_eq!(derive_subvolume_name("jellyfin"), "app-jellyfin");
    // Dots and capitals cannot come from a *new* app name, but the derivation is
    // total: an app created by an older release may carry them.
    assert_eq!(derive_subvolume_name("My.App"), "app-my-app");
    assert_eq!(derive_subvolume_name("Nextcloud 2"), "app-nextcloud-2");
    assert_eq!(derive_subvolume_name("UPPER_case"), "app-upper_case");
    assert_eq!(derive_subvolume_name("a--b"), "app-a-b");
    assert_eq!(derive_subvolume_name("__"), "app-__");
    assert_eq!(derive_subvolume_name(""), "app-app");
    assert_eq!(derive_subvolume_name("   "), "app-app");
    // Whatever the input, the result satisfies the rule the install enforces.
    let long_app = "x".repeat(400);
    for app in [
        "jellyfin",
        "My.App",
        "Nextcloud 2",
        "UPPER_case",
        long_app.as_str(),
    ] {
        let name = derive_subvolume_name(app);
        assert!(name.len() <= 200, "{name}");
        assert!(
            validate_provisioned_subvolume_name(&name).is_ok(),
            "{app:?} derived the unacceptable name {name:?}"
        );
    }
}

#[test]
fn a_provisioned_subvolume_name_must_satisfy_the_storage_rule_and_the_yaml_rule() {
    for name in ["data", "app-jellyfin", "a.b_c-1", "0app"] {
        validate_provisioned_subvolume_name(name)
            .unwrap_or_else(|error| panic!("{name:?} should be accepted: {error}"));
    }
    let long = "x".repeat(300);
    for (name, expected) in [
        ("", "empty"),
        ("/absolute", "start with '/'"),
        (".hidden", "start with '.'"),
        ("data@snap", "'@'"),
        ("a/b", "one path component"),
        ("App", "lowercase letter or a digit"),
        ("with space", "contains ' '"),
        ("a\nb", "control"),
        (" app", "whitespace"),
        (long.as_str(), "200"),
    ] {
        let error = validate_provisioned_subvolume_name(name)
            .expect_err(&format!("{name:?} must be refused"));
        assert!(
            error.contains(expected),
            "{name:?} -> {error:?} (expected {expected:?})"
        );
    }
}

// ── The rewrite: every data parameter ends up in the subvolume ────────

#[test]
fn every_data_parameter_is_rewritten_inside_the_new_subvolume() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().expect("metadata");
    let params = resolved(&template);
    assert_eq!(params["data_dir"], json!("/appdata/sample"));
    assert_eq!(params["media_dir"], json!("/appdata/sample/media"));

    let request = provisioning_request(Some("app-sample"));
    let filesystem =
        provisioning_filesystem(metadata, &params, &request, Some("tank")).expect("resolves");
    assert_eq!(filesystem.as_deref(), Some("tank"));

    let plan =
        plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[]).expect("plans");
    assert_eq!(plan.path, "/fs/tank/app-sample");
    assert!(plan.create_subvolume);
    assert_eq!(plan.quota_bytes, None);

    // Every declared filesystem_path parameter has a new path: none is missed.
    let declared: Vec<&str> = metadata
        .params
        .iter()
        .filter(|param| param.kind == "filesystem_path")
        .map(|param| param.id.as_str())
        .collect();
    assert_eq!(declared.len(), 2, "the fixture must have two data paths");
    assert_eq!(plan.data_paths.len(), declared.len());
    for id in &declared {
        let path = plan
            .data_paths
            .get(*id)
            .unwrap_or_else(|| panic!("parameter {id} was missed"));
        assert!(
            path == &plan.path || path.starts_with(&format!("{}/", plan.path)),
            "{id} -> {path} is outside {}",
            plan.path
        );
    }
    assert_eq!(plan.data_paths["data_dir"], "/fs/tank/app-sample/sample");
    assert_eq!(
        plan.data_paths["media_dir"],
        "/fs/tank/app-sample/sample/media"
    );

    // And the compose rendered from those paths binds both of them.
    let mut rewritten = params.clone();
    for (id, path) in &plan.data_paths {
        rewritten.insert(id.clone(), json!(path));
    }
    let rendered = render(PROVISIONING_COMPOSE, &rewritten).expect("renders");
    assert!(
        rendered.contains("/fs/tank/app-sample/sample:/config"),
        "{rendered}"
    );
    assert!(
        rendered.contains("/fs/tank/app-sample/sample/media:/media"),
        "{rendered}"
    );
    assert!(!rendered.contains("/appdata/sample"), "{rendered}");
}

#[test]
fn a_data_path_under_fs_keeps_its_relative_location() {
    assert_eq!(
        rewrite_data_path("/fs/tank/nextcloud", "/fs/tank/app-nextcloud"),
        "/fs/tank/app-nextcloud/nextcloud"
    );
    assert_eq!(
        rewrite_data_path("/appdata/aria2/data", "/fs/tank/app-aria2"),
        "/fs/tank/app-aria2/aria2/data"
    );
    // The filesystem root itself maps onto the subvolume root.
    assert_eq!(
        rewrite_data_path("/fs/tank", "/fs/tank/app-tank"),
        "/fs/tank/app-tank"
    );
    assert_eq!(
        rewrite_data_path("/appdata", "/fs/tank/app-tank"),
        "/fs/tank/app-tank"
    );
}

#[test]
fn data_parameters_must_all_live_on_one_filesystem() {
    let template = loaded(&provisioning_metadata(), PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let mut params = resolved(&template);
    params.insert("media_dir".to_string(), json!("/fs/media/sample/media"));
    let request = provisioning_request(None);
    let error = provisioning_filesystem(metadata, &params, &request, Some("tank"))
        .expect_err("two filesystems cannot share one subvolume");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("one subvolume cannot hold both")),
        "{error:?}"
    );
}

#[test]
fn an_appdata_path_needs_the_link_to_resolve_to_a_filesystem() {
    let template = loaded(&provisioning_metadata(), PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);
    let request = provisioning_request(None);
    let error = provisioning_filesystem(metadata, &params, &request, None)
        .expect_err("an unresolvable /appdata link is a refusal");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("/appdata link")),
        "{error:?}"
    );
}

#[test]
fn a_template_with_no_data_parameter_cannot_be_provisioned() {
    let template = loaded(&metadata_without_data_path(), COMPOSE_WITHOUT_DATA);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);
    let error =
        provisioning_filesystem(metadata, &params, &provisioning_request(None), Some("tank"))
            .expect_err("nothing to put in a subvolume");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("no resolved filesystem_path parameter")),
        "{error:?}"
    );
}

// ── Conflicts: an existing subvolume or policy is refused ────────────

#[test]
fn an_existing_subvolume_is_refused_unless_the_caller_asks_to_reuse_it() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);
    let existing = vec!["app-sample".to_string()];

    let error = plan_provisioning(
        metadata,
        "sample",
        &params,
        &provisioning_request(None),
        "tank",
        &existing,
        &[],
    )
    .expect_err("an existing subvolume is refused, not reused silently");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("already exists")),
        "{error:?}"
    );

    // Asking to reuse it is a different, explicit request.
    let mut reuse = provisioning_request(None);
    reuse.subvolume.as_mut().unwrap().reuse_existing = true;
    let plan = plan_provisioning(metadata, "sample", &params, &reuse, "tank", &existing, &[])
        .expect("reuse is allowed when it is asked for");
    assert!(!plan.create_subvolume, "a reused subvolume is not ours");
    assert_eq!(plan.path, "/fs/tank/app-sample");
    assert!(!plan.data_paths.is_empty(), "the data still moves into it");

    // But a quota cannot be applied to somebody else's subvolume.
    reuse.subvolume.as_mut().unwrap().quota_bytes = Some(1024 * 1024 * 1024);
    let error = plan_provisioning(metadata, "sample", &params, &reuse, "tank", &existing, &[])
        .expect_err("a quota on a reused subvolume is refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("cannot be applied to the reused subvolume")),
        "{error:?}"
    );
}

#[test]
fn an_existing_retention_policy_is_refused_rather_than_overwritten() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);
    let mut request = provisioning_request(None);
    request.snapshot_policy = Some(PolicyProvisioning {
        keep_last: 7,
        keep_daily: Some(7),
        keep_weekly: Some(4),
        keep_monthly: Some(6),
    });

    let error = plan_provisioning(
        metadata,
        "sample",
        &params,
        &request,
        "tank",
        &[],
        &["app-sample".to_string()],
    )
    .expect_err("an existing policy is refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("already exists for 'tank/app-sample'")),
        "{error:?}"
    );

    // Without the existing policy the same request plans the rule exactly as
    // `snapshot_policy.set` would have stored it.
    let plan =
        plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[]).expect("plans");
    let policy = plan.policy.expect("the rule is part of the plan");
    assert_eq!(policy.keep_last, 7);
    assert_eq!(policy.keep_daily, Some(7));
    assert_eq!(policy.keep_weekly, Some(4));
    assert_eq!(policy.keep_monthly, Some(6));
    assert!(policy.enabled);
    assert_eq!(
        policy.describe(),
        "keep_last=7,keep_daily=7,keep_weekly=4,keep_monthly=6,enabled=true"
    );
}

#[test]
fn the_retention_rule_is_validated_exactly_like_snapshot_policy_set() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);

    // A rule that keeps nothing is the engine's own refusal.
    let mut request = provisioning_request(None);
    request.snapshot_policy = Some(PolicyProvisioning {
        keep_last: 0,
        keep_daily: None,
        keep_weekly: None,
        keep_monthly: None,
    });
    let error = plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[])
        .expect_err("a rule that keeps nothing is refused");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("must keep at least one snapshot")),
        "{error:?}"
    );

    // As is a count beyond the documented bound.
    request.snapshot_policy = Some(PolicyProvisioning {
        keep_last: crate::router::snapshot_policy::MAX_KEEP_LAST + 1,
        keep_daily: None,
        keep_weekly: None,
        keep_monthly: None,
    });
    let error = plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[])
        .expect_err("an out-of-range count is refused");
    assert!(
        error.iter().any(|problem| problem.contains("keep_last")),
        "{error:?}"
    );
}

#[test]
fn a_policy_or_schedule_without_a_subvolume_is_refused() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);

    let mut request = install_request(None);
    request.snapshot_policy = Some(PolicyProvisioning {
        keep_last: 1,
        keep_daily: None,
        keep_weekly: None,
        keep_monthly: None,
    });
    let error = provisioning_filesystem(metadata, &params, &request, Some("tank"))
        .expect_err("a policy needs a subvolume");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("requires subvolume.create: true")),
        "{error:?}"
    );

    // The same for the schedule, and for the create:false spelling.
    let mut request = provisioning_request(None);
    request.subvolume.as_mut().unwrap().create = false;
    request.scheduled_snapshot = Some(ScheduledSnapshotProvisioning {
        schedule: "daily 03:30".to_string(),
    });
    let error = provisioning_filesystem(metadata, &params, &request, Some("tank"))
        .expect_err("a schedule needs a subvolume");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("subvolume.create: true")),
        "{error:?}"
    );

    // `create: false` on its own is simply not a provisioning request.
    let mut request = provisioning_request(None);
    request.subvolume.as_mut().unwrap().create = false;
    assert!(!request.provisions_storage());
    assert_eq!(
        provisioning_filesystem(metadata, &params, &request, Some("tank")).unwrap(),
        None
    );
}

// ── Quota ─────────────────────────────────────────────────────────────

#[test]
fn a_quota_must_be_positive_and_within_the_storage_ceiling() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);

    let plan_with_quota = |quota: Option<u64>| {
        let mut request = provisioning_request(None);
        request.subvolume.as_mut().unwrap().quota_bytes = quota;
        plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[])
    };

    assert_eq!(
        plan_with_quota(Some(10 * 1024 * 1024 * 1024))
            .expect("a sensible quota")
            .quota_bytes,
        Some(10 * 1024 * 1024 * 1024)
    );
    assert!(plan_with_quota(Some(MAX_QUOTA_BYTES)).is_ok());
    let error = plan_with_quota(Some(0)).expect_err("zero is not a quota");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("greater than zero")),
        "{error:?}"
    );
    let error = plan_with_quota(Some(MAX_QUOTA_BYTES + 1)).expect_err("beyond the ceiling");
    assert!(
        error
            .iter()
            .any(|problem| problem.contains("exceeds the maximum")),
        "{error:?}"
    );
    assert_eq!(plan_with_quota(None).expect("no quota").quota_bytes, None);
}

// ── The scheduled snapshot ────────────────────────────────────────────

#[test]
fn the_scheduled_snapshot_reuses_the_existing_schedule_grammar() {
    let metadata = provisioning_metadata();
    let template = loaded(&metadata, PROVISIONING_COMPOSE);
    let metadata = template.metadata.as_ref().unwrap();
    let params = resolved(&template);

    let plan_with_schedule = |schedule: &str| {
        let mut request = provisioning_request(None);
        request.scheduled_snapshot = Some(ScheduledSnapshotProvisioning {
            schedule: schedule.to_string(),
        });
        plan_provisioning(metadata, "sample", &params, &request, "tank", &[], &[])
    };

    for schedule in ["daily 03:30", "every 6h", "weekly sun 04:00"] {
        let plan = plan_with_schedule(schedule).unwrap_or_else(|problems| {
            panic!("{schedule:?} is valid scheduler grammar: {problems:?}")
        });
        let task = plan.schedule.expect("the task is part of the plan");
        assert_eq!(task.schedule, schedule);
        assert_eq!(task.name, "sample snapshots");
        assert_eq!(
            task.params,
            json!({"filesystem": "tank", "subvolume": "app-sample", "prefix": "sample"})
        );
        // The task must satisfy the executor's own parameter validation.
        crate::router::scheduler::Action::Snapshot
            .validate_params(&task.params)
            .expect("the generated task parameters are valid");
    }

    for schedule in ["", "daily 3:30", "every 0m", "monthly 01"] {
        let error = plan_with_schedule(schedule)
            .expect_err(&format!("{schedule:?} is not scheduler grammar"));
        assert!(
            error
                .iter()
                .any(|problem| problem.starts_with("scheduled snapshot:")),
            "{error:?}"
        );
    }
}

// ── Rollback ──────────────────────────────────────────────────────────

#[tokio::test]
async fn a_failed_install_after_subvolume_creation_removes_the_subvolume() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let plan = sample_plan(true);
    let removed = Arc::new(AtomicUsize::new(0));
    let counter = removed.clone();
    let failure = deploy_provisioned(
        &plan,
        || async {
            Err::<(), InstallFailure>(InstallFailure::Deploy(
                "docker compose up failed".to_string(),
            ))
        },
        move || {
            let counter = counter.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok::<(), String>(())
            }
        },
    )
    .await
    .expect_err("the deploy failed");

    assert_eq!(
        removed.load(Ordering::SeqCst),
        1,
        "the subvolume must be removed exactly once"
    );
    assert_eq!(
        failure.to_string(),
        "docker compose up failed; the provisioned subvolume 'tank/app-sample' was removed again"
    );
    assert!(
        matches!(failure, InstallFailure::Deploy(_)),
        "a failed deploy stays a deploy failure"
    );
}

#[tokio::test]
async fn a_refusal_after_subvolume_creation_keeps_its_kind_and_reports_the_removal() {
    let failure = deploy_provisioned(
        &sample_plan(true),
        || async {
            Err::<(), InstallFailure>(InstallFailure::Refused(
                "rendered compose rejected".to_string(),
            ))
        },
        || async { Ok::<(), String>(()) },
    )
    .await
    .expect_err("the render was refused");
    assert!(matches!(failure, InstallFailure::Refused(_)));
    assert!(failure.to_string().contains("was removed again"));
}

#[tokio::test]
async fn a_reused_subvolume_is_never_removed_by_a_failed_install() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let plan = sample_plan(false);
    let removed = Arc::new(AtomicUsize::new(0));
    let counter = removed.clone();
    let failure = deploy_provisioned(
        &plan,
        || async { Err::<(), InstallFailure>(InstallFailure::Deploy("boom".to_string())) },
        move || {
            let counter = counter.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok::<(), String>(())
            }
        },
    )
    .await
    .expect_err("the deploy failed");
    assert_eq!(
        removed.load(Ordering::SeqCst),
        0,
        "a subvolume this install did not create must never be deleted"
    );
    assert!(failure.to_string().contains("was left in place"));
}

#[tokio::test]
async fn a_failed_cleanup_reports_precisely_what_was_left_and_why() {
    let failure = deploy_provisioned(
        &sample_plan(true),
        || async { Err::<(), InstallFailure>(InstallFailure::Deploy("boom".to_string())) },
        || async { Err::<(), String>("bcachefs: subvolume is busy".to_string()) },
    )
    .await
    .expect_err("the deploy failed");

    let message = failure.to_string();
    assert!(message.contains("could not be removed"), "{message}");
    assert!(message.contains("was left in place"), "{message}");
    assert!(message.contains("subvolume is busy"), "{message}");
    assert!(
        matches!(failure, InstallFailure::Deploy(_)),
        "an appliance left in a half-provisioned state is not a caller-fixable refusal"
    );
}

// ── The authorization gate ────────────────────────────────────────────

#[test]
fn the_provisioning_gate_is_the_strongest_of_the_two_registry_roles() {
    // Compare the mirrors to the registry itself: the comment in the module
    // claims these are `MethodRole::Operator`, and this is what makes that claim
    // load-bearing.
    let (_generator, groups) = crate::registry::build_full_registry();
    let role = |name: &str| {
        groups
            .iter()
            .flat_map(|(_group, methods)| methods.iter())
            .find(|method| method.name == name)
            .map(|method| method.role)
    };
    assert_eq!(role("subvolume.create"), Some(SUBVOLUME_CREATE_ROLE));
    assert_eq!(role("snapshot_policy.set"), Some(SNAPSHOT_POLICY_SET_ROLE));
    assert_eq!(
        role("apps.compose.install"),
        Some(MethodRole::Admin),
        "the baseline gate is root-equivalent because compose install is Admin"
    );
    assert_eq!(role("apps.template.install"), Some(MethodRole::Admin));

    // The "stronger of the two" rule, stated as arithmetic.
    assert_eq!(storage_access(), EndpointAccess::Mutation);
    assert_eq!(
        strongest_access(EndpointAccess::Mutation, storage_access()),
        EndpointAccess::Mutation,
        "the storage half is Operator-level on its own"
    );
    assert_eq!(
        strongest_access(EndpointAccess::RootEquivalent, storage_access()),
        EndpointAccess::RootEquivalent,
        "composed with the compose gate, provisioning can only raise the requirement"
    );
    assert_eq!(
        strongest_access(EndpointAccess::Read, storage_access()),
        EndpointAccess::Mutation
    );
    assert_eq!(
        stronger_role(MethodRole::Operator, MethodRole::Admin),
        MethodRole::Admin
    );
    assert_eq!(
        stronger_role(MethodRole::Any, MethodRole::Operator),
        MethodRole::Operator
    );
}

#[test]
fn a_caller_without_the_stronger_role_is_refused_when_provisioning_is_requested() {
    use crate::auth::{Role, Session, authorize_session};

    fn session(role: Role, scoped: bool) -> Session {
        Session {
            token: "token".into(),
            username: "user".into(),
            role,
            file_principal: None,
            filesystem: scoped.then(|| "tank".into()),
            owner: None,
            created_at: 0,
            must_change_password: false,
            client_ip: None,
        }
    }

    let plain = install_request(None);
    let provisioned = provisioning_request(None);
    assert!(!plain.provisions_storage());
    assert!(provisioned.provisions_storage());

    // A plain install keeps exactly the gate it had before this change.
    assert_eq!(
        required_access(plain.provisions_storage()),
        EndpointAccess::RootEquivalent
    );
    assert_eq!(
        required_access(provisioned.provisions_storage()),
        EndpointAccess::RootEquivalent,
        "provisioning is composed with the compose gate, never substituted for it"
    );

    let operator = session(Role::Operator, false);
    // An operator may create a subvolume and set a policy by hand — that is what
    // `MethodRole::Operator` means for those two methods...
    assert!(authorize_session(&operator, storage_access()).is_ok());
    // ...but a template install that provisions them needs the composed gate.
    assert!(
        authorize_session(&operator, required_access(provisioned.provisions_storage())).is_err(),
        "an operator must not provision storage through a template install"
    );
    // The plain install is unchanged: it was Admin-only before provisioning
    // existed, so the new options cannot have lowered it.
    assert!(authorize_session(&operator, required_access(plain.provisions_storage())).is_err());

    // A read-only caller cannot even manage storage.
    assert!(authorize_session(&session(Role::ReadOnly, false), storage_access()).is_err());

    // An unscoped admin may do both.
    let admin = session(Role::Admin, false);
    assert!(authorize_session(&admin, required_access(provisioned.provisions_storage())).is_ok());
    assert!(authorize_session(&admin, required_access(plain.provisions_storage())).is_ok());

    // A scoped admin is refused either way: the deploy is host-root equivalent.
    let scoped = session(Role::Admin, true);
    assert!(authorize_session(&scoped, required_access(provisioned.provisions_storage())).is_err());
    assert!(authorize_session(&scoped, required_access(plain.provisions_storage())).is_err());
}

#[test]
fn the_raw_provisioning_peek_agrees_with_the_typed_request() {
    // The gate is chosen before the payload is parsed, so the raw peek must
    // agree with the typed `provisions_storage` on every well-formed request:
    // a disagreement would gate one thing and install another.
    let cases = [
        (json!({"id": "sample"}), false),
        (
            json!({"id": "sample", "subvolume": {"create": false}}),
            false,
        ),
        (json!({"id": "sample", "snapshot_policy": null}), false),
        (json!({"id": "sample", "subvolume": {"create": true}}), true),
        (
            json!({"id": "sample", "snapshot_policy": {"keep_last": 7}}),
            true,
        ),
        (
            json!({"id": "sample", "scheduled_snapshot": {"schedule": "daily 03:30"}}),
            true,
        ),
    ];
    for (params, expected) in cases {
        let typed: TemplateInstallRequest = serde_json::from_value(params.clone())
            .unwrap_or_else(|error| panic!("{params} must parse: {error}"));
        assert_eq!(typed.provisions_storage(), expected, "{params}");
        let request: nasty_common::Request = serde_json::from_value(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "apps.template.install",
            "params": params,
        }))
        .expect("valid request");
        assert_eq!(
            request_provisions_storage(&request),
            expected,
            "raw peek disagrees for {params}"
        );
    }
}

// ── Wire shape ────────────────────────────────────────────────────────

#[test]
fn a_request_without_provisioning_parses_and_provisions_nothing() {
    let parsed: TemplateInstallRequest =
        serde_json::from_value(json!({"id": "jellyfin", "params": {}})).expect("parses");
    assert!(!parsed.provisions_storage());
    assert!(parsed.subvolume.is_none());
    assert!(parsed.snapshot_policy.is_none());
    assert!(parsed.scheduled_snapshot.is_none());

    // The whole provisioning request round-trips.
    let parsed: TemplateInstallRequest = serde_json::from_value(json!({
        "id": "jellyfin",
        "name": "cinema",
        "params": {"http_port": 8096},
        "subvolume": {"create": true, "name": "app-cinema", "quota_bytes": 5368709120u64},
        "snapshot_policy": {"keep_last": 7, "keep_daily": 7},
        "scheduled_snapshot": {"schedule": "daily 03:30"}
    }))
    .expect("parses");
    assert!(parsed.provisions_storage());
    let subvolume = parsed.subvolume.as_ref().expect("subvolume");
    assert!(subvolume.create);
    assert_eq!(subvolume.name.as_deref(), Some("app-cinema"));
    assert_eq!(subvolume.quota_bytes, Some(5 * 1024 * 1024 * 1024));
    assert!(!subvolume.reuse_existing, "reuse must be opt-in");
    assert_eq!(parsed.snapshot_policy.as_ref().unwrap().keep_last, 7);
    assert_eq!(
        parsed.scheduled_snapshot.as_ref().unwrap().schedule,
        "daily 03:30"
    );
}

#[test]
fn the_provisioning_blocks_reject_unknown_fields() {
    for document in [
        json!({"id": "x", "subvolume": {"create": true, "nope": 1}}),
        json!({"id": "x", "snapshot_policy": {"keep_last": 1, "nope": 1}}),
        json!({"id": "x", "scheduled_snapshot": {"schedule": "daily 03:30", "nope": 1}}),
    ] {
        assert!(
            serde_json::from_value::<TemplateInstallRequest>(document.clone()).is_err(),
            "{document} must be refused"
        );
    }
}
