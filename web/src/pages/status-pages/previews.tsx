import { type ReactNode, useId } from "react";
import {
  BAR_STYLES,
  COLOR_THEMES,
  type ColorThemeOption,
  LAYOUT_THEMES,
} from "../../lib/status-themes";

export type LayoutId = "classic" | "signal" | "flat" | "spark";
export type BarStyleId = "bars" | "signal" | "blocks";

export function layoutMeta(id: string | null | undefined) {
  return LAYOUT_THEMES.find((l) => l.id === id) ?? LAYOUT_THEMES[0];
}

export function paletteMeta(id: string | null | undefined): ColorThemeOption {
  return COLOR_THEMES.find((c) => c.id === id) ?? COLOR_THEMES[0];
}

export function barMeta(id: string | null | undefined) {
  return BAR_STYLES.find((b) => b.id === id) ?? BAR_STYLES[0];
}

const LIGHT_PALETTE = COLOR_THEMES.find((c) => c.id === "light") ?? COLOR_THEMES[0];
const DARK_PALETTE = COLOR_THEMES.find((c) => c.id === "forest") ?? COLOR_THEMES[0];

interface Ink {
  bg: string;
  surface: string;
  ink: string;
  accent: string;
}

/** Days drawn faint in the history rows, so the bars read as a history and not a fill. */
const FAINT = new Set([5, 13, 17]);

function Bars({ x, y, w, h, n, c, gap = 0.9 }: { x: number; y: number; w: number; h: number; n: number; c: Ink; gap?: number }) {
  const bw = (w - gap * (n - 1)) / n;
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <rect
          key={i}
          x={x + i * (bw + gap)}
          y={y}
          width={bw}
          height={h}
          rx={0.4}
          fill={c.accent}
          opacity={FAINT.has(i % 19) ? 0.35 : 0.9}
        />
      ))}
    </>
  );
}

function Line({ x, y, w, c, o = 0.55, h = 2.6 }: { x: number; y: number; w: number; c: Ink; o?: number; h?: number }) {
  return <rect x={x} y={y} width={w} height={h} rx={0.8} fill={c.ink} opacity={o} />;
}

