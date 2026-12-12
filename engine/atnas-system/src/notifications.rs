//! Notification channels — SMTP, Telegram, Webhook, ntfy, Signal — and the
//! bounded delivery history that answers "did that alert actually reach me?".
//!
//! A send used to leave no durable trace: [`send_event`] logged through
//! `tracing` (journald, unstructured) and nothing else, so once an incident was
//! over there was no way to tell a delivered alert from one a channel quietly
//! rejected. Every attempt — including the failed and the skipped ones — is now
//! appended to a ring buffer at [`HISTORY_PATH`] and served by
//! `system.notifications.history`. The write is best-effort on purpose: a full
//! or read-only state partition must never cost the operator the notification
//! itself.

use std::path::Path;

use atnas_common::secrets::{self, EncryptedBlob};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tracing::{debug, info, warn};

const CONFIG_PATH: &str = "/var/lib/atnas/notifications.json";

/// Placeholder shown in place of a secret over the API. An update that
/// echoes this value back means "keep the stored secret".
const REDACTED: &str = "***";

// ── Types ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, Default)]
pub struct NotificationConfig {
    pub channels: Vec<ChannelConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChannelConfig {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    #[serde(flatten)]
    pub channel: ChannelType,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelType {
    Smtp {
        host: String,
        port: u16,
        username: String,
        /// Legacy plaintext SMTP password. Encrypted into
        /// `password_encrypted` at rest when the secrets backend is
        /// healthy, and redacted to `***` in API responses.
        #[serde(default)]
        password: String,
        /// SMTP password encrypted at rest via systemd-creds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password_encrypted: Option<EncryptedBlob>,
        from: String,
        to: String,
    },
    Telegram {
        /// Legacy plaintext bot token; see `bot_token_encrypted`.
        #[serde(default)]
        bot_token: String,
        /// Telegram bot token encrypted at rest via systemd-creds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bot_token_encrypted: Option<EncryptedBlob>,
        chat_id: String,
    },
    Webhook {
        url: String,
        #[serde(default)]
        headers: std::collections::HashMap<String, String>,
        /// HMAC-SHA256 signing key. When set, every webhook POST carries
        /// an `X-ATNAS-Signature: sha256=<hex>` header that's the HMAC
        /// of the raw body. Receivers verify the request really came
        /// from ATNAS by recomputing the signature with the shared
        /// secret. Optional — old webhook configs without a secret
        /// still work, just unsigned.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        secret: Option<String>,
        /// Signing secret encrypted at rest via systemd-creds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        secret_encrypted: Option<EncryptedBlob>,
    },
    Ntfy {
        server_url: String,
        topic: String,
        #[serde(default)]
        token: Option<String>,
        /// Bearer token encrypted at rest via systemd-creds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token_encrypted: Option<EncryptedBlob>,
    },
    Signal {
        api_url: String,
        from_number: String,
        to_number: String,
    },
}

// ── Config persistence ─────────────────────────────────────────

impl NotificationConfig {
    pub fn load() -> Self {
        std::fs::read_to_string(CONFIG_PATH)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub async fn save(&self) -> Result<(), String> {
        use std::os::unix::fs::PermissionsExt;
        let json = serde_json::to_string_pretty(self).map_err(|e| format!("serialize: {e}"))?;
        tokio::fs::write(CONFIG_PATH, json)
            .await
            .map_err(|e| format!("write {CONFIG_PATH}: {e}"))?;
        // Contains SMTP passwords, Telegram bot tokens, webhook URLs.
        tokio::fs::set_permissions(CONFIG_PATH, std::fs::Permissions::from_mode(0o600))
            .await
            .map_err(|e| format!("chmod {CONFIG_PATH}: {e}"))
    }
}

// ── Encrypt-at-rest for channel secrets (systemd-creds) ─────────

/// `systemd-creds` AEAD name binding a channel secret to host + channel + field.
fn secret_name(channel_id: &str, field: &str) -> String {
    format!("nasty.notifications.{channel_id}.{field}")
}

/// Seal one plaintext secret. Empty → `None` (nothing to seal). On
/// systemd-creds failure, warn and return `None` so the caller keeps
/// the plaintext (degraded, not broken).
async fn seal(name: &str, plain: &str) -> Option<EncryptedBlob> {
    if plain.is_empty() {
        return None;
    }
    match secrets::encrypt(name, plain).await {
        Ok(blob) => Some(blob),
        Err(e) => {
            warn!("Failed to encrypt {name} — keeping plaintext: {e}");
            None
        }
    }
}

/// Decrypt one secret blob; warn + `None` on failure.
async fn unseal(name: &str, blob: &EncryptedBlob) -> Option<String> {
    match secrets::decrypt(name, blob).await {
        Ok(plain) => Some(plain),
        Err(e) => {
            warn!("Failed to decrypt {name}: {e}");
            None
        }
    }
}

impl ChannelType {
    /// Stable wire name for this channel kind. Used by the delivery history
    /// and its filter so rows and filters cannot drift from the enum.
    pub fn kind(&self) -> &'static str {
        match self {
            ChannelType::Smtp { .. } => "smtp",
            ChannelType::Telegram { .. } => "telegram",
            ChannelType::Webhook { .. } => "webhook",
            ChannelType::Ntfy { .. } => "ntfy",
            ChannelType::Signal { .. } => "signal",
        }
    }

    /// True when this channel holds a sealed secret blob.
    fn has_encrypted_secret(&self) -> bool {
        matches!(
            self,
            ChannelType::Smtp {
                password_encrypted: Some(_),
                ..
            } | ChannelType::Telegram {
                bot_token_encrypted: Some(_),
                ..
            } | ChannelType::Webhook {
                secret_encrypted: Some(_),
                ..
            } | ChannelType::Ntfy {
                token_encrypted: Some(_),
                ..
            }
        )
    }

    /// Copy with secrets masked to `***` (when set) and ciphertext dropped.
    pub fn redacted(&self) -> ChannelType {
        let mut c = self.clone();
        match &mut c {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                if !password.is_empty() || password_encrypted.is_some() {
                    *password = REDACTED.to_string();
                }
                *password_encrypted = None;
            }
            ChannelType::Telegram {
                bot_token,
                bot_token_encrypted,
                ..
            } => {
                if !bot_token.is_empty() || bot_token_encrypted.is_some() {
                    *bot_token = REDACTED.to_string();
                }
                *bot_token_encrypted = None;
            }
            ChannelType::Webhook {
                secret,
                secret_encrypted,
                ..
            } => {
                if secret.is_some() || secret_encrypted.is_some() {
                    *secret = Some(REDACTED.to_string());
                }
                *secret_encrypted = None;
            }
            ChannelType::Ntfy {
                token,
                token_encrypted,
                ..
            } => {
                if token.is_some() || token_encrypted.is_some() {
                    *token = Some(REDACTED.to_string());
                }
                *token_encrypted = None;
            }
            ChannelType::Signal { .. } => {}
        }
        c
    }
}

impl ChannelConfig {
    /// Copy with secrets redacted for API responses.
    pub fn redacted(&self) -> ChannelConfig {
        ChannelConfig {
            channel: self.channel.redacted(),
            ..self.clone()
        }
    }

