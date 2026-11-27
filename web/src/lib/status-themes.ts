export interface ColorThemeOption {
  id: string;
  label: string;
  mode: "dark" | "light" | "system";
  bg: string;
  surface: string;
  ink: string;
  accent: string;
  description: string;
}

export interface LayoutThemeOption {
  id: "classic" | "signal" | "flat" | "spark";
  label: string;
  summary: string;
}

export interface BarStyleOption {
  id: "bars" | "signal" | "blocks";
  label: string;
  summary: string;
}

export const COLOR_THEMES: ColorThemeOption[] = [
  {
    id: "forest",
    label: "Forest Dark",
    mode: "dark",
    bg: "#0f1f10",
    surface: "#162a17",
    ink: "#ffffff",
    accent: "#c6f19d",
    description: "Deep forest canvas with pale lime telemetry",
  },
  {
    id: "dark",
    label: "Obsidian",
    mode: "dark",
    bg: "#0b0e10",
    surface: "#13181c",
    ink: "#f4f7f9",
    accent: "#34d399",
    description: "Charcoal neutral ground with emerald signals",
  },
  {
    id: "slate",
    label: "Midnight Slate",
    mode: "dark",
    bg: "#0d1520",
    surface: "#142030",
    ink: "#f0f6fc",
    accent: "#38bdf8",
    description: "Deep maritime slate with sky blue highlights",
  },
  {
    id: "terminal",
    label: "CRT Amber",
    mode: "dark",
    bg: "#0e0d0a",
    surface: "#171510",
    ink: "#f7f3e8",
    accent: "#f3c969",
    description: "Warm instrument ink with amber phosphor accents",
  },
  {
    id: "light",
    label: "Paper Light",
    mode: "light",
    bg: "#f6f8f5",
    surface: "#ffffff",
    ink: "#0f1f10",
    accent: "#1f5c2e",
    description: "Warm off-white editorial surface with deep forest ink",
  },
  {
    id: "minimal-light",
    label: "Pure White",
    mode: "light",
    bg: "#ffffff",
    surface: "#f7f9f8",
    ink: "#11181c",
    accent: "#0f766e",
    description: "Crisp white canvas with clean teal status tones",
  },
  {
    id: "system",
    label: "System Auto",
    mode: "system",
    bg: "#0f1f10",
    surface: "#f6f8f5",
    ink: "#ffffff",
    accent: "#c6f19d",
    description: "Follows each visitor's OS light or dark preference",
  },
];

export const LAYOUT_THEMES: LayoutThemeOption[] = [
  {
    id: "classic",
    label: "Classic",
    summary: "Editorial cards per category with full uptime history bars",
  },
  {
    id: "signal",
    label: "Signal",
    summary:
      "Compact operational hierarchy with section rollups and collapsible rows",
  },
  {
    id: "flat",
    label: "Flat",
    summary: "Minimal border-ruled layout with crisp 1px dividers and no cards",
  },
  {
    id: "spark",
    label: "Spark",
    summary:
      "Incident-first dashboard with live KPI summary strip and 2-column grid",
  },
];

export const BAR_STYLES: BarStyleOption[] = [
  {
    id: "bars",
    label: "Classic Bars",
    summary: "Distinct vertical bars per day",
  },
  {
    id: "signal",
    label: "Signal Ribbon",
    summary: "Connected seamless segments for matching status runs",
  },
  {
    id: "blocks",
    label: "Compact Blocks",
    summary: "Sharp-cornered dense telemetry blocks",
  },
];

export function isLightColorTheme(theme: string): boolean {
  return theme === "light" || theme === "minimal-light";
}

export function resolveDataThemeAttr(
  theme: string | undefined,
  systemPrefersLight: boolean,
): string | undefined {
  const t = (theme || "forest").toLowerCase();
  if (t === "system") {
    return systemPrefersLight ? "light" : undefined;
  }
  if (t === "forest") {
    return undefined; // :root is forest
  }
  return t;
}
