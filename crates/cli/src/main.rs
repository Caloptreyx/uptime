use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use reqwest::Client;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

/// PulseGrid CLI — declarative GitOps/Terraform-style monitor config sync and import tool.
#[derive(Parser, Debug)]
#[command(name = "pulsegrid", version, about)]
struct Cli {
    /// PulseGrid server base URL (e.g. https://status.example.com)
    #[arg(long, env = "PULSEGRID_URL", default_value = "http://127.0.0.1:4100")]
    url: String,

    /// Organization API token (`pgk_...`) generated in Security settings
    #[arg(long, env = "PULSEGRID_TOKEN")]
    token: String,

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
    /// Preview changes between a declarative config file and the live PulseGrid server
    Diff {
        /// Path to PulseGrid declarative JSON config file
        #[arg(short, long)]
        file: PathBuf,
        /// Also preview deletion of monitors not listed in the file
        #[arg(long)]
        prune: bool,
    },
    /// Reconcile a declarative JSON config file against the live PulseGrid server
    Apply {
        /// Path to PulseGrid declarative JSON config file
        #[arg(short, long)]
        file: PathBuf,
        /// Show planned changes without mutating server state
        #[arg(long)]
        dry_run: bool,
        /// Delete monitors on the server that are not listed in the config file
        #[arg(long)]
        prune: bool,
    },
    /// Import monitors from Uptime Kuma, UptimeKit, or PulseGrid JSON backup files
    Import {
        /// Path to backup JSON file
        #[arg(short, long)]
        file: PathBuf,
        /// Source format: auto | uptime_kuma | uptimekit | pulsegrid
        #[arg(long, default_value = "auto")]
        format: String,
        /// Preview parsed monitors without importing them
        #[arg(long)]
        dry_run: bool,
    },
}

fn read_json_file(path: &PathBuf) -> Result<Value> {
    let raw = fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    serde_json::from_str(&raw)
        .with_context(|| format!("invalid JSON in {}", path.display()))
}

fn print_apply_report(report: &Value) {
    let dry = report.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(false);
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
    let base = cli.url.trim_end_matches('/');
    let client = Client::new();
    let auth_header = format!("Bearer {}", cli.token.trim());

    match cli.command {
        Commands::Export { out } => {
            let resp = client
                .get(format!("{base}/api/v1/config/export"))
                .header("Authorization", &auth_header)
                .send()
                .await?;
            if !resp.status().is_success() {
                bail!("export failed ({}): {}", resp.status(), resp.text().await.unwrap_or_default());
            }
            let doc: Value = resp.json().await?;
            let formatted = serde_json::to_string_pretty(&doc)?;
            if let Some(path) = out {
                fs::write(&path, format!("{formatted}\n"))?;
                eprintln!("Exported configuration to {}", path.display());
            } else {
                println!("{formatted}");
            }
        }
        Commands::Diff { file, prune } => {
            let doc = read_json_file(&file)?;
            let monitors = doc
                .get("monitors")
                .cloned()
                .unwrap_or(doc);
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
            if !resp.status().is_success() {
                bail!("diff failed ({}): {}", resp.status(), resp.text().await.unwrap_or_default());
            }
            let report: Value = resp.json().await?;
            print_apply_report(&report);
        }
        Commands::Apply {
            file,
            dry_run,
            prune,
        } => {
            let doc = read_json_file(&file)?;
            let monitors = doc
                .get("monitors")
                .cloned()
                .unwrap_or(doc);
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
            if !resp.status().is_success() {
                bail!("apply failed ({}): {}", resp.status(), resp.text().await.unwrap_or_default());
            }
            let report: Value = resp.json().await?;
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
            if !resp.status().is_success() {
                bail!("import failed ({}): {}", resp.status(), resp.text().await.unwrap_or_default());
            }
            let report: Value = resp.json().await?;
            let detected = report
                .get("format_detected")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let count = report
                .get("monitors")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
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
