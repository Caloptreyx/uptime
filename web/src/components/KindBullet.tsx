import {
  Box,
  Braces,
  CarFront,
  Crosshair,
  EthernetPort,
  Globe,
  HeartPulse,
  type LucideIcon,
  Pickaxe,
  Radio,
  Rss,
  Send,
  ShieldCheck,
  Signpost,
  TextSearch,
  Waypoints,
  Workflow,
  Calendar,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  http: Globe,
  http_keyword: TextSearch,
  http_json: Braces,
  http_synthetic: Workflow,
  external_status: Rss,
  tcp: EthernetPort,
  udp: Send,
  icmp: Radio,
  grpc: Waypoints,
  dns: Signpost,
  minecraft_java: Pickaxe,
  minecraft_bedrock: Box,
  source_a2s: Crosshair,
  fivem: CarFront,
  heartbeat: HeartPulse,
  tls: ShieldCheck,
  rdap: Calendar,
};

/** A monitor's kind as a line bullet. Decorative: the kind's name is always written nearby. */
export function KindBullet({ type, large }: { type: string; large?: boolean }) {
  const Icon = ICONS[type] ?? Globe;
  return (
    <span className={large ? "pg-bullet pg-bullet--lg" : "pg-bullet"} aria-hidden="true">
      <Icon strokeWidth={2.2} />
    </span>
  );
}
