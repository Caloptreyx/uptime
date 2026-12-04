use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use reqwest::{Client, Response};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Writes an export readable only by the current user: it can contain credential headers.
fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        opts.mode(0o600);
        let mut file = opts.open(path)?;
        // `mode` only applies to new files; tighten an existing one too.
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(contents)
    }
    #[cfg(not(unix))]
    {
        opts.open(path)?.write_all(contents)
    }
}

/// Uptime CLI: declarative GitOps/Terraform-style monitor config sync and import tool.
#[derive(Parser, Debug)]
#[command(name = "uptime", version, about)]
struct Cli {
    /// Uptime server base URL (e.g. https://status.example.com)
    #[arg(long, env = "UPTIME_URL")]
    url: Option<String>,

    /// Organization API token (`pgk_...`) generated in Security settings
    #[arg(long, env = "UPTIME_TOKEN")]
    token: Option<String>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Export the active organization's monitors as a declarative JSON config file
    Export {
        /// Optional output file path (prints to stdout if omitted)
        #[arg(short, long)]
        out: Option<PathBuf>,
    },
    /// Preview changes between a declarative config file and the live Uptime server
    Diff {
        /// Path to Uptime declarative JSON config file
        #[arg(short, long)]
        file: PathBuf,
        /// Also preview deletion of monitors not listed in the file
        #[arg(long)]
        prune: bool,
    },
    /// Reconcile a declarative JSON config file against the live Uptime server
    Apply {
        /// Path to Uptime declarative JSON config file
        #[arg(short, long)]
        file: PathBuf,
        /// Show planned changes without mutating server state
        #[arg(long)]
        dry_run: bool,
        /// Delete monitors on the server that are not listed in the config file
        #[arg(long)]
        prune: bool,
    },
    /// Import monitors from Uptime Kuma, UptimeKit, or Uptime JSON backup files
    Import {
        /// Path to backup JSON file
        #[arg(short, long)]
        file: PathBuf,
        /// Source format: auto | uptime_kuma | uptimekit | uptime
        #[arg(long, default_value = "auto")]
        format: String,
        /// Preview parsed monitors without importing them
        #[arg(long)]
        dry_run: bool,
    },
}

fn read_json_file(path: &PathBuf) -> Result<Value> {
    let raw =
        fs::read_to_string(path).with_context(|| format!("failed to read {}", path.display()))?;
    serde_json::from_str(&raw).with_context(|| format!("invalid JSON in {}", path.display()))
}

/// Extracts the monitor list from an exported config (`{"monitors": [...]}`) or a bare array,
/// so a Kuma/UptimeKit backup passed to diff/apply fails with a hint instead of a server 422.
fn config_monitors(doc: Value, path: &PathBuf) -> Result<Value> {
    let monitors = match doc {
        Value::Object(mut obj) => obj.remove("monitors").unwrap_or(Value::Null),
        other => other,
    };
    if !monitors.is_array()
        || monitors.as_array().is_some_and(|list| {
            list.iter()
                .any(|m| m.get("config").and_then(|c| c.get("type")).is_none())
        })
    {
        bail!(
            "{} is not an Uptime config file (expected a \"monitors\" list like `uptime export` writes). \
             To bring in an Uptime Kuma or UptimeKit backup, run `uptime import --file {}`.",
            path.display(),
            path.display()
        );
    }
    Ok(monitors)
}

/// Returns the response when it succeeded, otherwise an error carrying the server's message.
async fn ensure_success(resp: Response, action: &str) -> Result<Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    let message = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
        .unwrap_or(body);
    bail!("{action} failed ({status}): {message}");
}

