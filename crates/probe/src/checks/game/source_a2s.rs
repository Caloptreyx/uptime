use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{SourceA2sConfig, TimingBreakdown};
use std::time::{Duration, Instant};
use tokio::net::{UdpSocket, lookup_host};

const A2S_INFO_REQUEST: &[u8] = b"\xff\xff\xff\xffTSource Engine Query\0";

/// Native Valve Source / Steam A2S_INFO probe (supports CS2, TF2, Rust, ARK, Palworld, etc.)
/// including automatic `0x41` challenge-number negotiation.
pub async fn check(cfg: &SourceA2sConfig, timeout: Duration) -> SingleCheckOutcome {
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

    if let Err(e) = socket.send(A2S_INFO_REQUEST).await {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("A2S_INFO send failed: {e}"),
        );
    }

    let mut buf = vec![0u8; 4096];
    let mut n = match tokio::time::timeout(timeout, socket.recv(&mut buf)).await {
        Ok(Ok(n)) => n,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("A2S_INFO recv failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "A2S_INFO query timed out",
            );
        }
    };

    // Handle S2C_CHALLENGE (0x41) response by resending A2S_INFO with the 4-byte challenge token
    if n >= 9 && &buf[0..4] == b"\xff\xff\xff\xff" && buf[4] == 0x41 {
        let mut retry_pkt = Vec::with_capacity(A2S_INFO_REQUEST.len() + 4);
        retry_pkt.extend_from_slice(A2S_INFO_REQUEST);
        retry_pkt.extend_from_slice(&buf[5..9]);
        if let Err(e) = socket.send(&retry_pkt).await {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("A2S_INFO challenge send failed: {e}"),
            );
        }
        n = match tokio::time::timeout(timeout, socket.recv(&mut buf)).await {
            Ok(Ok(n)) => n,
            Ok(Err(e)) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("A2S_INFO challenge recv failed: {e}"),
                );
            }
            Err(_) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    "A2S_INFO challenge response timed out",
                );
            }
        };
    }

    let total_ms = start.elapsed().as_secs_f32() * 1000.0;
    let parsed = match parse_a2s_info(&buf[..n]) {
        Ok(info) => info,
        Err(err) => return SingleCheckOutcome::down(total_ms, err),
    };

    if let Some(expected_map) = &cfg.expected_map
        && !expected_map.is_empty()
        && !parsed.map.contains(expected_map)
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!("A2S map '{}' did not match '{}'", parsed.map, expected_map),
        );
    }

    if let Some(expected_name) = &cfg.expected_name
        && !expected_name.is_empty()
        && !parsed.name.contains(expected_name)
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!(
                "A2S server name '{}' did not match '{}'",
                parsed.name, expected_name
            ),
        );
    }

    SingleCheckOutcome::up(
        total_ms,
        TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        serde_json::json!({
            "game": "source_a2s",
            "name": parsed.name,
            "map": parsed.map,
            "folder": parsed.folder,
            "game_name": parsed.game,
            "app_id": parsed.app_id,
            "players_online": parsed.players,
            "players_max": parsed.max_players,
            "bots": parsed.bots,
            "vac": parsed.vac,
            "version": parsed.version,
        }),
    )
}

struct A2sInfo {
    name: String,
    map: String,
    folder: String,
    game: String,
    app_id: u16,
    players: u8,
    max_players: u8,
    bots: u8,
    vac: bool,
    version: String,
}

fn parse_a2s_info(data: &[u8]) -> Result<A2sInfo, String> {
    if data.len() < 7 || &data[0..4] != b"\xff\xff\xff\xff" || data[4] != 0x49 {
        return Err("invalid A2S_INFO header".into());
    }
    let mut cursor = 6; // skip header (4) + 0x49 (1) + protocol (1)
    let name = read_cstring(data, &mut cursor)?;
    let map = read_cstring(data, &mut cursor)?;
    let folder = read_cstring(data, &mut cursor)?;
    let game = read_cstring(data, &mut cursor)?;

    if cursor + 9 > data.len() {
        return Err("truncated A2S_INFO payload".into());
    }
    let app_id = u16::from_le_bytes([data[cursor], data[cursor + 1]]);
    let players = data[cursor + 2];
    let max_players = data[cursor + 3];
    let bots = data[cursor + 4];
    // skip server_type (1), environment (1), visibility (1)
    let vac = data[cursor + 8] == 1;
    cursor += 9;
    let version = read_cstring(data, &mut cursor).unwrap_or_default();

    Ok(A2sInfo {
        name,
        map,
        folder,
        game,
        app_id,
        players,
        max_players,
        bots,
        vac,
        version,
    })
}

fn read_cstring(data: &[u8], cursor: &mut usize) -> Result<String, String> {
    let start = *cursor;
    while *cursor < data.len() && data[*cursor] != 0 {
        *cursor += 1;
    }
    if *cursor >= data.len() {
        return Err("unterminated string in A2S_INFO".into());
    }
    let s = String::from_utf8_lossy(&data[start..*cursor]).to_string();
    *cursor += 1;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_a2s_info_packet() {
        let mut pkt = vec![0xff, 0xff, 0xff, 0xff, 0x49, 17];
        pkt.extend_from_slice(b"PulseGrid Rust Server\0");
        pkt.extend_from_slice(b"Procedural Map\0");
        pkt.extend_from_slice(b"rust\0");
        pkt.extend_from_slice(b"Rust\0");
        pkt.extend_from_slice(&730u16.to_le_bytes());
        pkt.extend_from_slice(&[42, 100, 0, b'd', b'l', 0, 1]);
        pkt.extend_from_slice(b"2544\0");

        let info = parse_a2s_info(&pkt).expect("valid a2s");
        assert_eq!(info.name, "PulseGrid Rust Server");
        assert_eq!(info.map, "Procedural Map");
        assert_eq!(info.players, 42);
        assert_eq!(info.max_players, 100);
        assert!(info.vac);
    }
}