    /// Seal the channel's plaintext secret at rest before persisting.
    /// Idempotent (already-sealed → no-op). Degraded backend keeps the
    /// plaintext (see [`seal`]).
    async fn encrypt_secrets_in_place(&mut self) {
        let id = self.id.clone();
        match &mut self.channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                if password_encrypted.is_none()
                    && let Some(blob) = seal(&secret_name(&id, "smtp_password"), password).await
                {
                    *password_encrypted = Some(blob);
                    password.clear();
                }
            }
            ChannelType::Telegram {
                bot_token,
                bot_token_encrypted,
                ..
            } => {
                if bot_token_encrypted.is_none()
                    && let Some(blob) =
                        seal(&secret_name(&id, "telegram_bot_token"), bot_token).await
                {
                    *bot_token_encrypted = Some(blob);
                    bot_token.clear();
                }
            }
            ChannelType::Webhook {
                secret,
                secret_encrypted,
                ..
            } => {
                if secret_encrypted.is_none()
                    && let Some(plain) = secret.as_deref()
                    && let Some(blob) = seal(&secret_name(&id, "webhook_secret"), plain).await
                {
                    *secret_encrypted = Some(blob);
                    *secret = None;
                }
            }
            ChannelType::Ntfy {
                token,
                token_encrypted,
                ..
            } => {
                if token_encrypted.is_none()
                    && let Some(plain) = token.as_deref()
                    && let Some(blob) = seal(&secret_name(&id, "ntfy_token"), plain).await
                {
                    *token_encrypted = Some(blob);
                    *token = None;
                }
            }
            ChannelType::Signal { .. } => {}
        }
    }

    /// A copy of the channel with secrets decrypted into the plaintext
    /// fields, ready for [`send_to_channel`].
    async fn resolved_channel(&self) -> ChannelType {
        let id = &self.id;
        let mut channel = self.channel.clone();
        match &mut channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                if let Some(blob) = password_encrypted.take()
                    && let Some(plain) = unseal(&secret_name(id, "smtp_password"), &blob).await
                {
                    *password = plain;
                }
            }
            ChannelType::Telegram {
                bot_token,
                bot_token_encrypted,
                ..
            } => {
                if let Some(blob) = bot_token_encrypted.take()
                    && let Some(plain) = unseal(&secret_name(id, "telegram_bot_token"), &blob).await
                {
                    *bot_token = plain;
                }
            }
            ChannelType::Webhook {
                secret,
                secret_encrypted,
                ..
            } => {
                if let Some(blob) = secret_encrypted.take()
                    && let Some(plain) = unseal(&secret_name(id, "webhook_secret"), &blob).await
                {
                    *secret = Some(plain);
                }
            }
            ChannelType::Ntfy {
                token,
                token_encrypted,
                ..
            } => {
                if let Some(blob) = token_encrypted.take()
                    && let Some(plain) = unseal(&secret_name(id, "ntfy_token"), &blob).await
                {
                    *token = Some(plain);
                }
            }
            ChannelType::Signal { .. } => {}
        }
        channel
    }

    /// Carry forward the stored secret when the incoming update echoed
    /// the `***` placeholder (operator didn't change it).
    fn merge_secrets_from(&mut self, existing: &ChannelConfig) {
        match (&mut self.channel, &existing.channel) {
            (
                ChannelType::Smtp {
                    password,
                    password_encrypted,
                    ..
                },
                ChannelType::Smtp {
                    password: ex,
                    password_encrypted: ex_enc,
                    ..
                },
            ) if password == REDACTED => {
                *password = ex.clone();
                *password_encrypted = ex_enc.clone();
            }
            (
                ChannelType::Telegram {
                    bot_token,
                    bot_token_encrypted,
                    ..
                },
                ChannelType::Telegram {
                    bot_token: ex,
                    bot_token_encrypted: ex_enc,
                    ..
                },
            ) if bot_token == REDACTED => {
                *bot_token = ex.clone();
                *bot_token_encrypted = ex_enc.clone();
            }
            (
                ChannelType::Webhook {
                    secret,
                    secret_encrypted,
                    ..
                },
                ChannelType::Webhook {
                    secret: ex,
                    secret_encrypted: ex_enc,
                    ..
                },
            ) if secret.as_deref() == Some(REDACTED) => {
                *secret = ex.clone();
                *secret_encrypted = ex_enc.clone();
            }
            (
                ChannelType::Ntfy {
                    token,
                    token_encrypted,
                    ..
                },
                ChannelType::Ntfy {
                    token: ex,
                    token_encrypted: ex_enc,
                    ..
                },
            ) if token.as_deref() == Some(REDACTED) => {
                *token = ex.clone();
                *token_encrypted = ex_enc.clone();
            }
            _ => {}
        }
    }
}

impl NotificationConfig {
    /// Copy with every channel's secrets redacted for API responses.
    pub fn redacted(&self) -> NotificationConfig {
        NotificationConfig {
            channels: self.channels.iter().map(|c| c.redacted()).collect(),
        }
    }

    /// Persist an operator update: carry forward secrets the UI echoed
    /// as `***`, seal new plaintext secrets at rest, then save.
    pub async fn apply_update(mut self) -> Result<(), String> {
        let existing = NotificationConfig::load();
        let by_id: std::collections::HashMap<&str, &ChannelConfig> = existing
            .channels
            .iter()
            .map(|c| (c.id.as_str(), c))
            .collect();
        for ch in &mut self.channels {
            if let Some(prev) = by_id.get(ch.id.as_str()) {
                ch.merge_secrets_from(prev);
            }
            ch.encrypt_secrets_in_place().await;
        }
        self.save().await
    }

    /// Eagerly seal plaintext secrets left on disk from before
    /// encrypt-at-rest. Called once on boot; idempotent, no-op when
    /// already sealed / empty / backend unavailable.
    pub async fn migrate_secrets() {
        let mut config = NotificationConfig::load();
        let mut changed = false;
        for ch in &mut config.channels {
            let before = ch.channel.has_encrypted_secret();
            ch.encrypt_secrets_in_place().await;
            if ch.channel.has_encrypted_secret() != before {
                changed = true;
            }
        }
        if changed {
            match config.save().await {
                Ok(()) => info!("Migrated notification channel secrets to systemd-creds"),
                Err(e) => warn!("Failed to persist migrated notification secrets: {e}"),
            }
        }
    }
}

/// Test a saved channel by id: resolve its sealed secrets, then send a
/// test event. Used by the WebUI so testing an existing channel never
/// requires the secret to leave the engine.
pub async fn test_saved_channel(id: &str) -> Result<String, String> {
    let config = NotificationConfig::load();
    let ch = config
        .channels
        .iter()
        .find(|c| c.id == id)
        .ok_or_else(|| format!("notification channel '{id}' not found"))?;
    let resolved = ch.resolved_channel().await;
    test_channel(&resolved).await
}

// ── Delivery history ───────────────────────────────────────────
//
// Why a second store instead of deriving from something that already exists:
//
// * the audit log (`/var/lib/atnas/audit.log`) never records a notification
//   send — `auth::audit` is called from login, file copies, restores and log
//   streams, not from the dispatcher — so there is nothing to derive from;
// * the alert store (`/var/lib/atnas/alerts.json`) keeps only the *currently
//   active* occurrences: a resolved alert is pruned from `active_instances` on
//   the next evaluation, so it cannot answer "was I told?" either;
// * journald has the `tracing` lines, but per-channel success/failure there is
//   unstructured prose with no channel id, recipient or retry count to query.
//
// A dedicated bounded ring buffer is therefore the smallest honest answer. It
// is written on every attempt, including failures and disabled channels, so an
// empty-looking history means "nothing was attempted", never "only the good
// news was kept".

/// Ring-buffer file. `/var/lib/atnas` is the engine's StateDirectory, next to
/// `notifications.json` and `alerts.json`.
const HISTORY_PATH: &str = "/var/lib/atnas/notifications-history.json";

/// How many attempts are retained. A record is a few hundred bytes, so the
/// file stays well under a megabyte; alert traffic is one event per
/// rule/source lifecycle, not a per-minute stream, so 500 covers months of
/// alerting on a normal NAS.
pub const HISTORY_CAPACITY: usize = 500;

/// Page size when the caller does not pass `limit`.
const HISTORY_DEFAULT_LIMIT: usize = 100;

/// A channel that returns a 40 KiB HTML error page must not put that in every
/// history row, nor in every WebUI tooltip.
const HISTORY_ERROR_MAX_CHARS: usize = 300;

/// Alert rule names are user data and short, but they still come from the
/// wire; bound them like everything else that lands in the store.
const HISTORY_RULE_MAX_CHARS: usize = 120;

/// What happened to one delivery attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryOutcome {
    /// The channel accepted the message.
    Delivered,
    /// The channel rejected it, or the request never completed.
    Failed,
    /// Nothing was sent because the channel is disabled. Recorded so that
    /// "my phone never buzzed" has a visible cause in the history instead of
    /// an empty list.
    Skipped,
    /// The channel explicitly rate-limited us. Kept apart from `Failed`
    /// because the remedy is to wait or slow down, not to re-check
    /// credentials. Detected from the channel's own error text (HTTP 429 /
    /// "too many requests" / "rate limit").
    RateLimited,
}

