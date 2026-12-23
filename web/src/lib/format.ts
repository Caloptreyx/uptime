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

/** Short name of the visitor's time zone: "CET", "GMT+1". */
export function zoneName(): string {
  return (
    new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName")?.value ?? "local time"
  );
}

/** "2 monitors", "1 monitor", "1,155 checks". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "A", "A and B", "A, B and C", "A, B and 3 more". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

export function capitalize(s: string): string {
  const t = s.replace(/_/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

/**
 * The part of a raw check error a person needs: "error sending request for url (…): client error
 * (Connect): Connection refused (os error 111)" becomes "Connection refused". The full text
 * belongs next to it or in a title.
 */
export function shortError(raw: string): string {
  const text = raw.trim().replace(/\s*\(os error \d+\)/g, "").replace(/\.$/, "");
  if (/error sending request|client error|transport error/i.test(text)) {
    const last = text.split(/:\s+/).filter(Boolean).pop();
    if (last && last.length > 3) return capitalize(last);
  }
  const stop = text.search(/[.!?]\s/);
  return capitalize(stop > 0 ? text.slice(0, stop) : text);
}

/** Black or white, whichever reads better on a hex colour (`#rgb` or `#rrggbb`). */
export function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#111213";
  const h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = Number.parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  // Equal contrast with black and white sits at a luminance of about 0.18.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#111213" : "#ffffff";
}