fn print_apply_report(report: &Value) {
    let dry = report
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let header = if dry { "Plan (dry-run)" } else { "Applied" };
    println!("{header}:");
    for (key, sym) in [
        ("created", "+"),
        ("updated", "~"),
        ("deleted", "-"),
        ("unchanged", "="),
    ] {
        let items = report
            .get(key)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        println!("  {key}: {}", items.len());
        if key != "unchanged" {
            for item in items {
                if let Some(name) = item.as_str() {
                    println!("    {sym} {name}");
                }
            }
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let env_opt = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty());
    let raw_url = cli
        .url
        .or_else(|| env_opt("PULSEGRID_URL"))
        .unwrap_or_else(|| "http://127.0.0.1:4100".into());
    let raw_token = cli
        .token
        .or_else(|| env_opt("PULSEGRID_TOKEN"))
        .ok_or_else(|| {
            anyhow::anyhow!("API token is required (--token, UPTIME_TOKEN, or PULSEGRID_TOKEN)")
        })?;
    let base = raw_url.trim_end_matches('/');
    let client = Client::new();
    let auth_header = format!("Bearer {}", raw_token.trim());

    match cli.command {
        Commands::Export { out } => {
            let resp = client
                .get(format!("{base}/api/v1/config/export"))
                .header("Authorization", &auth_header)
                .send()
                .await?;
            let doc: Value = ensure_success(resp, "export").await?.json().await?;
            let formatted = serde_json::to_string_pretty(&doc)?;
            if let Some(path) = out {
                write_private(&path, format!("{formatted}\n").as_bytes())
                    .with_context(|| format!("writing {}", path.display()))?;
                eprintln!("Exported configuration to {}", path.display());
            } else {
                println!("{formatted}");
            }
        }
        Commands::Diff { file, prune } => {
            let monitors = config_monitors(read_json_file(&file)?, &file)?;
            let resp = client
                .post(format!("{base}/api/v1/config/apply"))
                .header("Authorization", &auth_header)
                .json(&serde_json::json!({
                    "monitors": monitors,
                    "dry_run": true,
                    "prune": prune,
                }))
                .send()
                .await?;
            let report: Value = ensure_success(resp, "diff").await?.json().await?;
            print_apply_report(&report);
        }
        Commands::Apply {
            file,
            dry_run,
            prune,
        } => {
            let monitors = config_monitors(read_json_file(&file)?, &file)?;
            let resp = client
                .post(format!("{base}/api/v1/config/apply"))
                .header("Authorization", &auth_header)
                .json(&serde_json::json!({
                    "monitors": monitors,
                    "dry_run": dry_run,
                    "prune": prune,
                }))
                .send()
                .await?;
            let report: Value = ensure_success(resp, "apply").await?.json().await?;
            print_apply_report(&report);
        }
        Commands::Import {
            file,
            format,
            dry_run,
        } => {
            let payload = read_json_file(&file)?;
            let resp = client
                .post(format!("{base}/api/v1/monitors/import"))
                .header("Authorization", &auth_header)
                .json(&serde_json::json!({
                    "format": format,
                    "payload": payload,
                    "dry_run": dry_run,
                }))
                .send()
                .await?;
            let report: Value = ensure_success(resp, "import").await?.json().await?;
            let detected = report
                .get("format_detected")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let count = if dry_run {
                report
                    .get("monitors")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
            } else {
                report
                    .get("imported_count")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize)
            };
            let count = count.unwrap_or(0);
            let skipped = report
                .get("skipped")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            println!(
                "Format: {detected} | {} monitors: {count} | Skipped: {}",
                if dry_run { "Valid" } else { "Imported" },
                skipped.len()
            );
            for s in skipped {
                let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("?");
                let reason = s.get("reason").and_then(|v| v.as_str()).unwrap_or("?");
                println!("  ! {name}: {reason}");
            }
        }
    }

    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn exports_are_written_owner_only() {
        let path = std::env::temp_dir().join(format!("uptime-export-{}.json", std::process::id()));
        fs::write(&path, "old").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write_private(&path, b"{}").unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        let body = fs::read_to_string(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(mode, 0o600);
        assert_eq!(body, "{}");
    }
}