/// One delivery attempt, as shown to an operator.
///
/// The recipient is stored already masked and the error text already scrubbed:
/// this type never holds a raw address or a channel secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DeliveryRecord {
    /// Unix seconds (UTC) at which the attempt finished.
    pub ts: u64,
    /// Event class: `alert.fired`, `alert.resolved`, `test`.
    #[serde(default)]
    pub event_type: String,
    /// Event id shared by every channel of one alert lifecycle, so the rows
    /// for one incident can be grouped.
    #[serde(default)]
    pub event_id: String,
    /// Alert rule name when this send came from an alert; `None` for a test.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert_rule: Option<String>,
    /// Channel config id (`notifications.config.get`).
    pub channel_id: String,
    /// Operator-facing channel name.
    pub channel_name: String,
    /// Channel kind: `smtp` / `telegram` / `webhook` / `ntfy` / `signal`.
    pub channel_kind: String,
    /// Recipient, masked by [`mask_target`]. The raw address is never stored.
    pub target: String,
    pub outcome: DeliveryOutcome,
    /// The channel's error text for a failure or rate limit, or the skip
    /// reason. Channel secrets (bot tokens, SMTP password, webhook URL/path)
    /// are replaced with `***` and the text is capped at
    /// [`HISTORY_ERROR_MAX_CHARS`] characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Retries spent before the outcome was final. Today only the webhook
    /// driver retries (3 attempts with 5 s / 30 s backoff); SMTP, Telegram,
    /// ntfy and Signal are one-shot, so this stays 0 for them.
    #[serde(default)]
    pub retries: u32,
}

/// Persisted shape of the history file.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct HistoryFile {
    /// Engine version that first created this store. Surfaced as "history
    /// begins with vX" so an empty page is not mistaken for "nothing was
    /// ever sent".
    #[serde(default)]
    version: String,
    /// Oldest first.
    #[serde(default)]
    records: Vec<DeliveryRecord>,
}

/// One page of delivery history plus the bounds it came from.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct NotificationHistory {
    /// Newest first.
    pub records: Vec<DeliveryRecord>,
    /// Ring-buffer size: once `records` reaches this length, older attempts
    /// were evicted.
    pub capacity: usize,
    /// Engine version that started recording — the honest lower bound of the
    /// history.
    pub since_version: String,
}

/// Filters for `system.notifications.history`.
#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
pub struct NotificationHistoryParams {
    /// Maximum rows to return (1–500, default 100).
    pub limit: Option<usize>,
    /// Channel id or channel kind (`smtp`/`telegram`/`webhook`/`ntfy`/`signal`).
    pub channel: Option<String>,
    /// Only attempts at or after this Unix time (seconds).
    pub since: Option<u64>,
    /// Only this outcome.
    pub outcome: Option<DeliveryOutcome>,
}

/// Recipient masking. What is shown, per channel:
///
/// | channel | `target` |
/// |---|---|
/// | SMTP | first character of the local part + `***@domain` (`j***@example.com`) |
/// | Telegram | `***` + last four characters of the chat id |
/// | Signal | `***` + last four characters of the recipient number |
/// | Webhook | scheme + host only, credential-bearing path replaced (`https://hooks.slack.com/***`) |
/// | ntfy | scheme + host only, topic replaced (`https://ntfy.sh/***`) |
///
/// Four trailing characters tell two chats apart without publishing a usable
/// id, and the mail domain stays visible because "did it go to the right
/// domain?" is a real operational question.
fn mask_target(channel: &ChannelType) -> String {
    match channel {
        ChannelType::Smtp { to, .. } => mask_email(to),
        ChannelType::Telegram { chat_id, .. } => mask_tail(chat_id, 4),
        ChannelType::Webhook { url, .. } => mask_endpoint(url),
        ChannelType::Ntfy {
            server_url, topic, ..
        } => mask_endpoint(&format!("{server_url}/{topic}")),
        ChannelType::Signal { to_number, .. } => mask_tail(to_number, 4),
    }
}

fn mask_email(address: &str) -> String {
    match address.split_once('@') {
        Some((local, domain)) if !domain.is_empty() => {
            let initial = local.chars().next().unwrap_or('?');
            format!("{initial}***@{domain}")
        }
        // Not an address at all (a misconfigured channel, an empty value):
        // there is no safe part to keep.
        _ => "***".to_string(),
    }
}

fn mask_tail(value: &str, keep: usize) -> String {
    let characters: Vec<char> = value.chars().collect();
    if characters.len() <= keep {
        return "***".to_string();
    }
    let tail: String = characters[characters.len() - keep..].iter().collect();
    format!("***{tail}")
}

fn mask_endpoint(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return "***".to_string();
    };
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .trim();
    if host.is_empty() {
        return "***".to_string();
    }
    format!("{scheme}://{host}/***")
}

/// Values that must never reach the history file, even inside an error string.
///
/// This is not belt-and-braces: `reqwest` errors embed the request URL, and for
/// Telegram the bot token *is* part of that URL (`.../bot<token>/sendMessage`),
/// so without scrubbing by value the token would be written to the store and
/// rendered in the WebUI. Short values are skipped so a one-character chat id
/// cannot shred the surrounding sentence.
fn sensitive_values(channel: &ChannelType) -> Vec<String> {
    let mut values: Vec<String> = Vec::new();
    let mut push = |value: &str| {
        if value.chars().count() >= 4 {
            values.push(value.to_string());
        }
    };
    match channel {
        ChannelType::Smtp { password, to, .. } => {
            push(password);
            push(to);
        }
        ChannelType::Telegram {
            bot_token, chat_id, ..
        } => {
            push(bot_token);
            push(chat_id);
        }
        ChannelType::Webhook { url, secret, .. } => {
            push(url);
            if let Some(secret) = secret {
                push(secret);
            }
        }
        ChannelType::Ntfy {
            server_url,
            topic,
            token,
            ..
        } => {
            push(server_url);
            push(topic);
            if let Some(token) = token {
                push(token);
            }
        }
        ChannelType::Signal {
            api_url,
            from_number,
            to_number,
            ..
        } => {
            push(api_url);
            push(from_number);
            push(to_number);
        }
    }
    values
}

fn scrub_error(text: &str, channel: &ChannelType) -> String {
    let mut scrubbed = text.to_string();
    for value in sensitive_values(channel) {
        scrubbed = scrubbed.replace(&value, "***");
    }
    truncate_chars(&scrubbed, HISTORY_ERROR_MAX_CHARS)
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// Classify a channel error. Rate limiting is the one failure an operator
/// should not chase as a configuration bug — the credentials are fine, the
/// channel asked us to back off — so it gets its own outcome.
fn classify_error(error: &str) -> DeliveryOutcome {
    let lowered = error.to_ascii_lowercase();
    if lowered.contains("429")
        || lowered.contains("too many requests")
        || lowered.contains("rate limit")
    {
        DeliveryOutcome::RateLimited
    } else {
        DeliveryOutcome::Failed
    }
}

/// Serialises read-modify-write on the ring buffer: two alert cycles recording
/// at the same moment must not both load the old file and drop the other's row.
static HISTORY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Load the store, recovering a corrupt file by side-saving it. A missing file
/// is a first run, not an error.
async fn read_history(path: &Path) -> HistoryFile {
    atnas_common::load_singleton_or_recover(path).await
}

/// Append one record, evicting the oldest beyond [`HISTORY_CAPACITY`].
///
/// Crash safety: the whole document is written to a sibling `.tmp` and renamed
/// over the store, so a reader (or a reboot mid-write) never sees half a JSON
/// document. An `Err` means "history is unavailable"; the caller must never
/// turn that into a failed send.
async fn append_history(path: &Path, record: DeliveryRecord) -> std::io::Result<()> {
    let _guard = HISTORY_LOCK.lock().await;

    let mut file = read_history(path).await;
    if file.version.is_empty() {
        file.version = env!("CARGO_PKG_VERSION").to_string();
    }
    file.records.push(record);
    let overflow = file.records.len().saturating_sub(HISTORY_CAPACITY);
    if overflow > 0 {
        file.records.drain(..overflow);
    }
    let json = serde_json::to_string(&file).map_err(std::io::Error::other)?;

    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        tokio::fs::create_dir_all(parent).await?;
    }
    let tmp = path.with_extension("json.tmp");
    tokio::fs::write(&tmp, &json).await?;
    // The store carries recipient fragments and channel error text; keep it
    // as private as notifications.json.
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await?;
    }
    tokio::fs::rename(&tmp, path).await
}

/// Record an attempt without ever failing the send. Called on the alert hot
/// path, where a bad state partition must cost the history, not the alert.
async fn record_delivery(path: &Path, record: DeliveryRecord) {
    if let Err(e) = append_history(path, record).await {
        warn!("Failed to record notification delivery history: {e}");
    }
}

/// Read a bounded page of history, newest first.
pub async fn history(params: &NotificationHistoryParams) -> NotificationHistory {
    history_from(Path::new(HISTORY_PATH), params).await
}

