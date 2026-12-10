//! Hardware-sensor inventory from the kernel's own hwmon interface.
//!
//! Serves `system.sensors`. Reads `/sys/class/hwmon` directly instead of
//! parsing `sensors(1)` output:
//!
//!   - no package to install and no subprocess to spawn per poll;
//!   - no locale- or version-dependent text to parse (`lm_sensors` prints
//!     localised labels and its column layout changes between releases);
//!   - millidegrees, millivolts and RPM come out of the kernel ABI as integers,
//!     so the only conversion is a division.
//!
//! `/sys/class/hwmon` is the class directory `lm_sensors` itself reads, so the
//! values match `sensors` line for line. What is NOT here is `sensors-detect`
//! onboarding: on a box whose chip needs a module loaded before the kernel
//! exposes it (`it87`, some `nct6775` variants), the class directory stays empty
//! until the operator runs `sensors-detect` once and loads the module. The
//! package therefore stays in the appliance's system profile, but the engine
//! never shells out to it.
//!
//! A machine with no chips at all — every VM, and any kernel built without
//! `CONFIG_HWMON` — yields empty arrays rather than an error: "this appliance
//! has no sensors" is a fact to display, not a failure.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::Serialize;

/// Where the kernel exposes one directory per registered hwmon chip.
pub(crate) const HWMON_ROOT: &str = "/sys/class/hwmon";

/// How long one scan of the hwmon tree is reused.
///
/// A dashboard poll every 15 s with one browser tab open re-reads anyway, so the
/// TTL is not there to serve that poll: it collapses the bursts that hurt —
/// several tabs, the dashboard and the Hardware page loading together, and a
/// `system.sensors` retry — into a single walk of a tree that can hold dozens of
/// chips × a dozen attributes each. Shorter than `hardware.summary`'s 60 s and
/// than `system.status`'s 10 s because a temperature reading is the most
/// time-sensitive value on the dashboard, and a stale one would be worse than
/// the sysfs reads it saves.
pub(crate) const CACHE_TTL: Duration = Duration::from_secs(5);

/// One `system.sensors` answer: everything the kernel's hwmon class publishes
/// that is a readable measurement.
#[derive(Debug, Clone, Default, PartialEq, Serialize, JsonSchema)]
pub struct SensorsReport {
    /// Temperature sensors, one per `tempN_input` attribute that parsed.
    /// Empty on machines whose kernel exposes no temperature source.
    pub temperatures: Vec<TemperatureSensor>,
    /// Fan tachometers, one per `fanN_input` attribute that parsed.
    pub fans: Vec<FanSensor>,
    /// Voltage rails, one per `inN_input` attribute that parsed.
    pub voltages: Vec<VoltageSensor>,
}

/// One temperature reading and the limits the chip itself publishes for it.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub struct TemperatureSensor {
    /// Chip name from the hwmon `name` attribute (`coretemp`, `k10temp`,
    /// `nct6775`, `nvme`, `amdgpu`, …).
    pub chip: String,
    /// Human label from `tempN_label`, or the chip name when the driver does not
    /// publish one (many NVMe and SoC sensors have no label).
    pub label: String,
    /// Attribute base this reading came from, e.g. `temp1` — stable row key, and
    /// the same name `sensors(1)` prints.
    pub attribute: String,
    /// Current reading in degrees Celsius, one decimal. hwmon reports
    /// millidegrees; this is that value divided by 1000 and rounded once.
    pub celsius: f64,
    /// `tempN_max` in degrees Celsius when the driver publishes it — the
    /// chip's throttling/spike ceiling rather than a hard trip point.
    pub max_celsius: Option<f64>,
    /// `tempN_crit` in degrees Celsius when the driver publishes it — the hard
    /// critical trip point, the value the WebUI colours red.
    pub critical_celsius: Option<f64>,
}

/// One fan tachometer reading.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub struct FanSensor {
    /// Chip name from the hwmon `name` attribute.
    pub chip: String,
    /// Human label from `fanN_label`, or the chip name when there is none.
    pub label: String,
    /// Attribute base, e.g. `fan1`.
    pub attribute: String,
    /// Current speed in revolutions per minute. `0` is a real reading (a fan
    /// that has stopped or is below the tach's floor), not a missing one — only
    /// an unreadable or unparsable `fanN_input` drops the row.
    pub rpm: u32,
}

