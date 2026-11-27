export interface MonitorTypeMeta {
  type: string;
  label: string;
  shortCode: string;
  category:
    | "Web & Synthetic"
    | "Network & Protocol"
    | "Game Servers"
    | "Security & Push";
  description: string;
}

export const MONITOR_TYPES: MonitorTypeMeta[] = [
  {
    type: "http",
    label: "HTTP(S)",
    shortCode: "HTTP",
    category: "Web & Synthetic",
    description:
      "Status codes, DNS/TCP/TLS/TTFB phase timing, and optional certificate expiry.",
  },
  {
    type: "http_keyword",
    label: "HTTP Keyword",
    shortCode: "KEY",
    category: "Web & Synthetic",
    description:
      "Assert presence or absence of text or regex in an HTTP response body.",
  },
  {
    type: "http_json",
    label: "HTTP JSON",
    shortCode: "JSON",
    category: "Web & Synthetic",
    description:
      "Evaluate dot-path assertions (=, !=, >, <, contains) on JSON APIs.",
  },
  {
    type: "http_synthetic",
    label: "Multi-Step Synthetic",
    shortCode: "SYN",
    category: "Web & Synthetic",
    description:
      "Chained HTTP requests with {{var}} extraction for login and API flows.",
  },
  {
    type: "tcp",
    label: "TCP Port",
    shortCode: "TCP",
    category: "Network & Protocol",
    description:
      "TCP connect with optional TLS handshake and send/expect banner check.",
  },
  {
    type: "udp",
    label: "UDP Datagram",
    shortCode: "UDP",
    category: "Network & Protocol",
    description:
      "Send UTF-8 or hex payload over UDP and validate the returned datagram.",
  },
  {
    type: "icmp",
    label: "ICMP Ping",
    shortCode: "ICMP",
    category: "Network & Protocol",
    description: "Host reachability, average RTT, and packet loss percentage.",
  },
  {
    type: "grpc",
    label: "gRPC Health",
    shortCode: "gRPC",
    category: "Network & Protocol",
    description:
      "Native grpc.health.v1.Health/Check SERVING status verification.",
  },
  {
    type: "dns",
    label: "DNS Record",
    shortCode: "DNS",
    category: "Network & Protocol",
    description:
      "Query A, AAAA, CNAME, MX, TXT, NS, SRV, or CAA records with custom resolver.",
  },
  {
    type: "minecraft_java",
    label: "Minecraft Java",
    shortCode: "MC-J",
    category: "Game Servers",
    description: "Native SLP ping with live player count, MOTD, and version.",
  },
  {
    type: "minecraft_bedrock",
    label: "Minecraft Bedrock",
    shortCode: "MC-B",
    category: "Game Servers",
    description:
      "Native RakNet Unconnected Ping with players, gamemode, and MOTD.",
  },
  {
    type: "source_a2s",
    label: "Valve Source / A2S",
    shortCode: "A2S",
    category: "Game Servers",
    description:
      "Steam A2S_INFO (CS2, Rust, ARK, TF2, Palworld) with map, players, and VAC.",
  },
  {
    type: "fivem",
    label: "FiveM Server",
    shortCode: "FX",
    category: "Game Servers",
    description: "Queries dynamic.json for hostname, online clients, and map.",
  },
  {
    type: "heartbeat",
    label: "Heartbeat / Cron Push",
    shortCode: "BEAT",
    category: "Security & Push",
    description:
      "Dead-man's switch endpoint for scheduled cron jobs, backups, and workers.",
  },
  {
    type: "tls",
    label: "SSL / TLS Expiry",
    shortCode: "TLS",
    category: "Security & Push",
    description:
      "Verify certificate chain validity and alert before expiry thresholds.",
  },
  {
    type: "rdap",
    label: "Domain Expiry (RDAP)",
    shortCode: "RDAP",
    category: "Security & Push",
    description:
      "Track registrar domain expiration via RDAP with early warning windows.",
  },
  {
    type: "external_status",
    label: "External Status Feed",
    shortCode: "FEED",
    category: "Web & Synthetic",
    description:
      "Syndicate third-party Statuspage.io, Instatus, or PulseGrid JSON status feeds.",
  },
];

export function getMonitorTypeMeta(type: string): MonitorTypeMeta {
  return (
    MONITOR_TYPES.find((m) => m.type === type) ?? {
      type,
      label: type,
      shortCode: type.slice(0, 4).toUpperCase(),
      category: "Web & Synthetic",
      description: "",
    }
  );
}
