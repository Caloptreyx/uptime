use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{MinecraftBedrockConfig, TimingBreakdown};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::{UdpSocket, lookup_host};

const RAKNET_MAGIC: [u8; 16] = [
    0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78,
];

/// Native RakNet Unconnected Ping (0x01) probe for Minecraft Bedrock servers.
pub async fn check(cfg: &MinecraftBedrockConfig, timeout: Duration) -> SingleCheckOutcome {
    let start = Instant::now();
    let addr = match tokio::time::timeout(timeout, lookup_host((cfg.host.as_str(), cfg.port))).await
    {
        Ok(Ok(mut addrs)) => match addrs.next() {
            Some(a) => a,
            None => return SingleCheckOutcome::down(0.0, "DNS returned no addresses"),
        },
        Ok(Err(e)) => return SingleCheckOutcome::down(0.0, format!("DNS failed: {e}")),
        Err(_) => return SingleCheckOutcome::down(0.0, "DNS timed out"),
    };

    let bind = if addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
    let socket = match UdpSocket::bind(bind).await {
        Ok(s) => s,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("UDP bind failed: {e}")),
    };
    if let Err(e) = socket.connect(addr).await {
        return SingleCheckOutcome::down(0.0, format!("UDP connect failed: {e}"));
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let client_guid: u64 = 0x5075_6c73_6547_7269; // "PulseGri"

    let mut packet = Vec::with_capacity(33);
    packet.push(0x01); // ID_UNCONNECTED_PING
    packet.extend_from_slice(&ts.to_be_bytes());
    packet.extend_from_slice(&RAKNET_MAGIC);
    packet.extend_from_slice(&client_guid.to_be_bytes());

    if let Err(e) = socket.send(&packet).await {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("RakNet send failed: {e}"),
        );
    }

    let mut buf = vec![0u8; 2048];
    let n = match tokio::time::timeout(timeout, socket.recv(&mut buf)).await {
        Ok(Ok(n)) => n,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("RakNet recv failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "MC Bedrock ping timed out",
            );
        }
    };
    let total_ms = start.elapsed().as_secs_f32() * 1000.0;

    // 0x1c (1) + ping_ts (8) + server_guid (8) + magic (16) + str_len (2) = 35 bytes header
    if n < 35 || buf[0] != 0x1c {
        return SingleCheckOutcome::down(
            total_ms,
            format!("unexpected RakNet pong packet (len={n})"),
        );
    }

    let str_len = u16::from_be_bytes([buf[33], buf[34]]) as usize;
    let payload_end = (35 + str_len).min(n);
    let text = String::from_utf8_lossy(&buf[35..payload_end]).to_string();
    let parts: Vec<&str> = text.split(';').collect();

    let edition = parts.first().copied().unwrap_or("MCPE");
    let motd = parts.get(1).copied().unwrap_or("");
    let version = parts.get(3).copied().unwrap_or("");
    let players_online: u32 = parts.get(4).and_then(|s| s.parse().ok()).unwrap_or(0);
    let players_max: u32 = parts.get(5).and_then(|s| s.parse().ok()).unwrap_or(0);
    let gamemode = parts.get(8).copied().unwrap_or("");

    if let Some(expected_motd) = &cfg.expected_motd
        && !expected_motd.is_empty()
        && !motd.contains(expected_motd)
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!("MC Bedrock MOTD '{motd}' did not contain '{expected_motd}'"),
        );
    }

    SingleCheckOutcome::up(
        total_ms,
        TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        serde_json::json!({
            "game": "minecraft_bedrock",
            "edition": edition,
            "motd": motd,
            "version": version,
            "players_online": players_online,
            "players_max": players_max,
            "gamemode": gamemode,
        }),
    )
}
