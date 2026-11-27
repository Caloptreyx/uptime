export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="0.5"
        y="0.5"
        width="23"
        height="23"
        rx="4"
        fill="var(--p-surface)"
        stroke="var(--p-line-strong)"
      />
      <circle cx="7.5" cy="7.5" r="2.1" fill="var(--p-accent)" />
      <circle cx="16.5" cy="7.5" r="2.1" fill="var(--p-ink)" fillOpacity="0.32" />
      <circle cx="7.5" cy="16.5" r="2.1" fill="var(--p-ink)" fillOpacity="0.32" />
      <circle cx="16.5" cy="16.5" r="2.1" fill="var(--p-accent)" />
      <circle cx="12" cy="12" r="2.1" fill="var(--p-ink)" />
    </svg>
  );
}

export function ArrowGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="m-arrow shrink-0"
    >
      <path
        d="M3.5 8h9m0 0-3.5-3.5M12.5 8 9 11.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
