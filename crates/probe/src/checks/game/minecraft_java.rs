use crate::checks::SingleCheckOutcome;
use crate::checks::egress::Egress;
use pulsegrid_shared::{MinecraftJavaConfig, TimingBreakdown};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// Native Minecraft Java Edition Server List Ping (SLP) protocol implementation.
pub async fn check(
    cfg: &MinecraftJavaConfig,
    timeout: Duration,
    egress: Egress,
) -> SingleCheckOutcome {
    let start = Instant::now();
    let addrs = match egress.resolve(&cfg.host, cfg.port, timeout).await {
        Ok(a) => a,
        Err(e) => return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, e),
    };

    let mut stream = match tokio::time::timeout(timeout, TcpStream::connect(&addrs[..])).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("MC Java TCP connect failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "MC Java TCP connect timed out",
            );
        }
    };
    let tcp_ms = start.elapsed().as_secs_f32() * 1000.0;

    // Build Handshake packet (packet_id = 0x00, protocol = 767, host, port, next_state = 1 [Status])
    let mut handshake_data = Vec::new();
    write_varint(&mut handshake_data, 0x00); // Packet ID
    write_varint(&mut handshake_data, 767); // Protocol version
    write_mc_string(&mut handshake_data, &cfg.host);
    handshake_data.extend_from_slice(&cfg.port.to_be_bytes());
    write_varint(&mut handshake_data, 1); // Next state = Status

    let mut frame = Vec::new();
    write_varint(&mut frame, handshake_data.len() as i32);
    frame.extend_from_slice(&handshake_data);
    // Status Request packet: length = 1, packet_id = 0x00
    frame.extend_from_slice(&[0x01, 0x00]);

    let io_res = tokio::time::timeout(timeout, async {
        stream.write_all(&frame).await?;
        stream.flush().await?;

        let _packet_len = read_varint(&mut stream).await?;
        let packet_id = read_varint(&mut stream).await?;
        if packet_id != 0x00 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("unexpected SLP packet id {packet_id}"),
            ));
        }
        let json_len = read_varint(&mut stream).await? as usize;
        if json_len > 262_144 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "SLP JSON payload too large",
            ));
        }
        let mut buf = vec![0u8; json_len];
        stream.read_exact(&mut buf).await?;
        Ok::<Vec<u8>, std::io::Error>(buf)
    })
    .await;

    let raw_json = match io_res {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("MC Java SLP handshake failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "MC Java SLP timed out",
            );
        }
    };

    let total_ms = start.elapsed().as_secs_f32() * 1000.0;
    let json: serde_json::Value = match serde_json::from_slice(&raw_json) {
        Ok(v) => v,
        Err(e) => {
            return SingleCheckOutcome::down(
                total_ms,
                format!("MC Java invalid status JSON: {e}"),
            );
        }
    };

    let players_online = json
        .pointer("/players/online")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let players_max = json
        .pointer("/players/max")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let version = json
        .pointer("/version/name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();
    let motd = extract_motd(json.get("description"));

    if let Some(expected_motd) = &cfg.expected_motd
        && !expected_motd.is_empty()
        && !motd.contains(expected_motd)
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!("MC Java MOTD '{motd}' did not contain '{expected_motd}'"),
        );
    }

    if let Some(min_p) = cfg.min_players
        && players_online < min_p
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!("MC Java players online ({players_online}) below min_players ({min_p})"),
        );
    }

    SingleCheckOutcome::up(
        total_ms,
        TimingBreakdown {
            tcp_ms: Some(tcp_ms),
            total_ms: Some(total_ms),
            ..Default::default()
        },
        serde_json::json!({
            "game": "minecraft_java",
            "version": version,
            "motd": motd,
            "players_online": players_online,
            "players_max": players_max,
        }),
    )
}

fn write_varint(buf: &mut Vec<u8>, val: i32) {
    let mut u = val as u32;
    loop {
        if (u & !0x7F) == 0 {
            buf.push(u as u8);
            return;
        }
        buf.push(((u & 0x7F) | 0x80) as u8);
        u >>= 7;
    }
}

fn write_mc_string(buf: &mut Vec<u8>, s: &str) {
    write_varint(buf, s.len() as i32);
    buf.extend_from_slice(s.as_bytes());
}

async fn read_varint(stream: &mut TcpStream) -> std::io::Result<i32> {
    let mut num_read = 0;
    let mut result = 0i32;
    loop {
        let mut byte = [0u8; 1];
        stream.read_exact(&mut byte).await?;
        let val = (byte[0] & 0x7F) as i32;
        result |= val << (7 * num_read);
        num_read += 1;
        if num_read > 5 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "VarInt too big",
            ));
        }
        if (byte[0] & 0x80) == 0 {
            break;
        }
    }
    Ok(result)
}

fn extract_motd(desc: Option<&serde_json::Value>) -> String {
    match desc {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Object(map)) => {
            let mut out = map
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(serde_json::Value::Array(extra)) = map.get("extra") {
                for item in extra {
                    out.push_str(&extract_motd(Some(item)));
                }
            }
            out
        }
        _ => String::new(),
    }
}