/// One voltage rail reading.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
pub struct VoltageSensor {
    /// Chip name from the hwmon `name` attribute.
    pub chip: String,
    /// Human label from `inN_label`, or the chip name when there is none.
    pub label: String,
    /// Attribute base, e.g. `in0`.
    pub attribute: String,
    /// Current voltage in volts, three decimals. hwmon reports millivolts.
    pub volts: f64,
}

/// Which family an hwmon `_input` attribute belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Temperature,
    Fan,
    Voltage,
}

/// Read the whole hwmon tree under `root`. Never fails: an absent, empty or
/// unreadable class directory is simply a machine with no sensors.
pub(crate) fn read_sensors(root: &Path) -> SensorsReport {
    let mut report = SensorsReport::default();
    let Ok(entries) = std::fs::read_dir(root) else {
        return report;
    };

    // Sort the chip directories so two calls on the same tree return the same
    // order (`hwmon0`, `hwmon1`, … instead of readdir order).
    let mut chips: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    chips.sort();

    for chip_dir in chips {
        let chip = read_text(&chip_dir.join("name")).unwrap_or_else(|| {
            // A chip directory without `name` is unusual (the kernel always
            // publishes it), but naming the directory beats an empty column.
            chip_dir
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default()
        });
        for (kind, _, attribute) in attributes(&chip_dir) {
            let input = chip_dir.join(format!("{attribute}_input"));
            match kind {
                Kind::Temperature => {
                    let Some(millidegrees) = read_i64(&input) else {
                        continue;
                    };
                    report.temperatures.push(TemperatureSensor {
                        chip: chip.clone(),
                        label: label(&chip_dir, &attribute, &chip),
                        celsius: millidegrees_to_celsius(millidegrees),
                        max_celsius: read_celsius(&chip_dir, &attribute, "max"),
                        critical_celsius: read_celsius(&chip_dir, &attribute, "crit"),
                        attribute,
                    });
                }
                Kind::Fan => {
                    // A negative tach value is not a speed; treat it as
                    // unreadable. Zero stays, because a stopped fan is exactly
                    // what an operator needs to see.
                    let Some(rpm) = read_i64(&input).and_then(|rpm| u32::try_from(rpm).ok()) else {
                        continue;
                    };
                    report.fans.push(FanSensor {
                        chip: chip.clone(),
                        label: label(&chip_dir, &attribute, &chip),
                        rpm,
                        attribute,
                    });
                }
                Kind::Voltage => {
                    let Some(millivolts) = read_i64(&input) else {
                        continue;
                    };
                    report.voltages.push(VoltageSensor {
                        chip: chip.clone(),
                        label: label(&chip_dir, &attribute, &chip),
                        volts: millivolts_to_volts(millivolts),
                        attribute,
                    });
                }
            }
        }
    }
    report
}

/// hwmon attributes a chip publishes, as `(kind, index, base)` in display order.
///
/// Only `<stem>_input` files name a measurement; the neighbouring `_label`,
/// `_max`, `_crit` and `_alarm` files belong to the `_input` they qualify, so
/// walking `_input` is enough to enumerate every sensor exactly once.
fn attributes(chip_dir: &Path) -> Vec<(Kind, u32, String)> {
    let Ok(entries) = std::fs::read_dir(chip_dir) else {
        return Vec::new();
    };
    let mut found: Vec<(Kind, u32, String)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            classify(&name)
        })
        .collect();
    found.sort();
    found
}

/// `temp1_input` → `(Temperature, 1, "temp1")`. Anything else (alarms, labels,
/// the chip-level attributes, current/power/humidity sensors we do not model
/// yet) is not a temperature, fan or voltage reading.
fn classify(file_name: &str) -> Option<(Kind, u32, String)> {
    let stem = file_name.strip_suffix("_input")?;
    let digits_at = stem.find(|c: char| c.is_ascii_digit())?;
    let (prefix, digits) = stem.split_at(digits_at);
    if !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let kind = match prefix {
        "temp" => Kind::Temperature,
        "fan" => Kind::Fan,
        // `in` is a voltage rail in the hwmon ABI (`curr` is current, and
        // `in` is never a current reading).
        "in" => Kind::Voltage,
        _ => return None,
    };
    Some((kind, digits.parse().ok()?, stem.to_string()))
}