/** One layout drawn on a 160 by 100 canvas in the palette's own colours. */
function Scene({ layout, c }: { layout: LayoutId; c: Ink }) {
  const header = (
    <>
      <rect x={10} y={7} width={6} height={6} rx={1.2} fill={c.accent} />
      <Line x={20} y={8.7} w={34} c={c} o={0.85} />
      <rect x={124} y={7.5} width={26} height={5} rx={1} fill={c.surface} />
    </>
  );
  if (layout === "signal") {
    return (
      <>
        <rect width={160} height={100} fill={c.bg} />
        {header}
        <rect x={10} y={19} width={140} height={7} rx={1.2} fill={c.accent} opacity={0.9} />
        <Line x={14} y={21.2} w={44} c={{ ...c, ink: c.bg }} o={0.8} />
        <rect x={10} y={30} width={140} height={64} rx={1.6} fill={c.surface} />
        {Array.from({ length: 7 }, (_, i) => (
          <g key={i}>
            {i > 0 && <rect x={10} y={30 + i * 9.1} width={140} height={0.5} fill={c.ink} opacity={0.12} />}
            <circle cx={15} cy={34.6 + i * 9.1} r={1.5} fill={c.accent} />
            <Line x={19} y={33.3 + i * 9.1} w={22 + ((i * 7) % 16)} c={c} o={0.5} />
            <Bars x={96} y={32.8 + i * 9.1} w={50} h={3.6} n={16} c={c} gap={0.7} />
          </g>
        ))}
      </>
    );
  }
  if (layout === "flat") {
    return (
      <>
        <rect width={160} height={100} fill={c.bg} />
        {header}
        <rect x={10} y={20} width={98} height={8} rx={1} fill={c.ink} opacity={0.9} />
        <Line x={10} y={31.5} w={64} c={c} o={0.4} />
        {Array.from({ length: 4 }, (_, i) => (
          <g key={i}>
            <rect x={10} y={41 + i * 14} width={140} height={0.6} fill={c.ink} opacity={0.28} />
            <Line x={10} y={45 + i * 14} w={26 + ((i * 9) % 18)} c={c} o={0.6} />
            <Bars x={84} y={44.2 + i * 14} w={66} h={4.4} n={22} c={c} gap={0.8} />
          </g>
        ))}
      </>
    );
  }
  if (layout === "spark") {
    return (
      <>
        <rect width={160} height={100} fill={c.bg} />
        {header}
        <rect x={10} y={18} width={140} height={8} rx={1.2} fill={c.accent} opacity={0.9} />
        <Line x={14} y={20.7} w={40} c={{ ...c, ink: c.bg }} o={0.8} />
        {[0, 1, 2, 3].map((i) => {
          const cx = 10 + (i % 2) * 72;
          const cy = 30 + Math.floor(i / 2) * 33;
          return (
            <g key={i}>
              <rect x={cx} y={cy} width={68} height={30} rx={1.6} fill={c.surface} />
              <Line x={cx + 4} y={cy + 4} w={22 + i * 4} c={c} o={0.6} />
              {Array.from({ length: 30 }, (_, d) => (
                <rect
                  key={d}
                  x={cx + 4 + (d % 10) * 6}
                  y={cy + 11 + Math.floor(d / 10) * 5.6}
                  width={4.6}
                  height={4.4}
                  rx={0.6}
                  fill={c.accent}
                  opacity={(d + i * 7) % 13 === 4 ? 0.3 : 0.9}
                />
              ))}
            </g>
          );
        })}
      </>
    );
  }
  // classic: the board
  return (
    <>
      <rect width={160} height={100} fill={c.bg} />
      {header}
      <rect x={10} y={18} width={140} height={13} rx={1.4} fill={c.accent} opacity={0.92} />
      <Line x={15} y={23.2} w={56} c={{ ...c, ink: c.bg }} o={0.85} />
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x={10} y={36 + i * 20} width={96} height={17} rx={1.4} fill={c.surface} />
          <Line x={14} y={39.5 + i * 20} w={24 + i * 6} c={c} o={0.6} />
          <Bars x={14} y={45.5 + i * 20} w={88} h={4.6} n={24} c={c} />
        </g>
      ))}
      <rect x={111} y={36} width={39} height={57} rx={1.4} fill={c.surface} />
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <circle cx={116} cy={42.5 + i * 13} r={1.4} fill={c.accent} />
          <Line x={120} y={41.2 + i * 13} w={24} c={c} o={0.55} />
          <Line x={120} y={45.6 + i * 13} w={16} c={c} o={0.3} h={2} />
        </g>
      ))}
    </>
  );
}

/**
 * Miniature public page: the layout's schematic in the palette's colours. "Match system" shows the
 * dark and light pages side by side.
 */
export function PageThumb({ layout, palette }: { layout: string; palette: string }) {
  const clipId = useId();
  const lid = layoutMeta(layout).id;
  const p = paletteMeta(palette);
  if (p.mode === "system") {
    return (
      <span className="sp-thumb" aria-hidden="true">
        <svg viewBox="0 0 160 100" preserveAspectRatio="xMidYMid slice">
          <defs>
            <clipPath id={clipId}>
              <rect x={80} y={0} width={80} height={100} />
            </clipPath>
          </defs>
          <Scene layout={lid} c={DARK_PALETTE} />
          <g clipPath={`url(#${clipId})`}>
            <Scene layout={lid} c={LIGHT_PALETTE} />
          </g>
        </svg>
      </span>
    );
  }
  return (
    <span className="sp-thumb" aria-hidden="true">
      <svg viewBox="0 0 160 100" preserveAspectRatio="xMidYMid slice">
        <Scene layout={lid} c={p} />
      </svg>
    </span>
  );
}

const SAMPLE_BARS = ["up", "up", "up", "warn", "up", "up", "up", "down", "up", "up", "up", "up"] as const;

function barColor(s: (typeof SAMPLE_BARS)[number]): string {
  if (s === "up") return "var(--st-up)";
  if (s === "warn") return "var(--st-warn)";
  return "var(--st-down)";
}

