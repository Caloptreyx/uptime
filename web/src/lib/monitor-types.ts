export interface MonitorTypeMeta {
  type: string;
  label: string;
  category: "Web & Synthetic" | "Network & Protocol" | "Game Servers" | "Security & Push";
  description: string;
  badgeColor: string;
}

export const MONITOR_TYPES: MonitorTypeMeta[] = [
  {
    type: "http",
    label: "HTTP(S)",
    category: "Web & Synthetic",
    description: "Status codes, DNS/TCP/TLS/TTFB timing breakdown & optional cert checks",
    badgeColor: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  {
    type: "http_keyword",
    label: "HTTP Keyword",
    category: "Web & Synthetic",
    description: "Assert presence or absence of text or regex in HTTP body",
    badgeColor: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  {
    type: "http_json",
    label: "HTTP JSON",
    category: "Web & Synthetic",
    description: "Evaluate dot-path assertions (=, !=, >, <, contains) on JSON APIs",
    badgeColor: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  },
  {
    type: "http_synthetic",
    label: "Multi-Step Synthetic",
    category: "Web & Synthetic",
    description: "Chained HTTP requests with {{var}} extraction (login → API flow)",
    badgeColor: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  },
  {
    type: "tcp",
    label: "TCP Port",
    category: "Network & Protocol",
    description: "TCP connect with optional TLS handshake and send/expect banner",
    badgeColor: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  },
  {
    type: "udp",
    label: "UDP Datagram",
    category: "Network & Protocol",
    description: "Send UTF-8 or hex: payload over UDP and validate response",
    badgeColor: "bg-purple-500/15 text-purple-300 border-purple-500/30",
  },
  {
    type: "icmp",
    label: "ICMP Ping",
    category: "Network & Protocol",
    description: "Reachability, average RTT, and packet loss percentage",
    badgeColor: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30",
  },
  {
    type: "grpc",
    label: "gRPC Health",
    category: "Network & Protocol",
    description: "Native grpc.health.v1.Health/Check SERVING verification",
    badgeColor: "bg-teal-500/15 text-teal-300 border-teal-500/30",
  },
  {
    type: "dns",
    label: "DNS Record",
    category: "Network & Protocol",
    description: "Query A/AAAA/CNAME/MX/TXT/NS/SRV/CAA records + custom resolver",
    badgeColor: "bg-blue-500/15 text-blue-300 border-blue-500/30",
  },
  {
    type: "minecraft_java",
    label: "Minecraft Java",
    category: "Game Servers",
    description: "Native SLP ping — live players online/max, MOTD & version",
    badgeColor: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  {
    type: "minecraft_bedrock",
    label: "Minecraft Bedrock",
    category: "Game Servers",
    description: "Native RakNet Unconnected Ping — players, gamemode & MOTD",
    badgeColor: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  {
    type: "source_a2s",
    label: "Valve Source / A2S",
    category: "Game Servers",
    description: "Steam A2S_INFO (CS2, Rust, ARK, TF2, Palworld) — map, players & VAC",
    badgeColor: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  {
    type: "fivem",
    label: "FiveM Server",
    category: "Game Servers",
    description: "Checks dynamic.json — hostname, clients, max clients & map",
    badgeColor: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  },
  {
    type: "heartbeat",
    label: "Heartbeat / Cron Push",
    category: "Security & Push",
    description: "Dead-man's switch URL for cron jobs, backups & workers",
    badgeColor: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  {
    type: "tls",
    label: "SSL / TLS Expiry",
    category: "Security & Push",
    description: "Verify certificate chain & alert before expiration thresholds",
    badgeColor: "bg-lime-500/15 text-lime-300 border-lime-500/30",
  },
  {
    type: "rdap",
    label: "Domain Expiry (RDAP)",
    category: "Security & Push",
    description: "Track domain registrar expiration via RDAP with early alerts",
    badgeColor: "bg-yellow-500/15 text-yellow-300 border-yellow-500/30",
  },
];

export function getMonitorTypeMeta(type: string): MonitorTypeMeta {
  return (
    MONITOR_TYPES.find((m) => m.type === type) ?? {
      type,
      label: type,
      category: "Web & Synthetic",
      description: "",
      badgeColor: "bg-slate-800 text-slate-300 border-slate-700",
    }
  );
}