fn label(chip_dir: &Path, attribute: &str, chip: &str) -> String {
    read_text(&chip_dir.join(format!("{attribute}_label"))).unwrap_or_else(|| chip.to_string())
}

fn read_celsius(chip_dir: &Path, attribute: &str, limit: &str) -> Option<f64> {
    read_i64(&chip_dir.join(format!("{attribute}_{limit}"))).map(millidegrees_to_celsius)
}

/// Contents of a sysfs attribute, trimmed, or `None` when missing or empty.
fn read_text(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// A sysfs integer, or `None` when the file is missing or is not a number.
///
/// Drivers do publish garbage on some buses (`ERR`, `Unknown`, an empty file
/// while a chip is being probed); one unreadable attribute must not cost the
/// other sensors of the same chip.
fn read_i64(path: &Path) -> Option<i64> {
    read_text(path)?.parse::<i64>().ok()
}

/// Millidegrees Celsius → degrees with one decimal, and never `-0.0`.
///
/// Rounds through hundredths of a degree, where an `i64` divides exactly into
/// an `f64` up to 2^53, instead of scaling the final value: `42550` must read
/// `42.6`, and `42550 / 1000.0 * 10.0` is a hair under `425.5` in binary
/// floating point, which would round to `42.5`. The `-0.0` normalisation keeps
/// the JSON at `0.0` (the WebUI would render `-0.0 °C` for a sensor sitting at
/// zero from below).
fn millidegrees_to_celsius(millidegrees: i64) -> f64 {
    let celsius = (millidegrees as f64 / 100.0).round() / 10.0;
    if celsius == 0.0 { 0.0 } else { celsius }
}

/// Millivolts → volts with three decimals. `1/1000` is a power of ten, so the
/// division is exact for any real rail (`1224` → `1.224`) and needs no rounding.
fn millivolts_to_volts(millivolts: i64) -> f64 {
    let volts = millivolts as f64 / 1000.0;
    if volts == 0.0 { 0.0 } else { volts }
}

/// A cached view of one hwmon tree.
///
/// Mirrors the cache shape `nasty_system::hardware::system_summary` uses (a
/// timestamped slot), and the reasoning behind `router::system`'s 10-second
/// `status_cache`: the same expensive-per-poll read is shared between callers
/// instead of recomputed for each.
pub(crate) struct SensorsCache {
    root: PathBuf,
    ttl: Duration,
    slot: Mutex<Option<(Instant, SensorsReport)>>,
}

impl SensorsCache {
    pub(crate) fn new(root: impl Into<PathBuf>, ttl: Duration) -> Self {
        Self {
            root: root.into(),
            ttl,
            slot: Mutex::new(None),
        }
    }

    /// The cached report when it is younger than the TTL, otherwise a fresh scan.
    ///
    /// A `std::sync::Mutex` on purpose: no `await` happens while it is held, and
    /// the scan itself is a handful of sysfs reads (microseconds each), so a
    /// `tokio::sync::Mutex` would add an allocation and buy nothing.
    pub(crate) fn report(&self) -> SensorsReport {
        self.report_at(Instant::now())
    }

    fn report_at(&self, now: Instant) -> SensorsReport {
        let mut slot = self
            .slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((at, cached)) = slot.as_ref()
            && now.saturating_duration_since(*at) < self.ttl
        {
            return cached.clone();
        }
        let fresh = read_sensors(&self.root);
        *slot = Some((now, fresh.clone()));
        fresh
    }
}

static CACHE: OnceLock<SensorsCache> = OnceLock::new();

/// The machine's sensor inventory, cached for [`CACHE_TTL`].
pub(crate) fn report() -> SensorsReport {
    CACHE
        .get_or_init(|| SensorsCache::new(HWMON_ROOT, CACHE_TTL))
        .report()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    /// Write `attributes` under one chip directory named `dir`.
    fn chip(root: &Path, dir: &str, attributes: &[(&str, &str)]) {
        let path = root.join(dir);
        fs::create_dir_all(&path).expect("create chip dir");
        for (name, contents) in attributes {
            fs::write(path.join(name), contents).expect("write attribute");
        }
    }

    /// A tree shaped like a real desktop: an Intel package sensor with limits
    /// and a second core sensor with no label, plus an NCT6775 style chip with
    /// fans and voltage rails.
    fn realistic_tree() -> TempDir {
        let root = TempDir::new().expect("tempdir");
        chip(
            root.path(),
            "hwmon0",
            &[
                ("name", "coretemp\n"),
                ("temp1_label", "Package id 0\n"),
                ("temp1_input", "45000\n"),
                ("temp1_max", "80000\n"),
                ("temp1_crit", "100000\n"),
                ("temp1_crit_alarm", "0\n"),
                // Second sensor: no label (falls back to the chip name) and no
                // critical limit (a driver that only publishes `max`).
                ("temp2_input", "39000\n"),
                ("temp2_max", "70000\n"),
            ],
        );
        chip(
            root.path(),
            "hwmon1",
            &[
                ("name", "nct6775\n"),
                ("fan1_label", "CPU Fan\n"),
                ("fan1_input", "1200\n"),
                ("fan2_input", "0\n"),
                ("in0_label", "Vcore\n"),
                ("in0_input", "1224\n"),
                ("in1_input", "3300\n"),
            ],
        );
        root
    }

    #[test]
    fn parses_temperatures_fans_and_voltages_from_a_realistic_tree() {
        let root = realistic_tree();
        let report = read_sensors(root.path());

        assert_eq!(
            report.temperatures,
            vec![
                TemperatureSensor {
                    chip: "coretemp".to_string(),
                    label: "Package id 0".to_string(),
                    attribute: "temp1".to_string(),
                    celsius: 45.0,
                    max_celsius: Some(80.0),
                    critical_celsius: Some(100.0),
                },
                // No `temp2_label` → the chip name. No `temp2_crit` → `None`,
                // while `temp2_max` is still reported.
                TemperatureSensor {
                    chip: "coretemp".to_string(),
                    label: "coretemp".to_string(),
                    attribute: "temp2".to_string(),
                    celsius: 39.0,
                    max_celsius: Some(70.0),
                    critical_celsius: None,
                },
            ]
        );

        assert_eq!(
            report.fans,
            vec![
                FanSensor {
                    chip: "nct6775".to_string(),
                    label: "CPU Fan".to_string(),
                    attribute: "fan1".to_string(),
                    rpm: 1200,
                },
                // 0 RPM is a stopped fan, not an absent one.
                FanSensor {
                    chip: "nct6775".to_string(),
                    label: "nct6775".to_string(),
                    attribute: "fan2".to_string(),
                    rpm: 0,
                },
            ]
        );

        assert_eq!(
            report.voltages,
            vec![
                VoltageSensor {
                    chip: "nct6775".to_string(),
                    label: "Vcore".to_string(),
                    attribute: "in0".to_string(),
                    volts: 1.224,
                },
                VoltageSensor {
                    chip: "nct6775".to_string(),
                    label: "nct6775".to_string(),
                    attribute: "in1".to_string(),
                    volts: 3.3,
                },
            ]
        );
    }

    #[test]
    fn millidegrees_become_one_decimal_celsius() {
        let root = TempDir::new().expect("tempdir");
        chip(
            root.path(),
            "hwmon0",
            &[
                ("name", "k10temp"),
                ("temp1_input", "42550\n"),
                ("temp1_crit", "95000\n"),
            ],
        );
        let report = read_sensors(root.path());
        assert_eq!(report.temperatures[0].celsius, 42.6);
        assert_eq!(report.temperatures[0].critical_celsius, Some(95.0));
    }

    #[test]
    fn a_sensor_value_that_is_not_a_number_drops_only_that_row() {
        let root = TempDir::new().expect("tempdir");
        chip(
            root.path(),
            "hwmon0",
            &[
                ("name", "nct6775\n"),
                ("temp1_label", "SYSTIN\n"),
                ("temp1_input", "ERR\n"),
                ("temp2_label", "CPUTIN\n"),
                ("temp2_input", "41250\n"),
                ("fan1_input", "\n"),
                ("fan2_input", "not a number\n"),
                ("in0_input", "1224\n"),
            ],
        );
        let report = read_sensors(root.path());

        // The unparsable temperature is gone; its neighbour survives.
        assert_eq!(report.temperatures.len(), 1);
        assert_eq!(report.temperatures[0].label, "CPUTIN");
        assert_eq!(report.temperatures[0].celsius, 41.3);
        // Both fan readings were garbage → no fan rows, but the voltage rail
        // on the same chip is unaffected.
        assert!(report.fans.is_empty());
        assert_eq!(report.voltages.len(), 1);
    }

    #[test]
    fn a_machine_with_no_sensors_returns_empty_arrays() {
        // A VM: the class directory exists but holds no chips.
        let root = TempDir::new().expect("tempdir");
        let report = read_sensors(root.path());
        assert!(report.temperatures.is_empty());
        assert!(report.fans.is_empty());
        assert!(report.voltages.is_empty());

        // And a kernel without CONFIG_HWMON: the directory does not exist at all.
        let report = read_sensors(Path::new("/nonexistent/hwmon-for-atnas-tests"));
        assert_eq!(report, SensorsReport::default());
    }

    #[test]
    fn a_chip_without_a_name_attribute_uses_its_directory_name() {
        let root = TempDir::new().expect("tempdir");
        chip(root.path(), "hwmon7", &[("temp1_input", "30000\n")]);
        let report = read_sensors(root.path());
        assert_eq!(report.temperatures[0].chip, "hwmon7");
        assert_eq!(report.temperatures[0].label, "hwmon7");
    }

    #[test]
    fn non_measurement_attributes_are_not_sensors() {
        let root = TempDir::new().expect("tempdir");
        chip(
            root.path(),
            "hwmon0",
            &[
                ("name", "amdgpu\n"),
                ("temp1_input", "50000\n"),
                // Current, power and humidity are real hwmon readings the model
                // does not claim to expose yet; they must not leak in as
                // voltages just because they share the `_input` suffix.
                ("curr1_input", "9000\n"),
                ("power1_input", "45000000\n"),
                ("humidity1_input", "41000\n"),
                ("temp1_crit_alarm", "0\n"),
            ],
        );
        let report = read_sensors(root.path());
        assert_eq!(report.temperatures.len(), 1);
        assert!(report.fans.is_empty());
        assert!(report.voltages.is_empty());
    }

    #[test]
    fn two_calls_within_the_ttl_read_the_tree_once() {
        let root = realistic_tree();
        let cache = SensorsCache::new(root.path(), Duration::from_secs(5));
        let start = Instant::now();

        let first = cache.report_at(start);
        assert_eq!(first.temperatures[0].celsius, 45.0);

        // Delete the tree entirely. A second call inside the TTL that still
        // answers with the first reading can only have come from the cache.
        fs::remove_dir_all(root.path()).expect("remove tree");
        let cached = cache.report_at(start + Duration::from_secs(4));
        assert_eq!(cached, first);

        // Past the TTL the cache is dropped and the (now empty) tree is read.
        let refreshed = cache.report_at(start + Duration::from_secs(6));
        assert_eq!(refreshed, SensorsReport::default());
    }

    #[test]
    fn a_mutated_tree_is_invisible_until_the_ttl_expires() {
        let root = realistic_tree();
        let cache = SensorsCache::new(root.path(), Duration::from_secs(5));
        let start = Instant::now();

        assert_eq!(cache.report_at(start).temperatures[0].celsius, 45.0);
        fs::write(root.path().join("hwmon0/temp1_input"), "99000\n").expect("mutate");

        assert_eq!(
            cache.report_at(start + Duration::from_secs(1)).temperatures[0].celsius,
            45.0,
            "inside the TTL the cached reading is served"
        );
        assert_eq!(
            cache.report_at(start + Duration::from_secs(5)).temperatures[0].celsius,
            99.0,
            "at the TTL boundary the tree is re-read"
        );
    }

    /// Authorization contract for the arm, checked next to the code that needs
    /// it: a pure read, on the same scope terms as `system.hardware.summary`
    /// (host hardware inventory, visible to a filesystem-scoped session), and
    /// reachable by ReadOnly — otherwise the dashboard card would be blank for
    /// the role most likely to be watching it.
    #[test]
    fn the_rpc_is_a_scoped_visible_management_read() {
        assert_eq!(
            crate::registry::endpoint_access_for("system.sensors"),
            "role_based"
        );
        assert!(!crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&"system.sensors"));
        assert!(
            super::super::is_read_only("system.sensors"),
            "ReadOnly must reach system.sensors, or the dashboard card is dead for that role"
        );
    }
}
