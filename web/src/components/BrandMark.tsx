/** The Uptime mark: the wayfinding arrow for "straight ahead", which also reads as "up". */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
      <rect width="24" height="24" rx="5" fill="var(--p-action)" />
      <path d="M12 19.5V6M5.8 11.7 12 5.5l6.2 6.2" stroke="var(--p-action-ink)" strokeWidth="3" />
    </svg>
  );
}
