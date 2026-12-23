import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { CopyField } from "../../components/CopyField";
import { Dialog } from "../../components/Dialog";
import { StatusText } from "../../components/StatusBadge";
import { type StatusPageItem, type SubscriberItem, api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";

/** Who gets a page's updates, with a way to remove them. */
export function SubscribersDialog({
  page,
  onClose,
  onCount,
}: {
  page: StatusPageItem | null;
  onClose: () => void;
  onCount: (pageId: string, count: number) => void;
}) {
  const [subscribers, setSubscribers] = useState<SubscriberItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const pageId = page?.id;

  useEffect(() => {
    if (!pageId) return;
    setSubscribers(null);
    setError(null);
    setRemoving(null);
    api<SubscriberItem[]>(`/api/v1/status-pages/${pageId}/subscribers`)
      .then(setSubscribers)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load the subscribers"));
  }, [pageId]);

  const remove = async (id: string) => {
    if (!pageId || !subscribers) return;
    setError(null);
    try {
      await api(`/api/v1/status-pages/${pageId}/subscribers/${id}`, { method: "DELETE" });
      const rest = subscribers.filter((s) => s.id !== id);
      setSubscribers(rest);
      onCount(pageId, rest.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the subscriber");
    } finally {
      setRemoving(null);
    }
  };

  return (
    <Dialog
      open={page !== null}
      onClose={onClose}
      title="Subscribers"
      description={`They hear about incidents and maintenance on ${page?.title ?? "this page"}.`}
      width={680}
    >
      {error && (
        <p role="alert" className="pg-field-error mb-3">
          {error}
        </p>
      )}
      {subscribers === null ? (
        !error && <div className="pg-skeleton h-24" role="status" aria-label="Loading subscribers" />
      ) : subscribers.length === 0 ? (
        <p>Nobody has subscribed yet. Visitors can do it on the page itself, by email or webhook.</p>
      ) : (
        <ul>
          {subscribers.map((s) => {
            const target = (s.subscriber_type === "webhook" ? s.webhook_url : s.email) ?? "Unknown";
            return (
              <li key={s.id} className="flex min-h-[60px] items-center gap-4 border-t border-[var(--p-line)] py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold" title={target}>
                    {target}
                  </p>
                  <p className="pg-muted">
                    {s.subscriber_type === "webhook" ? "Webhook" : "Email"}, since {formatDateTime(s.created_at)}
                  </p>
                </div>
                {removing === s.id ? (
                  <button type="button" onClick={() => remove(s.id)} className="pg-btn pg-btn--danger pg-btn--compact">
                    Remove subscriber
                  </button>
                ) : (
                  <>
                    <StatusText state={s.verified ? "up" : "pending"} label={s.verified ? "Confirmed" : "Not confirmed"} />
                    <button
                      type="button"
                      onClick={() => setRemoving(s.id)}
                      aria-label={`Remove subscriber ${target}`}
                      className="pg-icon-btn"
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

/** Escapes text for a double-quoted HTML attribute. */
function htmlAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Badge snippets and feed addresses of a page. */
export function EmbedDialog({ page: p, onClose }: { page: StatusPageItem | null; onClose: () => void }) {
  return (
    <Dialog
      open={p !== null}
      onClose={onClose}
      title="Badge and feeds"
      description="The live state of the page, for a README, a help centre or your own tools."
      width={680}
    >
      {p && <EmbedFields page={p} />}
    </Dialog>
  );
}

function EmbedFields({ page: p }: { page: StatusPageItem }) {
  // Visitors reach the page on its custom domain once that is verified; the badge and RSS
  // paths are served on every host, and summary.json also has a host-level route.
  const domain = p.custom_domain_verified_at ? p.custom_domain : null;
  const base = domain ? `https://${domain}` : window.location.origin;
  const pageUrl = domain ? `${base}/` : `${base}/status/${p.slug}`;
  const badgeUrl = `${base}/status/${p.slug}/badge.svg`;
  const off = p.password_protected
    ? "They answer 404 while the page has a password."
    : !p.published
      ? "They answer 404 until the page is published."
      : null;
  return (
    <div className="space-y-4">
      {off ? (
        <StatusText state="degraded" label={off} className="!whitespace-normal" />
      ) : (
        <img src={`/status/${p.slug}/badge.svg`} alt={`Status badge of ${p.title}`} className="h-6 w-auto" />
      )}
      <CopyField label="Markdown" value={`[![${p.title.replace(/[[\]]/g, "")}](${badgeUrl})](${pageUrl})`} />
      <CopyField
        label="HTML"
        value={`<a href="${htmlAttr(pageUrl)}"><img src="${htmlAttr(badgeUrl)}" alt="${htmlAttr(p.title)}" /></a>`}
      />
      <CopyField label="Badge image" value={badgeUrl} />
      <CopyField label="JSON summary" value={domain ? `${base}/summary.json` : `${base}/status/${p.slug}/summary.json`} />
      <CopyField label="RSS feed" value={`${base}/status/${p.slug}/rss.xml`} />
    </div>
  );
}