export function BarStylePreview({ style }: { style: BarStyleId }) {
  if (style === "signal") {
    return (
      <div aria-hidden="true" className="flex h-4 w-full overflow-hidden rounded-[2px]">
        {SAMPLE_BARS.map((s, idx) => (
          <span
            key={idx}
            className="h-full flex-1"
            style={{
              backgroundColor: barColor(s),
              borderLeft: idx > 0 && SAMPLE_BARS[idx - 1] !== s ? "1px solid var(--p-bg)" : undefined,
            }}
          />
        ))}
      </div>
    );
  }
  if (style === "blocks") {
    return (
      <div aria-hidden="true" className="flex h-4 w-full gap-[2px]">
        {SAMPLE_BARS.map((s, idx) => (
          <span key={idx} className="h-full flex-1 rounded-[1px]" style={{ backgroundColor: barColor(s) }} />
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="flex h-4 w-full gap-[3px]">
      {SAMPLE_BARS.map((s, idx) => (
        <span key={idx} className="h-full flex-1 rounded-[2px]" style={{ backgroundColor: barColor(s) }} />
      ))}
    </div>
  );
}

function RadioCard({
  name,
  value,
  checked,
  onSelect,
  label,
  description,
  preview,
}: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  description: string;
  preview: ReactNode;
}) {
  return (
    <label className="sp-choice" data-checked={checked}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onSelect} className="sr-only" />
      {preview}
      <span className="flex items-start justify-between gap-2 px-0.5">
        <span className="min-w-0">
          <span className="block text-[13.5px] font-medium leading-snug">{label}</span>
          <span className="mt-0.5 block text-[12.5px] leading-snug" style={{ color: "var(--p-muted)" }}>
            {description}
          </span>
        </span>
        <span aria-hidden="true" className="sp-radio" />
      </span>
    </label>
  );
}

function RadioCardGroup({ id, label, className, children }: { id: string; label: string; className: string; children: ReactNode }) {
  return (
    <div>
      <div id={`${id}-label`} className="pg-label">
        {label}
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className={`grid gap-2 ${className}`}>
        {children}
      </div>
    </div>
  );
}

/** Layout picker drawn in the chosen palette. */
export function LayoutPicker({
  idPrefix,
  layout,
  palette,
  onLayout,
}: {
  idPrefix: string;
  layout: LayoutId;
  palette: string;
  onLayout: (v: LayoutId) => void;
}) {
  return (
    <RadioCardGroup id={`${idPrefix}-layout`} label="Page layout" className="grid-cols-2 xl:grid-cols-4">
      {LAYOUT_THEMES.map((lt) => (
        <RadioCard
          key={lt.id}
          name={`${idPrefix}-layout`}
          value={lt.id}
          checked={layout === lt.id}
          onSelect={() => onLayout(lt.id)}
          label={lt.label}
          description={lt.summary}
          preview={<PageThumb layout={lt.id} palette={palette} />}
        />
      ))}
    </RadioCardGroup>
  );
}

/** Palette picker drawn in the chosen layout. */
export function PalettePicker({
  idPrefix,
  layout,
  palette,
  onPalette,
}: {
  idPrefix: string;
  layout: LayoutId;
  palette: string;
  onPalette: (v: string) => void;
}) {
  return (
    <RadioCardGroup id={`${idPrefix}-palette`} label="Color palette" className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-4">
      {COLOR_THEMES.map((ct) => (
        <RadioCard
          key={ct.id}
          name={`${idPrefix}-palette`}
          value={ct.id}
          checked={palette === ct.id}
          onSelect={() => onPalette(ct.id)}
          label={ct.label}
          description={ct.description}
          preview={<PageThumb layout={layout} palette={ct.id} />}
        />
      ))}
    </RadioCardGroup>
  );
}

export function BarStylePicker({
  idPrefix,
  barStyle,
  onBarStyle,
}: {
  idPrefix: string;
  barStyle: BarStyleId;
  onBarStyle: (v: BarStyleId) => void;
}) {
  return (
    <RadioCardGroup id={`${idPrefix}-bars`} label="Uptime bar style" className="grid-cols-1 sm:grid-cols-3">
      {BAR_STYLES.map((bs) => (
        <RadioCard
          key={bs.id}
          name={`${idPrefix}-bars`}
          value={bs.id}
          checked={barStyle === bs.id}
          onSelect={() => onBarStyle(bs.id)}
          label={bs.label}
          description={bs.summary}
          preview={
            <span
              className="flex h-[40px] items-center rounded-[4px] border px-2.5"
              style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
            >
              <BarStylePreview style={bs.id} />
            </span>
          }
        />
      ))}
    </RadioCardGroup>
  );
}
