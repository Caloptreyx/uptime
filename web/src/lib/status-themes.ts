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
    label: "Forest",
    mode: "dark",
    bg: "#0a130e",
    surface: "#101d16",
    ink: "#e7f0e9",
    accent: "#56d48f",
    description: "Deep green ground with a green accent",
  },
  {
    id: "dark",
    label: "Obsidian",
    mode: "dark",
    bg: "#0b0d10",
    surface: "#14171c",
    ink: "#eceff3",
    accent: "#3ecf8e",
    description: "Neutral charcoal with emerald status colours",
  },
  {
    id: "slate",
    label: "Midnight slate",
    mode: "dark",
    bg: "#0a1320",
    surface: "#111c2c",
    ink: "#eaf1f8",
    accent: "#5ab9fc",
    description: "Navy slate with a sky blue accent",
  },
  {
    id: "terminal",
    label: "Amber terminal",
    mode: "dark",
    bg: "#0d0c09",
    surface: "#161510",
    ink: "#f3eee0",
    accent: "#f0c35a",
    description: "Warm near-black with an amber accent",
  },
  {
    id: "light",
    label: "Paper light",
    mode: "light",
    bg: "#f6f6f2",
    surface: "#ffffff",
    ink: "#14181a",
    accent: "#146b3a",
    description: "Warm off-white with a deep green accent",
  },
  {
    id: "minimal-light",
    label: "Pure white",
    mode: "light",
    bg: "#ffffff",
    surface: "#f4f4f4",
    ink: "#111111",
    accent: "#1a4be0",
    description: "Crisp white with a blue accent",
  },
  {
    id: "system",
    label: "Match system",
    mode: "system",
    bg: "#0a130e",
    surface: "#f6f6f2",
    ink: "#e7f0e9",
    accent: "#56d48f",
    description: "Forest or Paper light, following each visitor's setting",
  },
];

export const LAYOUT_THEMES: LayoutThemeOption[] = [
  {
    id: "classic",
    label: "Board",
    summary: "State band on top, components with daily bars, incident timeline at the side",
  },
  {
    id: "signal",
    label: "Rows",
    summary: "One dense row per component, for pages with many services",
  },
  {
    id: "flat",
    label: "Newspaper",
    summary: "A large headline in plain words, incidents as dated articles",
  },
  {
    id: "spark",
    label: "Calendar",
    summary: "Friendly cards, each component's history as a grid of days",
  },
];

export const BAR_STYLES: BarStyleOption[] = [
  {
    id: "bars",
    label: "Bars",
    summary: "One rounded bar per day",
  },
  {
    id: "signal",
    label: "Ribbon",
    summary: "A slim strip with one segment per day",
  },
  {
    id: "blocks",
    label: "Blocks",
    summary: "Small square blocks for a denser history",
  },
];

export function isLightColorTheme(theme: string): boolean {
  return theme === "light" || theme === "minimal-light";
}

export function resolveDataThemeAttr(
  theme: string | undefined,
  systemPrefersLight: boolean,
): string {
  const t = (theme || "forest").toLowerCase();
  if (t === "system") return systemPrefersLight ? "light" : "forest";
  return t;
}