async fn history_from(path: &Path, params: &NotificationHistoryParams) -> NotificationHistory {
    let file = read_history(path).await;
    let since_version = if file.version.is_empty() {
        env!("CARGO_PKG_VERSION").to_string()
    } else {
        file.version
    };
    let mut records: Vec<DeliveryRecord> = file
        .records
        .into_iter()
        .rev()
        .filter(|record| {
            params.channel.as_deref().is_none_or(|channel| {
                record.channel_id == channel || record.channel_kind == channel
            })
        })
        .filter(|record| params.since.is_none_or(|since| record.ts >= since))
        .filter(|record| {
            params
                .outcome
                .is_none_or(|outcome| record.outcome == outcome)
        })
        .collect();
    let limit = params
        .limit
        .unwrap_or(HISTORY_DEFAULT_LIMIT)
        .clamp(1, HISTORY_CAPACITY);
    records.truncate(limit);
    NotificationHistory {
        records,
        capacity: HISTORY_CAPACITY,
        since_version,
    }
}

/// Result of one attempt, before masking/storage.
#[derive(Debug, Clone, PartialEq, Eq)]
struct DeliveryReport {
    outcome: DeliveryOutcome,
    error: Option<String>,
    retries: u32,
}

impl DeliveryReport {
    fn from_attempt(attempt: Attempt) -> Self {
        match attempt.result {
            Ok(()) => Self {
                outcome: DeliveryOutcome::Delivered,
                error: None,
                retries: attempt.retries,
            },
            Err(error) => Self {
                outcome: classify_error(&error),
                error: Some(error),
                retries: attempt.retries,
            },
        }
    }

    /// A disabled channel: nothing was sent, and that is worth a row.
    fn skipped() -> Self {
        Self {
            outcome: DeliveryOutcome::Skipped,
            error: Some("channel disabled".to_string()),
            retries: 0,
        }
    }
}

fn record_for(
    channel: &ChannelConfig,
    resolved: &ChannelType,
    event: &Event<'_>,
    report: &DeliveryReport,
) -> DeliveryRecord {
    DeliveryRecord {
        ts: now_unix(),
        event_type: event.event_type.to_string(),
        event_id: event.event_id.to_string(),
        alert_rule: alert_rule_name(event),
        channel_id: channel.id.clone(),
        channel_name: channel.name.clone(),
        channel_kind: resolved.kind().to_string(),
        target: mask_target(resolved),
        outcome: report.outcome,
        error: report
            .error
            .as_deref()
            .map(|error| scrub_error(error, resolved)),
        retries: report.retries,
    }
}

/// The rule name rides in the webhook payload's `data` (the serialised
/// alert occurrence), so the history can say *which* rule was not delivered.
fn alert_rule_name(event: &Event<'_>) -> Option<String> {
    event
        .data
        .get("rule_name")
        .and_then(|value| value.as_str())
        .map(|name| truncate_chars(name, HISTORY_RULE_MAX_CHARS))
}

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// One channel driver call plus how many retries it used.
struct Attempt {
    result: Result<(), String>,
    retries: u32,
}

impl Attempt {
    fn once(result: Result<(), String>) -> Self {
        Self { result, retries: 0 }
    }
}

/// Deliver to one channel and record the attempt. Disabled channels are
/// recorded as skipped without attempting anything.
async fn deliver_one(
    channel: &ChannelConfig,
    event: &Event<'_>,
    history_path: &Path,
) -> DeliveryReport {
    if !channel.enabled {
        let report = DeliveryReport::skipped();
        let stored = record_for(channel, &channel.channel, event, &report);
        record_delivery(history_path, stored).await;
        return report;
    }

    // Decrypt sealed secrets into a plaintext copy just for this send. Masking
    // and scrubbing use that copy, because the recipient and the secrets are
    // the values an error string could leak.
    let resolved = channel.resolved_channel().await;
    let report = DeliveryReport::from_attempt(attempt_channel(&resolved, event).await);
    let stored = record_for(channel, &resolved, event, &report);
    record_delivery(history_path, stored).await;
    report
}

/// Result of a recorded test send, shaped so the WebUI can show the channel's
/// own error inline instead of a generic toast.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct TestSendResult {
    pub channel_id: String,
    /// Channel kind, for the UI label.
    pub channel_kind: String,
    /// Recipient, masked exactly like a history row.
    pub target: String,
    pub outcome: DeliveryOutcome,
    /// Scrubbed, bounded channel error; `None` when delivered.
    pub error: Option<String>,
    pub retries: u32,
}

/// Send a fixed test message through a saved channel and record it exactly
/// like a real alert. A disabled channel is still attempted: verifying a
/// channel before enabling it is the whole point of a test send.
pub async fn test_saved_channel_with_result(id: &str) -> Result<TestSendResult, String> {
    let config = NotificationConfig::load();
    let channel = config
        .channels
        .iter()
        .find(|channel| channel.id == id)
        .ok_or_else(|| format!("notification channel '{id}' not found"))?;

    let resolved = channel.resolved_channel().await;
    let event_id = generate_event_id();
    let event = test_event(&event_id);
    let report = DeliveryReport::from_attempt(attempt_channel(&resolved, &event).await);
    let stored = record_for(channel, &resolved, &event, &report);
    let target = stored.target.clone();
    record_delivery(Path::new(HISTORY_PATH), stored).await;

    Ok(TestSendResult {
        channel_id: channel.id.clone(),
        channel_kind: resolved.kind().to_string(),
        target,
        outcome: report.outcome,
        error: report
            .error
            .as_deref()
            .map(|error| scrub_error(error, &resolved)),
        retries: report.retries,
    })
}

fn test_event<'a>(event_id: &'a str) -> Event<'a> {
    Event {
        event_type: "test",
        event_id,
        subject: "ATNAS Test",
        body: "This is a test notification from ATNAS.",
        data: serde_json::json!({ "test": true }),
    }
}

// ── Dispatcher ─────────────────────────────────────────────────

/// Structured event payload carried by webhooks. Human-readable
/// channels (SMTP, Telegram, Ntfy, Signal) ignore the typed `data`
/// field and use `subject`/`body` like before — they're consumed by
/// humans reading the message. The webhook channel uses the typed
/// fields so integration tools (Home Assistant, n8n, monitoring
/// receivers) can match on `event_type` and pull values out of
/// `data` without parsing the human string.
#[derive(Debug, Clone)]
pub struct Event<'a> {
    /// Stable identifier for the event class (`"alert.fired"`,
    /// `"test"`, …). Receivers route on this.
    pub event_type: &'a str,
    /// Per-event identifier — operators correlate retries / dedupe
    /// on this. The webhook re-uses the same id across all retry
    /// attempts so a receiver that sees the same id twice can drop
    /// the duplicate.
    pub event_id: &'a str,
    /// Human subject (used as-is by SMTP/Telegram/Ntfy/Signal).
    pub subject: &'a str,
    /// Human body (same).
    pub body: &'a str,
    /// Typed payload for the webhook receiver. Channels other than
    /// webhook ignore this. `serde_json::Value` rather than a
    /// generic so the caller doesn't have to bake event-type-specific
    /// types into the notifications crate.
    pub data: serde_json::Value,
}

/// Send a notification to all enabled channels. Backward-compatible
/// thin wrapper that wraps the legacy subject/body call shape into
/// an event with no typed `data` — old callers don't have to thread
/// structured data through. New callers should prefer `send_event`
/// directly so webhook consumers get the typed payload.
pub async fn send(config: &NotificationConfig, subject: &str, body: &str) {
    let event = Event {
        event_type: "notification",
        event_id: &generate_event_id(),
        subject,
        body,
        data: serde_json::Value::Null,
    };
    send_event(config, &event).await;
}

/// Fan an event out to every channel. Each attempt — delivered, failed,
/// rate-limited or skipped because the channel is disabled — is appended to
/// the delivery history. One channel's failure never blocks the others, and a
/// history write failure never turns a delivered alert into an error.
pub async fn send_event(config: &NotificationConfig, event: &Event<'_>) {
    let history_path = Path::new(HISTORY_PATH);
    for channel in &config.channels {
        let report = deliver_one(channel, event, history_path).await;
        match report.outcome {
            DeliveryOutcome::Delivered => {
                info!("Notification sent to '{}' ({})", channel.name, channel.id);
            }
            DeliveryOutcome::Skipped => {
                debug!(
                    "Notification channel '{}' ({}) is disabled — skipped",
                    channel.name, channel.id
                );
            }
            outcome => warn!(
                "Notification to '{}' ({}) {outcome:?}: {}",
                channel.name,
                channel.id,
                report.error.as_deref().unwrap_or("no error text")
            ),
        }
    }
}

/// Test a specific channel configuration by sending a synthetic test event.
/// The channel is not saved yet, so there is no id to attribute a history row
/// to; the saved-channel variant (`test_saved_channel_with_result`) records.
pub async fn test_channel(channel: &ChannelType) -> Result<String, String> {
    let event_id = generate_event_id();
    let event = test_event(&event_id);
    match attempt_channel(channel, &event).await.result {
        Ok(()) => Ok("Test notification sent successfully".to_string()),
        Err(error) => Err(error),
    }
}

