import { Code, Lock, Mail, MoreHorizontal, Pencil, ShieldQuestion, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useConfirm } from "../components/Confirm";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/PageHeader";
import { StatusText } from "../components/StatusBadge";
import { type StatusPageItem, type SubscriberItem, api } from "../lib/api";
import { plural } from "../lib/format";
import { DomainCheck } from "./status-pages/DomainCheck";
import { EmbedDialog, SubscribersDialog } from "./status-pages/PageDialogs";
import { PageEditor } from "./status-pages/PageEditor";
import { PageThumb, layoutMeta, paletteMeta } from "./status-pages/pickers";
import "../styles/status-pages.css";

/** Public status pages: a plate per page, and the editor (`?page=<id>`, `?page=new`). */
export function StatusPagesPage() {
  const { hash } = useLocation();
  const [params, setParams] = useSearchParams();
  const editing = params.get("page");
  const [pages, setPages] = useState<StatusPageItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [subscribers, setSubscribers] = useState<Record<string, number>>({});
  const [subscribersOf, setSubscribersOf] = useState<StatusPageItem | null>(null);
  const [embedOf, setEmbedOf] = useState<StatusPageItem | null>(null);
  const [verifying, setVerifying] = useState<StatusPageItem | null>(null);
  const [ask, confirmDialog] = useConfirm();

  const load = useCallback(() => {
    api<StatusPageItem[]>("/api/v1/status-pages")
      .then((list) => {
        setPages(list);
        setError(null);
        // Subscriber counts per page; a page whose list fails just shows no count.
        Promise.allSettled(list.map((p) => api<SubscriberItem[]>(`/api/v1/status-pages/${p.id}/subscribers`))).then(
          (results) => {
            const counts: Record<string, number> = {};
            results.forEach((r, i) => {
              if (r.status === "fulfilled") counts[list[i].id] = r.value.length;
            });
            setSubscribers(counts);
          },
        );
      })
      .catch((err: unknown) => {
        setPages((prev) => prev ?? []);
        setError(err instanceof Error ? err.message : "Could not load the status pages");
      });
  }, []);
  useEffect(load, [load]);

  // The address maintenance had before it got a page of its own.
  if (hash === "#maintenance") return <Navigate to="/maintenance" replace />;

  const edit = (id: string | null) => setParams(id ? { page: id } : {});
  const replace = (updated: StatusPageItem) =>
    setPages((prev) => prev?.map((p) => (p.id === updated.id ? updated : p)) ?? prev);

  const current = pages?.find((p) => p.id === editing) ?? null;
  if (editing && pages !== null && (editing === "new" || current)) {
    return (
      <PageEditor
        key={editing}
        page={editing === "new" ? null : current}
        onClose={() => edit(null)}
        onSaved={replace}
        onCreated={(created) => {
          setNotice(`${created.title} is at /status/${created.slug}.`);
          edit(null);
          load();
        }}
      />
    );
  }

  const create = (
    <button type="button" onClick={() => edit("new")} className="pg-btn pg-btn--primary">
      New status page
    </button>
  );

  return (
    <div className="space-y-7">
      <PageHeader
        title="Status pages"
        description="Public pages that tell your visitors what works, on this server's address or your own domain."
        actions={pages !== null && pages.length > 0 && create}
      />
      {notice && <Notice onDismiss={() => setNotice(null)}>{notice}</Notice>}
      {error && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {error}
        </Notice>
      )}

      {pages === null ? (
        <div className="sp-grid" role="status" aria-label="Loading status pages">
          {[0, 1, 2].map((i) => (
            <div key={i} className="pg-skeleton h-96" />
          ))}
        </div>
      ) : pages.length === 0 ? (
        !error && (
          <div className="pg-panel">
            <EmptyState title="No status page yet" action={create}>
              Pick the monitors to show, a layout and a palette. It is live at its own address as soon as you create it.
            </EmptyState>
          </div>
        )
      ) : (
        <ul className="sp-grid">
          {pages.map((p) => {
            const path = `/status/${p.slug}`;
            const count = subscribers[p.id];
            const unverified = p.custom_domain !== null && p.custom_domain_verified_at === null;
            return (
              <li key={p.id} className="pg-panel sp-page">
                <Link to={path} aria-hidden="true" tabIndex={-1} className="sp-page__thumb">
                  <PageThumb layout={p.layout_theme} palette={p.theme} />
                </Link>
                <div className="flex flex-1 flex-col p-5">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-[21px] leading-tight [overflow-wrap:anywhere]">{p.title}</h2>
                    <StatusText
                      state={p.published ? "up" : "pending"}
                      label={p.published ? "Published" : "Draft"}
                      className="mt-0.5"
                    />
                  </div>
                  <ul className="mt-2 space-y-1">
                    <li>
                      {p.custom_domain && !unverified ? (
                        <a href={`https://${p.custom_domain}/`} target="_blank" rel="noreferrer" className="pg-link break-all">
                          {p.custom_domain}
                        </a>
                      ) : (
                        <Link to={path} className="pg-link break-all">
                          {path}
                        </Link>
                      )}
                    </li>
                    {unverified && (
                      <li>
                        <button type="button" onClick={() => setVerifying(p)} className="pg-link text-left">
                          <ShieldQuestion className="h-4 w-4 shrink-0 text-[var(--st-warn)]" aria-hidden="true" />
                          Verify {p.custom_domain}
                        </button>
                      </li>
                    )}
                    <li className="pg-muted">
                      {layoutMeta(p.layout_theme).label} in {paletteMeta(p.theme).label}, {p.bar_days ?? 90} days
                    </li>
                    {(p.password_protected || count !== undefined) && (
                      <li className="pg-muted flex flex-wrap items-center gap-x-4">
                        {p.password_protected && (
                          <span className="inline-flex items-center gap-1.5">
                            <Lock className="h-4 w-4" aria-hidden="true" />
                            Password
                          </span>
                        )}
                        {count !== undefined && <span className="pg-num">{plural(count, "subscriber")}</span>}
                      </li>
                    )}
                  </ul>
                  <div className="mt-auto flex items-center gap-2 pt-5">
                    <button
                      type="button"
                      onClick={() => edit(p.id)}
                      className="pg-btn pg-btn--secondary flex-1"
                      aria-label={`Edit ${p.title}`}
                    >
                      Edit
                    </button>
                    <Link
                      to={path}
                      className="pg-btn pg-btn--secondary flex-1"
                      aria-label={p.published ? `Open ${p.title}` : `Preview ${p.title}`}
                    >
                      {p.published ? "Open" : "Preview"}
                    </Link>
                    <Menu
                      label={`More actions for ${p.title}`}
                      triggerLabel={`More actions for ${p.title}`}
                      triggerClassName="pg-icon-btn"
                      align="end"
                      items={[
                        { label: "Edit page", icon: Pencil, onSelect: () => edit(p.id) },
                        { label: "Badge and feeds", icon: Code, onSelect: () => setEmbedOf(p) },
                        {
                          label: "Subscribers",
                          icon: Mail,
                          hint: count !== undefined ? String(count) : undefined,
                          onSelect: () => setSubscribersOf(p),
                        },
                        { separator: true },
                        {
                          label: "Delete status page",
                          icon: Trash2,
                          danger: true,
                          onSelect: () =>
                            ask({
                              title: `Delete ${p.title}?`,
                              body: `${path} stops working for visitors, and its subscribers are removed. This cannot be undone.`,
                              action: "Delete status page",
                              run: async () => {
                                await api(`/api/v1/status-pages/${p.id}`, { method: "DELETE" });
                                load();
                              },
                            }),
                        },
                      ]}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Menu>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <SubscribersDialog
        page={subscribersOf}
        onClose={() => setSubscribersOf(null)}
        onCount={(id, n) => setSubscribers((prev) => ({ ...prev, [id]: n }))}
      />
      <EmbedDialog page={embedOf} onClose={() => setEmbedOf(null)} />
      <Dialog open={verifying !== null} onClose={() => setVerifying(null)} title={`Verify ${verifying?.custom_domain ?? ""}`} width={620}>
        {verifying && (
          <DomainCheck
            page={verifying}
            onVerified={(updated) => {
              replace(updated);
              setVerifying(null);
              setNotice(`${updated.custom_domain} is verified and serves ${updated.title}.`);
            }}
          />
        )}
      </Dialog>
      {confirmDialog}
    </div>
  );
}
