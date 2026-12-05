const countFormat = new Intl.NumberFormat("en-US");

/** Whole numbers with thousands separators: 18,554. */
export function formatCount(n: number | null | undefined): string {
  return n == null ? "n/a" : countFormat.format(Math.round(n));
}

/** Uptime percentage with a fixed number of decimals: 99.62%. */
export function formatPct(n: number | null | undefined, digits = 2): string {
  return n == null ? "n/a" : `${n.toFixed(digits)}%`;
}

/** Latency: "142 ms" below 10 s, "12.4 s" above. */
export function formatMs(ms: number | null | undefined): string {
  if (ms == null) return "n/a";
  if (ms >= 10_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
}

/** Time of day in UTC with the zone named: "04:27 UTC". */
export function formatClockUtc(iso: string): string {
  const d = new Date(iso);
  return `${d.toISOString().slice(11, 16)} UTC`;
}

/** Date and time in the visitor's locale with its time zone: "Dec 6, 04:24 GMT+1". */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/**
 * Minecraft text without its formatting codes (`§a`, `§l`, ...) and with whitespace collapsed,
 * so a server's MOTD reads as plain text.
 */
export function stripMinecraftFormatting(text: string): string {
  return text
    .replace(/§[0-9a-fk-orx]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}