/// Drive one channel, carrying the retry count back to the caller so the
/// history can show "2 retries" rather than implying a clean first try.
async fn attempt_channel(channel: &ChannelType, event: &Event<'_>) -> Attempt {
    match channel {
        ChannelType::Smtp {
            host,
            port,
            username,
            password,
            from,
            to,
            ..
        } => Attempt::once(
            send_smtp(
                host,
                *port,
                username,
                password,
                from,
                to,
                event.subject,
                event.body,
            )
            .await,
        ),
        ChannelType::Telegram {
            bot_token, chat_id, ..
        } => Attempt::once(send_telegram(bot_token, chat_id, event.subject, event.body).await),
        ChannelType::Webhook {
            url,
            headers,
            secret,
            ..
        } => send_webhook(url, headers, secret.as_deref(), event).await,
        ChannelType::Ntfy {
            server_url,
            topic,
            token,
            ..
        } => Attempt::once(
            send_ntfy(
                server_url,
                topic,
                token.as_deref(),
                event.subject,
                event.body,
            )
            .await,
        ),
        ChannelType::Signal {
            api_url,
            from_number,
            to_number,
        } => Attempt::once(
            send_signal(api_url, from_number, to_number, event.subject, event.body).await,
        ),
    }
}

/// Generate a short event id (`evt-<uuid7-style>`). Re-used across
/// retry attempts so webhook receivers can dedupe on it.
fn generate_event_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let micros = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros())
        .unwrap_or(0);
    format!("evt-{:016x}", micros)
}

// ── SMTP ───────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn send_smtp(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
    from: &str,
    to: &str,
    subject: &str,
    body: &str,
) -> Result<(), String> {
    use lettre::{
        AsyncTransport,
        message::{Mailbox, header::ContentType},
    };

    let from_mbox: Mailbox = from
        .parse()
        .map_err(|e| format!("invalid from address: {e}"))?;
    let to_mbox: Mailbox = to.parse().map_err(|e| format!("invalid to address: {e}"))?;

    let email = lettre::Message::builder()
        .from(from_mbox)
        .to(to_mbox)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body.to_string())
        .map_err(|e| format!("build email: {e}"))?;

    let transport = build_smtp_transport(host, port, username, password)?;

    transport
        .send(email)
        .await
        .map_err(|e| format!("smtp send: {e}"))?;

    Ok(())
}

/// Build the SMTP transport for the operator's configured relay.
///
/// ATNAS is **not** an MTA: this only ever connects to the single
/// `host:port` the operator points it at — no MX lookup, no direct
/// delivery. Auth and TLS are chosen by what that relay actually needs,
/// which is the fix for #559 (a no-auth port-25 relay was rejected
/// because we always forced both):
///
/// - **port 465** → implicit TLS (SMTPS).
/// - **username set** → STARTTLS *required* + credentials, so the password
///   is never sent in the clear (typical 587 submission).
/// - **username blank** → no auth at all, with *opportunistic* STARTTLS:
///   encrypt when the relay offers it (e.g. a LAN smarthost on port 25
///   that supports STARTTLS), fall back to plaintext only if it doesn't.
///   Nothing secret is sent on this path, so there's nothing to leak.
fn build_smtp_transport(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
) -> Result<lettre::AsyncSmtpTransport<lettre::Tokio1Executor>, String> {
    use lettre::{
        AsyncSmtpTransport, Tokio1Executor,
        transport::smtp::authentication::Credentials,
        transport::smtp::client::{Tls, TlsParameters},
    };

    let mut builder = if port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(host)
            .map_err(|e| format!("smtp transport: {e}"))?
    } else if !username.is_empty() {
        // Authenticated submission: demand STARTTLS so credentials are
        // never exposed.
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)
            .map_err(|e| format!("smtp transport: {e}"))?
    } else {
        // Unauthenticated relay (the #559 case): opportunistic TLS so a
        // STARTTLS-capable relay still encrypts, but a plaintext-only one
        // works instead of erroring.
        let tls =
            TlsParameters::new(host.to_string()).map_err(|e| format!("smtp tls params: {e}"))?;
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host).tls(Tls::Opportunistic(tls))
    }
    .port(port);

    if !username.is_empty() {
        builder = builder.credentials(Credentials::new(username.to_string(), password.to_string()));
    }

    Ok(builder.build())
}

// ── Telegram ───────────────────────────────────────────────────

async fn send_telegram(
    bot_token: &str,
    chat_id: &str,
    subject: &str,
    body: &str,
) -> Result<(), String> {
    let text = format!("*{subject}*\n\n{body}");
    let url = format!("https://api.telegram.org/bot{bot_token}/sendMessage");

    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .json(&serde_json::json!({
            "chat_id": chat_id,
            "text": text,
            "parse_mode": "Markdown",
        }))
        .send()
        .await
        .map_err(|e| format!("telegram request: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp
            .text()
            .await
            .unwrap_or_else(|e| format!("(failed to read body: {e})"));
        return Err(format!("telegram API error {status}: {body}"));
    }

    Ok(())
}

// ── Webhook ────────────────────────────────────────────────────

/// Build the JSON body the webhook POST carries. Backward-compatible
/// with the pre-v0.0.10 shape — the original `subject`, `body`,
/// `source`, `timestamp` fields are still here so existing consumers
/// (Home Assistant automations, simple scripts that match on `subject`)
/// keep working. The new `event_type`, `event_id`, `data`,
/// `nasty_version`, `nasty_hostname` fields (keys kept pre-rebrand: they
/// are part of the webhook payload external receivers filter on) land
/// alongside for
/// consumers that want typed event data instead of regex-matching the
/// human strings.
fn webhook_payload(event: &Event<'_>) -> String {
    let host = std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "nasty".to_string());
    let payload = serde_json::json!({
        "subject": event.subject,
        "body": event.body,
        // Webhook payload contract: receivers match on this value, so it
        // keeps its pre-rebrand spelling.
        "source": "nasty",
        "timestamp": chrono::Utc::now().to_rfc3339(),
        "event_type": event.event_type,
        "event_id": event.event_id,
        "nasty_version": env!("CARGO_PKG_VERSION"),
        "nasty_hostname": host,
        "data": event.data,
    });
    payload.to_string()
}

