/** First letters of the first two words, for the round avatar. */
export function initialsOf(text: string): string {
  return text
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** Avatar, name and email of an account, as one table cell. */
export function Person({ name, email, self }: { name: string; email: string; self?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="pg-avatar" aria-hidden="true">
        {initialsOf(name || email)}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-semibold">
          {name || email}
          {self && <span className="font-normal"> (you)</span>}
        </span>
        <span className="pg-muted block truncate">{email}</span>
      </span>
    </span>
  );
}