/// HMAC-SHA256 the body with the secret and return the hex digest.
/// Receivers verify by recomputing and constant-time-comparing the
/// header value's `sha256=…` substring.
fn sign_webhook(secret: &str, body: &[u8]) -> String {
    use hmac::{Hmac, KeyInit, Mac};
    use sha2::Sha256;
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(body);
    let result = mac.finalize().into_bytes();
    let mut hex = String::with_capacity(result.len() * 2);
    for b in result {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

async fn send_webhook(
    url: &str,
    headers: &std::collections::HashMap<String, String>,
    secret: Option<&str>,
    event: &Event<'_>,
) -> Attempt {
    let body = webhook_payload(event);
    let signature = secret.map(|s| sign_webhook(s, body.as_bytes()));

    // Retry transient failures (network errors + 5xx) with a backoff.
    // 4xx responses are NOT retried — they're configuration / endpoint
    // errors that won't fix themselves on resend. Total wall-clock cap: ~35s.
    // The returned `retries` count is what the delivery history shows, so a
    // message that arrived on the second try does not look like a clean send.
    let mut attempt = 0;
    let mut last_err = String::new();
    loop {
        attempt += 1;
        let retries = attempt - 1;
        match send_webhook_once(url, headers, signature.as_deref(), &body).await {
            Ok(()) => {
                return Attempt {
                    result: Ok(()),
                    retries,
                };
            }
            Err(WebhookError::Transient(e)) if attempt < 3 => {
                last_err = e;
                let wait_secs = if attempt == 1 { 5 } else { 30 };
                tokio::time::sleep(std::time::Duration::from_secs(wait_secs)).await;
            }
            Err(WebhookError::Transient(e)) => {
                return Attempt {
                    result: Err(format!("after {attempt} attempts: {e} (last: {last_err})")),
                    retries,
                };
            }
            Err(WebhookError::Permanent(e)) => {
                return Attempt {
                    result: Err(e),
                    retries,
                };
            }
        }
    }
}

enum WebhookError {
    /// 5xx response or network failure — worth retrying.
    Transient(String),
    /// 4xx or other client-fault response — retry won't help.
    Permanent(String),
}

async fn send_webhook_once(
    url: &str,
    headers: &std::collections::HashMap<String, String>,
    signature: Option<&str>,
    body: &str,
) -> Result<(), WebhookError> {
    let client = reqwest::Client::new();
    let mut req = client
        .post(url)
        .header("Content-Type", "application/json")
        .body(body.to_string());
    if let Some(sig) = signature {
        req = req.header("X-ATNAS-Signature", format!("sha256={sig}"));
    }
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| WebhookError::Transient(format!("webhook request: {e}")))?;

    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    let body = resp
        .text()
        .await
        .unwrap_or_else(|e| format!("(failed to read body: {e})"));
    let msg = format!("webhook error {status}: {body}");
    if status.is_server_error() {
        Err(WebhookError::Transient(msg))
    } else {
        Err(WebhookError::Permanent(msg))
    }
}

// ── ntfy ───────────────────────────────────────────────────────

async fn send_ntfy(
    server_url: &str,
    topic: &str,
    token: Option<&str>,
    subject: &str,
    body: &str,
) -> Result<(), String> {
    let url = format!("{}/{}", server_url.trim_end_matches('/'), topic);
    let client = reqwest::Client::new();
    let mut req = client
        .post(&url)
        .header("Title", subject)
        .header("Priority", "high")
        .header("Tags", "warning")
        .body(body.to_string());

    if let Some(t) = token {
        req = req.header("Authorization", format!("Bearer {t}"));
    }

    let resp = req.send().await.map_err(|e| format!("ntfy request: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp
            .text()
            .await
            .unwrap_or_else(|e| format!("(failed to read body: {e})"));
        return Err(format!("ntfy error {status}: {body}"));
    }

    Ok(())
}

// ── Signal ─────────────────────────────────────────────────────

async fn send_signal(
    api_url: &str,
    from_number: &str,
    to_number: &str,
    subject: &str,
    body: &str,
) -> Result<(), String> {
    let message = format!("{subject}\n\n{body}");
    let url = format!("{}/v2/send", api_url.trim_end_matches('/'));

    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .json(&serde_json::json!({
            "message": message,
            "number": from_number,
            "recipients": [to_number],
        }))
        .send()
        .await
        .map_err(|e| format!("signal request: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp
            .text()
            .await
            .unwrap_or_else(|e| format!("(failed to read body: {e})"));
        return Err(format!("signal API error {status}: {body}"));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_blob() -> EncryptedBlob {
        serde_json::from_str("\"c2VhbGVkLWJsb2I=\"").unwrap()
    }

    fn smtp_channel(password: &str, encrypted: bool) -> ChannelConfig {
        ChannelConfig {
            id: "ch1".into(),
            name: "mail".into(),
            enabled: true,
            channel: ChannelType::Smtp {
                host: "smtp.example.com".into(),
                port: 587,
                username: "user".into(),
                password: password.into(),
                password_encrypted: encrypted.then(fake_blob),
                from: "a@example.com".into(),
                to: "b@example.com".into(),
            },
        }
    }

    #[test]
    fn redacted_masks_plaintext_smtp_password() {
        let r = smtp_channel("hunter2", false).redacted();
        match r.channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                assert_eq!(password, REDACTED);
                assert!(password_encrypted.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn redacted_masks_encrypted_only_smtp_password() {
        let r = smtp_channel("", true).redacted();
        match r.channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                assert_eq!(password, REDACTED);
                assert!(password_encrypted.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn merge_carries_forward_redacted_smtp_secret() {
        // UI echoes "***" for an unchanged secret → keep the stored blob.
        let mut incoming = smtp_channel(REDACTED, false);
        let existing = smtp_channel("", true);
        incoming.merge_secrets_from(&existing);
        match incoming.channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                assert!(password.is_empty());
                assert!(
                    password_encrypted.is_some(),
                    "stored blob should carry forward"
                );
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn merge_keeps_freshly_entered_smtp_secret() {
        let mut incoming = smtp_channel("brand-new", false);
        let existing = smtp_channel("", true);
        incoming.merge_secrets_from(&existing);
        match incoming.channel {
            ChannelType::Smtp {
                password,
                password_encrypted,
                ..
            } => {
                assert_eq!(password, "brand-new");
                assert!(
                    password_encrypted.is_none(),
                    "new plaintext must not inherit the old blob"
                );
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn webhook_redacts_and_carries_forward_optional_secret() {
        let set = ChannelConfig {
            id: "w".into(),
            name: "wh".into(),
            enabled: true,
            channel: ChannelType::Webhook {
                url: "https://x".into(),
                headers: Default::default(),
                secret: Some("sig".into()),
                secret_encrypted: None,
            },
        };
        match set.redacted().channel {
            ChannelType::Webhook { secret, .. } => assert_eq!(secret.as_deref(), Some(REDACTED)),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn loads_legacy_channel_without_encrypted_fields() {
        let json = r#"{ "id": "x", "name": "n", "enabled": true,
            "type": "telegram", "bot_token": "legacy", "chat_id": "1" }"#;
        let ch: ChannelConfig = serde_json::from_str(json).unwrap();
        match ch.channel {
            ChannelType::Telegram {
                bot_token,
                bot_token_encrypted,
                ..
            } => {
                assert_eq!(bot_token, "legacy");
                assert!(bot_token_encrypted.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hmac_signature_is_stable_for_same_input() {
        // Receivers verify by recomputing — same key + body must
        // always produce the same digest, byte-for-byte.
        let sig_a = sign_webhook("hunter2", b"{\"event\":\"test\"}");
        let sig_b = sign_webhook("hunter2", b"{\"event\":\"test\"}");
        assert_eq!(sig_a, sig_b);
        // Hex-encoded 32-byte SHA256 digest is 64 chars.
        assert_eq!(sig_a.len(), 64);
        assert!(sig_a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn hmac_signature_changes_with_key() {
        let body = b"{\"event\":\"test\"}";
        let sig_a = sign_webhook("hunter2", body);
        let sig_b = sign_webhook("different-key", body);
        assert_ne!(sig_a, sig_b);
    }

    #[test]
    fn hmac_signature_changes_with_body() {
        // The whole point of signing: tampering with the body
        // invalidates the signature.
        let sig_a = sign_webhook("hunter2", b"{\"event\":\"alert.fired\"}");
        let sig_b = sign_webhook("hunter2", b"{\"event\":\"alert.resolved\"}");
        assert_ne!(sig_a, sig_b);
    }

    #[test]
    fn hmac_matches_python_reference() {
        // Cross-checked against:
        //   import hmac, hashlib
        //   hmac.new(b"secret", b"hello", hashlib.sha256).hexdigest()
        //   -> '88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b'
        // Receivers in Python / Node / Go will use the same standard
        // HMAC-SHA256 so a wire-compat test against a known fixture
        // catches any future crate-bump surprises.
        let sig = sign_webhook("secret", b"hello");
        assert_eq!(
            sig,
            "88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b"
        );
    }

    #[test]
    fn webhook_payload_carries_both_legacy_and_structured_fields() {
        // Backward compat — the pre-v0.0.10 webhook shape had
        // {subject, body, source, timestamp}. Consumers that match
        // on subject regex must keep working. New consumers want
        // event_type / event_id / data for typed dispatch.
        let event = Event {
            event_type: "alert.fired",
            event_id: "evt-deadbeef",
            subject: "[ATNAS CRITICAL] disk failing",
            body: "Disk /dev/sda SMART health check FAILED",
            data: serde_json::json!({
                "rule_id": "smart-health",
                "severity": "critical",
            }),
        };
        let body_str = webhook_payload(&event);
        let parsed: serde_json::Value = serde_json::from_str(&body_str).expect("valid JSON");

        // Legacy keys for existing consumers.
        assert_eq!(parsed["subject"], "[ATNAS CRITICAL] disk failing");
        assert_eq!(parsed["body"], "Disk /dev/sda SMART health check FAILED");
        assert_eq!(parsed["source"], "nasty");
        assert!(parsed["timestamp"].is_string());

        // New structured keys.
        assert_eq!(parsed["event_type"], "alert.fired");
        assert_eq!(parsed["event_id"], "evt-deadbeef");
        assert_eq!(parsed["data"]["rule_id"], "smart-health");
        assert_eq!(parsed["data"]["severity"], "critical");
        assert!(parsed["nasty_version"].is_string());
        assert!(parsed["nasty_hostname"].is_string());
    }

    // `build()` constructs the transport without connecting, so these
    // exercise every auth/TLS branch of build_smtp_transport (#559).
    #[test]
    fn smtp_transport_no_auth_port_25_builds() {
        // The reported case: blank username + port 25. Must construct with
        // no auth forced (was the bug — credentials + STARTTLS always set).
        assert!(build_smtp_transport("relay.lan", 25, "", "").is_ok());
    }

    #[test]
    fn smtp_transport_authenticated_submission_builds() {
        assert!(build_smtp_transport("smtp.example.com", 587, "user", "pass").is_ok());
        assert!(build_smtp_transport("smtp.example.com", 465, "user", "pass").is_ok());
    }

    #[test]
    fn smtp_transport_no_auth_other_ports_build() {
        // Opportunistic-TLS unauthenticated path on the common ports.
        for port in [25, 587, 2525] {
            assert!(
                build_smtp_transport("relay.lan", port, "", "").is_ok(),
                "port {port} no-auth transport should build"
            );
        }
    }

    // ── Delivery history ──────────────────────────────────────
    //
    // The store's properties are tested against a temp path through the same
    // `append_history` / `history_from` functions production uses; `deliver_one`
    // takes the path as an argument for exactly this reason. No test touches
    // `/var/lib/atnas`.

    const HTTP_OK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    fn alert_event<'a>(event_id: &'a str) -> Event<'a> {
        Event {
            event_type: "alert.fired",
            event_id,
            subject: "[ATNAS CRITICAL] Disk failing",
            body: "SMART health check FAILED",
            data: serde_json::json!({
                "rule_id": "smart-health",
                "rule_name": "Disk failing",
            }),
        }
    }

    fn sample_record(ts: u64) -> DeliveryRecord {
        DeliveryRecord {
            ts,
            event_type: "alert.fired".into(),
            event_id: "alert-1".into(),
            alert_rule: Some("Disk failing".into()),
            channel_id: "ch1".into(),
            channel_name: "mail".into(),
            channel_kind: "smtp".into(),
            target: "b***@example.com".into(),
            outcome: DeliveryOutcome::Delivered,
            error: None,
            retries: 0,
        }
    }

    fn webhook_config(id: &str, url: &str) -> ChannelConfig {
        ChannelConfig {
            id: id.into(),
            name: format!("{id} webhook"),
            enabled: true,
            channel: ChannelType::Webhook {
                url: url.into(),
                headers: Default::default(),
                secret: None,
                secret_encrypted: None,
            },
        }
    }

    fn smtp_config(to: &str) -> ChannelConfig {
        ChannelConfig {
            id: "mail".into(),
            name: "Mail".into(),
            enabled: true,
            channel: ChannelType::Smtp {
                host: "smtp.example.com".into(),
                port: 587,
                username: "user".into(),
                password: "hunter2".into(),
                password_encrypted: None,
                from: "atnas@example.com".into(),
                to: to.into(),
            },
        }
    }

    fn telegram_config(chat_id: &str) -> ChannelConfig {
        ChannelConfig {
            id: "tg".into(),
            name: "Telegram".into(),
            enabled: true,
            channel: ChannelType::Telegram {
                bot_token: "123456:AAH-secret-token".into(),
                bot_token_encrypted: None,
                chat_id: chat_id.into(),
            },
        }
    }

    fn signal_config(to_number: &str) -> ChannelConfig {
        ChannelConfig {
            id: "sig".into(),
            name: "Signal".into(),
            enabled: true,
            channel: ChannelType::Signal {
                api_url: "http://127.0.0.1:8080".into(),
                from_number: "+15550000000".into(),
                to_number: to_number.into(),
            },
        }
    }

    fn ntfy_config(topic: &str) -> ChannelConfig {
        ChannelConfig {
            id: "ntfy".into(),
            name: "ntfy".into(),
            enabled: true,
            channel: ChannelType::Ntfy {
                server_url: "https://ntfy.sh".into(),
                topic: topic.into(),
                token: None,
                token_encrypted: None,
            },
        }
    }

    /// Minimal HTTP/1.1 responder: one connection per entry in `responses`,
    /// in order. Enough for reqwest's POST and lets the send path be tested
    /// against a real socket without reaching the network.
    async fn spawn_webhook_server(
        responses: Vec<&'static str>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            for response in responses {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let mut request = Vec::new();
                let mut chunk = [0_u8; 1024];
                let mut header_end = None;
                let mut content_length = 0_usize;
                loop {
                    let read = socket.read(&mut chunk).await.unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..read]);
                    if header_end.is_none()
                        && let Some(position) =
                            request.windows(4).position(|window| window == b"\r\n\r\n")
                    {
                        let headers = String::from_utf8_lossy(&request[..position]).to_lowercase();
                        for line in headers.lines() {
                            if let Some(value) = line.strip_prefix("content-length:") {
                                content_length = value.trim().parse().unwrap_or(0);
                            }
                        }
                        header_end = Some(position + 4);
                    }
                    if let Some(end) = header_end
                        && request.len() >= end + content_length
                    {
                        break;
                    }
                }
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });
        (format!("http://{address}/hook"), handle)
    }

    #[tokio::test]
    async fn history_append_evicts_oldest_rows_at_the_capacity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");

        for timestamp in 0..=HISTORY_CAPACITY as u64 {
            append_history(&path, sample_record(timestamp))
                .await
                .unwrap();
        }

        let stored = read_history(&path).await;
        assert_eq!(stored.records.len(), HISTORY_CAPACITY);
        assert_eq!(stored.records.first().unwrap().ts, 1, "oldest evicted");
        assert_eq!(stored.records.last().unwrap().ts, HISTORY_CAPACITY as u64);
        assert_eq!(stored.version, env!("CARGO_PKG_VERSION"));
    }

    #[tokio::test]
    async fn history_recovers_from_a_corrupt_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        tokio::fs::write(&path, b"{ this is not a history file")
            .await
            .unwrap();

        append_history(&path, sample_record(7)).await.unwrap();

        let stored = read_history(&path).await;
        assert_eq!(stored.records.len(), 1);
        assert_eq!(stored.records[0].ts, 7);

        // The corrupt bytes are side-saved for a human, not silently dropped.
        let mut entries = tokio::fs::read_dir(dir.path()).await.unwrap();
        let mut backup = None;
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("notifications-history.json.corrupt.") {
                backup = Some(entry.path());
            }
        }
        let backup = backup.expect("corrupt store must be side-saved");
        assert_eq!(
            tokio::fs::read_to_string(backup).await.unwrap(),
            "{ this is not a history file"
        );
    }

    #[tokio::test]
    async fn history_write_is_atomic_and_private() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        let tmp = path.with_extension("json.tmp");

        append_history(&path, sample_record(1)).await.unwrap();
        assert!(!tmp.exists(), "a successful write leaves no .tmp behind");

        // The store is always a complete document, never a prefix.
        let raw = tokio::fs::read_to_string(&path).await.unwrap();
        let parsed: HistoryFile = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.records.len(), 1);

        append_history(&path, sample_record(2)).await.unwrap();
        let raw = tokio::fs::read_to_string(&path).await.unwrap();
        let parsed: HistoryFile = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.records.len(), 2);

        let mode = tokio::fs::metadata(&path)
            .await
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "history carries recipient fragments");
    }

    #[tokio::test]
    async fn a_history_write_failure_does_not_fail_the_send() {
        let dir = tempfile::tempdir().unwrap();
        // The store's parent is a regular file, so even root cannot create it.
        let blocker = dir.path().join("state-is-a-file");
        tokio::fs::write(&blocker, b"x").await.unwrap();
        let bad_path = blocker.join("notifications-history.json");

        // "not an address" makes lettre reject the recipient before any socket
        // is opened, so this exercises the record path, not DNS.
        let mut channel = smtp_channel("hunter2", false);
        if let ChannelType::Smtp { to, .. } = &mut channel.channel {
            *to = "not an address".into();
        }

        let report = deliver_one(&channel, &alert_event("alert-1"), &bad_path).await;

        assert_eq!(report.outcome, DeliveryOutcome::Failed);
        assert!(
            report
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("invalid to address"),
            "the send result must survive the history failure: {report:?}"
        );
        assert!(
            append_history(&bad_path, sample_record(1)).await.is_err(),
            "the failing store must report an error to its caller"
        );
    }

    #[tokio::test]
    async fn a_delivered_send_is_recorded() {
        let (url, server) = spawn_webhook_server(vec![HTTP_OK]).await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        let channel = webhook_config("hook", &url);

        let report = deliver_one(&channel, &alert_event("alert-42"), &path).await;

        assert_eq!(report.outcome, DeliveryOutcome::Delivered);
        let stored = read_history(&path).await;
        assert_eq!(stored.records.len(), 1);
        let record = &stored.records[0];
        assert_eq!(record.outcome, DeliveryOutcome::Delivered);
        assert_eq!(record.event_type, "alert.fired");
        assert_eq!(record.event_id, "alert-42");
        assert_eq!(record.alert_rule.as_deref(), Some("Disk failing"));
        assert_eq!(record.channel_id, "hook");
        assert_eq!(record.channel_kind, "webhook");
        assert!(record.target.ends_with("/***"), "{}", record.target);
        assert!(!record.target.contains("/hook"), "{}", record.target);
        assert!(record.error.is_none());
        assert_eq!(record.retries, 0);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_failed_send_records_the_channel_error() {
        let (url, server) = spawn_webhook_server(vec![
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ])
        .await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        let channel = webhook_config("hook", &url);

        let report = deliver_one(&channel, &alert_event("alert-43"), &path).await;

        assert_eq!(report.outcome, DeliveryOutcome::Failed);
        let record = &read_history(&path).await.records[0];
        assert_eq!(record.outcome, DeliveryOutcome::Failed);
        let error = record.error.as_deref().expect("a failure keeps its text");
        assert!(error.contains("webhook error 404"), "{error}");
        assert!(
            !error.contains(&url),
            "channel URL must be scrubbed: {error}"
        );
        assert_eq!(record.retries, 0, "a 4xx is permanent: no retry");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_rate_limited_send_gets_its_own_outcome() {
        let (url, server) = spawn_webhook_server(vec![
            "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ])
        .await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");

        let report = deliver_one(
            &webhook_config("hook", &url),
            &alert_event("alert-44"),
            &path,
        )
        .await;

        assert_eq!(report.outcome, DeliveryOutcome::RateLimited);
        assert_eq!(
            read_history(&path).await.records[0].outcome,
            DeliveryOutcome::RateLimited
        );
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_disabled_channel_is_recorded_as_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        let mut channel = telegram_config("-1001234567890");
        channel.enabled = false;

        let report = deliver_one(&channel, &alert_event("alert-45"), &path).await;

        assert_eq!(report.outcome, DeliveryOutcome::Skipped);
        let record = &read_history(&path).await.records[0];
        assert_eq!(record.outcome, DeliveryOutcome::Skipped);
        assert_eq!(record.channel_kind, "telegram");
        assert_eq!(record.error.as_deref(), Some("channel disabled"));
        assert_eq!(record.retries, 0);
    }

    #[test]
    fn recipient_masking_never_shows_the_raw_value() {
        assert_eq!(
            mask_target(&smtp_config("joseph.operator@example.com").channel),
            "j***@example.com"
        );
        assert_eq!(
            mask_target(&telegram_config("-1001234567890").channel),
            "***7890"
        );
        assert_eq!(
            mask_target(&signal_config("+15551234567").channel),
            "***4567"
        );
        assert_eq!(
            mask_target(
                &webhook_config("hook", "https://hooks.slack.com/services/T0/B0/secret").channel
            ),
            "https://hooks.slack.com/***"
        );
        assert_eq!(
            mask_target(&ntfy_config("private-topic").channel),
            "https://ntfy.sh/***"
        );
        assert_eq!(mask_target(&smtp_config("not-an-address").channel), "***");
    }

    #[tokio::test]
    async fn the_listing_json_never_contains_a_raw_recipient() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");
        let email = "joseph.operator@example.com";
        let chat = "-1001234567890";
        let skipped = DeliveryReport::skipped();

        let mail = smtp_config(email);
        append_history(
            &path,
            record_for(&mail, &mail.channel, &alert_event("alert-1"), &skipped),
        )
        .await
        .unwrap();
        let telegram = telegram_config(chat);
        append_history(
            &path,
            record_for(
                &telegram,
                &telegram.channel,
                &alert_event("alert-1"),
                &skipped,
            ),
        )
        .await
        .unwrap();

        let listing = history_from(&path, &NotificationHistoryParams::default()).await;
        let json = serde_json::to_string(&listing).unwrap();
        assert!(!json.contains(email), "raw email leaked: {json}");
        assert!(!json.contains(chat), "raw chat id leaked: {json}");
        assert!(json.contains("j***@example.com"), "{json}");
        assert!(json.contains("***7890"), "{json}");
        assert_eq!(listing.records[0].channel_kind, "telegram", "newest first");
        assert_eq!(listing.records[1].channel_kind, "smtp");
    }

    #[test]
    fn channel_secrets_are_scrubbed_from_error_text() {
        // reqwest errors embed the URL, and the Telegram URL contains the bot
        // token — the exact path by which a token would otherwise be written
        // to disk and rendered in the WebUI.
        let channel = ChannelType::Telegram {
            bot_token: "123456:AAH-secret-token".into(),
            bot_token_encrypted: None,
            chat_id: "-1001234567890".into(),
        };
        let config = ChannelConfig {
            id: "tg".into(),
            name: "Telegram".into(),
            enabled: true,
            channel: channel.clone(),
        };
        let report = DeliveryReport {
            outcome: DeliveryOutcome::Failed,
            error: Some(
                "telegram request: error sending request for url \
                 (https://api.telegram.org/bot123456:AAH-secret-token/sendMessage)"
                    .to_string(),
            ),
            retries: 1,
        };

        let record = record_for(&config, &channel, &alert_event("alert-1"), &report);

        let json = serde_json::to_string(&record).unwrap();
        assert!(!json.contains("AAH-secret-token"), "{json}");
        assert!(json.contains("bot***/sendMessage"), "{json}");
        assert_eq!(record.retries, 1);
    }

    #[test]
    fn error_text_is_bounded() {
        let channel = telegram_config("1").channel;
        let config = ChannelConfig {
            id: "tg".into(),
            name: "Telegram".into(),
            enabled: true,
            channel: channel.clone(),
        };
        let report = DeliveryReport {
            outcome: DeliveryOutcome::Failed,
            error: Some("x".repeat(HISTORY_ERROR_MAX_CHARS * 4)),
            retries: 0,
        };

        let record = record_for(&config, &channel, &alert_event("alert-1"), &report);

        let error = record.error.as_deref().unwrap();
        assert_eq!(error.chars().count(), HISTORY_ERROR_MAX_CHARS);
        assert!(error.ends_with('…'), "{error}");
    }

    #[test]
    fn a_test_send_is_recorded_without_an_alert_rule() {
        let channel = webhook_config("hook", "http://127.0.0.1:9/hook");
        let report = DeliveryReport {
            outcome: DeliveryOutcome::Delivered,
            error: None,
            retries: 0,
        };

        let record = record_for(&channel, &channel.channel, &test_event("evt-1"), &report);

        assert_eq!(record.event_type, "test");
        assert_eq!(record.event_id, "evt-1");
        assert!(record.alert_rule.is_none());
        assert_eq!(record.outcome, DeliveryOutcome::Delivered);
    }

    #[tokio::test]
    async fn history_filters_by_channel_kind_since_and_outcome() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications-history.json");

        let mut mail = sample_record(100);
        mail.channel_id = "mail".into();
        mail.channel_kind = "smtp".into();
        let mut hook = sample_record(200);
        hook.channel_id = "hook".into();
        hook.channel_kind = "webhook".into();
        hook.outcome = DeliveryOutcome::Failed;
        hook.error = Some("webhook error 500: boom".into());
        append_history(&path, mail).await.unwrap();
        append_history(&path, hook).await.unwrap();

        let all = history_from(&path, &NotificationHistoryParams::default()).await;
        assert_eq!(all.records.len(), 2);

        let by_id = history_from(
            &path,
            &NotificationHistoryParams {
                channel: Some("hook".into()),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(by_id.records.len(), 1);
        assert_eq!(by_id.records[0].channel_kind, "webhook");

        let by_kind = history_from(
            &path,
            &NotificationHistoryParams {
                channel: Some("smtp".into()),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(by_kind.records.len(), 1);
        assert_eq!(by_kind.records[0].channel_id, "mail");

        let since = history_from(
            &path,
            &NotificationHistoryParams {
                since: Some(150),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(since.records.len(), 1);
        assert_eq!(since.records[0].ts, 200);

        let failed = history_from(
            &path,
            &NotificationHistoryParams {
                outcome: Some(DeliveryOutcome::Failed),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(failed.records.len(), 1);
        assert_eq!(failed.records[0].outcome, DeliveryOutcome::Failed);

        let limited = history_from(
            &path,
            &NotificationHistoryParams {
                limit: Some(1),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(limited.records.len(), 1);
        assert_eq!(limited.records[0].ts, 200, "newest first");
        assert_eq!(limited.capacity, HISTORY_CAPACITY);
        assert_eq!(limited.since_version, env!("CARGO_PKG_VERSION"));
    }
}
