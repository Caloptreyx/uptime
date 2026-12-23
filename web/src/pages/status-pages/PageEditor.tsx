import { ExternalLink } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useConfirm } from "../../components/Confirm";
import { StatusText } from "../../components/StatusBadge";
import {
  type MonitorHistoryResponse,
  type PublicStatusPayload,
  type StatusPageItem,
  type StatusPageStructureResponse,
  api,
} from "../../lib/api";
import { useMonitorData } from "../../lib/monitor-data";
import { DomainCheck } from "./DomainCheck";
import { PagePreview } from "./PagePreview";
import { Check, StructureEditor } from "./StructureEditor";
import {
  type DraftSection,
  NEW_PAGE,
  type PageDraft,
  barsByMonitor,
  draftFrom,
  newSection,
  previewPayload,
  sectionsBody,
  sectionsFrom,
  slugify,
} from "./draft";
import { BarStylePicker, LayoutPicker, PalettePicker } from "./pickers";

type Part = "page" | "monitors" | "look" | "preview";

const PARTS: Array<[Part, string]> = [
  ["page", "Page"],
  ["monitors", "Monitors"],
  ["look", "Look"],
];

/** Room for the preview beside the form; below this width it is a tab of its own. */
const WIDE = "(min-width: 1180px)";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Create or edit a status page: three groups of settings, a preview that follows every change, and
 * one button that saves whatever changed.
 */
export function PageEditor({
  page: initial,
  onClose,
  onSaved,
  onCreated,
}: {
  /** Null for a new page. */
  page: StatusPageItem | null;
  onClose: () => void;
  onSaved: (page: StatusPageItem) => void;
  onCreated: (page: StatusPageItem) => void;
}) {
  const { monitors, groups } = useMonitorData();
  const list = useMemo(() => monitors ?? [], [monitors]);
  const [page, setPage] = useState(initial);
  const [part, setPart] = useState<Part>("page");
  const [draft, setDraft] = useState<PageDraft>(() => (initial ? draftFrom(initial) : NEW_PAGE));
  const [savedSections, setSavedSections] = useState<DraftSection[] | null>(initial ? null : []);
  // A new page shows nothing until monitors are picked: it is public as soon as it is created.
  const [sections, setSections] = useState<DraftSection[]>(() => (initial ? [] : [newSection("Services", NEW_PAGE)]));
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<MonitorHistoryResponse | null>(null);
  const [live, setLive] = useState<PublicStatusPayload | null>(null);
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  const [ask, confirmDialog] = useConfirm();
  const navigate = useNavigate();

  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once per opened page (the editor is keyed by it)
  useEffect(() => {
    api<MonitorHistoryResponse>("/api/v1/monitors/history?window=90d")
      .then(setHistory)
      .catch(() => {});
    if (!initial) return;
    api<StatusPageStructureResponse>(`/api/v1/status-pages/${initial.id}/structure`)
      .then((res) => {
        const loaded = sectionsFrom(res);
        setSections(loaded);
        setSavedSections(loaded);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load the sections"));
    api<PublicStatusPayload>(`/api/v1/status-pages/preview/${encodeURIComponent(initial.slug)}`)
      .then(setLive)
      .catch(() => {});
  }, []);

  const touched = () => {
    setSaved(false);
    setError(null);
  };
  const set = (patch: Partial<PageDraft>) => {
    touched();
    setDraft((d) => ({ ...d, ...patch }));
  };
  const changeSections = (next: DraftSection[]) => {
    touched();
    setSections(next);
  };

  const pageDirty = page !== null && (!same(draft, draftFrom(page)) || password !== "" || clearPassword);
  const sectionsDirty = page !== null && savedSections !== null && !same(sections, savedSections);
  const dirty = page === null ? draft.title !== "" || slug !== "" : pageDirty || sectionsDirty;

  const leave = (go: () => void) => {
    if (!dirty) {
      go();
      return;
    }
    ask({
      title: page ? "Discard your changes?" : "Discard this page?",
      body: "What you changed here is not saved yet.",
      action: "Discard changes",
      run: async () => go(),
    });
  };

  // Links elsewhere in the dashboard, and closing the tab, would drop the draft without a word.
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target === "_blank" || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (link.origin !== location.origin || link.hash) return;
      e.preventDefault();
      e.stopPropagation();
      leave(() => navigate(link.pathname + link.search));
    };
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
    };
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    if (!draft.title.trim() || (page === null && !slug)) {
      setPart("page");
      setError(draft.title.trim() ? "Give the page an address." : "Give the page a title.");
      return;
    }
    const badUrl = [["logo", draft.logo_url] as const, ["favicon", draft.favicon_url] as const].find(
      ([, url]) => url.trim() !== "" && !URL.canParse(url.trim()),
    );
    if (badUrl) {
      setPart("look");
      setError(`The ${badUrl[0]} needs a full address, such as https://example.com/${badUrl[0]}.png.`);
      return;
    }
    setBusy(true);
    try {
      if (page === null) {
        const created = await api<StatusPageItem>("/api/v1/status-pages", {
          method: "POST",
          body: JSON.stringify({
            ...draft,
            slug: slug.replace(/^-+|-+$/g, ""),
            description: draft.description.trim() || null,
            custom_domain: draft.custom_domain.trim() || null,
            password: password.trim() || null,
            sections: sectionsBody(sections),
          }),
        });
        onCreated(created);
        return;
      }
      if (sectionsDirty) {
        await api(`/api/v1/status-pages/${page.id}/structure`, {
          method: "PUT",
          body: JSON.stringify({ sections: sectionsBody(sections) }),
        });
        setSavedSections(sections);
      }
      if (pageDirty) {
        const updated = await api<StatusPageItem>(`/api/v1/status-pages/${page.id}`, {
          method: "PATCH",
          body: JSON.stringify({ ...draft, password: password.trim() || null, clear_password: clearPassword }),
        });
        setPage(updated);
        setDraft(draftFrom(updated));
        setPassword("");
        setClearPassword(false);
        onSaved(updated);
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the page");
    } finally {
      setBusy(false);
    }
  };

  const bars = useMemo(() => barsByMonitor(history), [history]);
  const parts: Array<[Part, string]> = wide ? PARTS : [...PARTS, ["preview", "Preview"]];
  const shown = wide && part === "preview" ? "look" : part;
  const payload = useMemo(
    () => previewPayload(slug || "your-page", draft, sections, list, bars, live),
    [slug, draft, sections, list, bars, live],
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="pg-page-title">{page ? page.title : "New status page"}</h1>
          {page && (
            <a href={`/status/${page.slug}`} target="_blank" rel="noreferrer" className="pg-link mt-2">
              /status/{page.slug}
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </div>
        <button type="button" onClick={() => leave(onClose)} className="pg-btn pg-btn--secondary">
          {page ? "Back to all pages" : "Cancel"}
        </button>
      </header>

      <div className="ed">
        <form onSubmit={save} noValidate className="pg-panel ed__form">
          <div className="ed__tabs" role="tablist" aria-label="Page settings">
            {parts.map(([id, label], i) => (
              <button
                key={id}
                id={`ed-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={shown === id}
                aria-controls="ed-part"
                tabIndex={shown === id ? 0 : -1}
                onClick={() => setPart(id)}
                onKeyDown={(e) => {
                  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  const next = parts[(i + step + parts.length) % parts.length][0];
                  setPart(next);
                  document.getElementById(`ed-tab-${next}`)?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div id="ed-part" role="tabpanel" aria-labelledby={`ed-tab-${shown}`} className="ed__part">
            {shown === "page" && (
              <PagePart
                page={page}
                draft={draft}
                set={set}
                slug={slug}
                onTitle={(title) => {
                  set({ title });
                  if (page === null && !slugTouched) setSlug(slugify(title));
                }}
                onSlug={(v) => {
                  touched();
                  setSlugTouched(true);
                  setSlug(v.toLowerCase().replace(/[^a-z0-9-]+/g, "-"));
                }}
                password={password}
                onPassword={(v) => {
                  touched();
                  setPassword(v);
                  if (v) setClearPassword(false);
                }}
                clearPassword={clearPassword}
                onClearPassword={(v) => {
                  touched();
                  setClearPassword(v);
                  if (v) setPassword("");
                }}
                onVerified={(updated) => {
                  setPage(updated);
                  onSaved(updated);
                }}
              />
            )}
            {shown === "monitors" &&
              (savedSections === null ? (
                <div className="pg-skeleton h-64" role="status" aria-label="Loading sections" />
              ) : (
                <StructureEditor
                  sections={sections}
                  onChange={changeSections}
                  monitors={list}
                  groups={groups}
                  draft={draft}
                  onDraft={set}
                />
              ))}
            {shown === "look" && <LookPart draft={draft} set={set} />}
            {shown === "preview" && <PagePreview payload={payload} />}
          </div>

          <div className="ed__save">
            <div className="min-w-0 flex-1" aria-live="polite">
              {error ? (
                <StatusText state="down" label={error} className="!whitespace-normal" />
              ) : page && dirty ? (
                <StatusText state="degraded" label="Not saved yet" />
              ) : saved ? (
                <StatusText state="up" label="Saved" />
              ) : null}
            </div>
            {page && dirty && (
              <button
                type="button"
                className="pg-btn"
                onClick={() => {
                  setDraft(draftFrom(page));
                  setSections(savedSections ?? []);
                  setPassword("");
                  setClearPassword(false);
                  setError(null);
                }}
              >
                Undo all
              </button>
            )}
            <button type="submit" disabled={busy || (page !== null && !dirty)} className="pg-btn pg-btn--primary">
              {busy ? "Saving" : page ? "Save changes" : "Create status page"}
            </button>
          </div>
        </form>
        {wide && <PagePreview payload={payload} />}
      </div>
      {confirmDialog}
    </div>
  );
}

function Text({
  id,
  label,
  hint,
  value,
  onChange,
  mono,
  ...input
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  mono?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "id">) {
  return (
    <div>
      <label htmlFor={id} className="pg-label">
        {label}
      </label>
      <input
        type="text"
        {...input}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={mono ? "pg-input font-mono" : "pg-input"}
      />
      {hint && (
        <p id={`${id}-hint`} className="pg-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function PagePart({
  page,
  draft: d,
  set,
  slug,
  onTitle,
  onSlug,
  password,
  onPassword,
  clearPassword,
  onClearPassword,
  onVerified,
}: {
  page: StatusPageItem | null;
  draft: PageDraft;
  set: (patch: Partial<PageDraft>) => void;
  slug: string;
  onTitle: (v: string) => void;
  onSlug: (v: string) => void;
  password: string;
  onPassword: (v: string) => void;
  clearPassword: boolean;
  onClearPassword: (v: boolean) => void;
  onVerified: (page: StatusPageItem) => void;
}) {
  const savedDomain = page?.custom_domain && d.custom_domain === page.custom_domain ? page.custom_domain : null;
  return (
    <>
      <Text id="sp-title" label="Title" required value={d.title} onChange={onTitle} placeholder="Northwind status" />
      {!page && (
        <Text
          id="sp-slug"
          label="Address"
          required
          maxLength={64}
          mono
          value={slug}
          onChange={onSlug}
          placeholder="northwind"
          hint={`${window.location.host}/status/${slug || "northwind"}. It cannot change later.`}
        />
      )}
      <Text
        id="sp-desc"
        label="Description (optional)"
        value={d.description}
        onChange={(v) => set({ description: v })}
        placeholder="Live availability of our API and dashboard"
      />
      <Text
        id="sp-footer"
        label="Footer text (optional)"
        value={d.footer_text}
        onChange={(v) => set({ footer_text: v })}
        placeholder="Questions? support@northwind.example"
      />

      <fieldset className="ed__group">
        <legend>Who can see it</legend>
        <Check checked={d.published} onChange={(v) => set({ published: v })}>
          Published
        </Check>
        <p className="pg-muted">
          {!d.published
            ? "Visitors get a page-not-found error. Members of this organization can still open it."
            : page?.password_protected && !clearPassword
              ? "Visitors need the password."
              : "Anyone with the link can see it."}
        </p>
        <Text
          id="sp-password"
          label={page?.password_protected ? "New password (optional)" : "Password (optional)"}
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={onPassword}
          hint={page?.password_protected ? "Leave empty to keep the current one." : "At least 4 characters."}
        />
        {page?.password_protected && (
          <Check checked={clearPassword} onChange={onClearPassword}>
            Remove the password
          </Check>
        )}
      </fieldset>

      <fieldset className="ed__group">
        <legend>Your own domain</legend>
        <Text
          id="sp-domain"
          label="Hostname (optional)"
          mono
          value={d.custom_domain}
          onChange={(v) => set({ custom_domain: v.toLowerCase() })}
          placeholder="status.example.com"
          hint="Point a CNAME record for it at your Uptime server. After saving, a DNS record proves that it is yours."
        />
        {page && savedDomain && page.custom_domain_verified_at && (
          <StatusText state="up" label={`${savedDomain} is verified and serves this page`} className="!whitespace-normal" />
        )}
        {page && savedDomain && !page.custom_domain_verified_at && (
          <div className="pg-inset p-4">
            <DomainCheck page={page} onVerified={onVerified} />
          </div>
        )}
      </fieldset>
    </>
  );
}

function LookPart({ draft: d, set }: { draft: PageDraft; set: (patch: Partial<PageDraft>) => void }) {
  const accent = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(d.accent_color.trim()) ? d.accent_color.trim() : null;
  return (
    <>
      <LayoutPicker value={d.layout_theme} palette={d.theme} onChange={(v) => set({ layout_theme: v })} />
      <PalettePicker value={d.theme} layout={d.layout_theme} onChange={(v) => set({ theme: v })} />
      <BarStylePicker value={d.bar_style} onChange={(v) => set({ bar_style: v })} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="sp-days" className="pg-label">
            History
          </label>
          <select
            id="sp-days"
            value={d.bar_days}
            onChange={(e) => set({ bar_days: Number(e.target.value) })}
            className="pg-select"
          >
            {[30, 60, 90].map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="sp-precision" className="pg-label">
            Uptime is written as
          </label>
          <select
            id="sp-precision"
            value={d.uptime_precision}
            onChange={(e) => set({ uptime_precision: Number(e.target.value) })}
            className="pg-select"
          >
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {(99.987654).toFixed(n)}%
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="ed__group">
        <legend>Your brand</legend>
        <div className="flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <Text
              id="sp-accent"
              label="Accent colour (optional)"
              mono
              value={d.accent_color}
              onChange={(v) => set({ accent_color: v })}
              placeholder="#0f5bc4"
            />
          </div>
          <input
            type="color"
            aria-label="Pick the accent colour"
            value={accent && accent.length === 7 ? accent : "#0f5bc4"}
            onChange={(e) => set({ accent_color: e.target.value })}
            className="ed__swatch"
          />
        </div>
        <Text
          id="sp-logo"
          label="Logo URL (optional)"
          type="url"
          value={d.logo_url}
          onChange={(v) => set({ logo_url: v })}
          placeholder="https://example.com/logo.svg"
        />
        <Text
          id="sp-favicon"
          label="Favicon URL (optional)"
          type="url"
          value={d.favicon_url}
          onChange={(v) => set({ favicon_url: v })}
          placeholder="https://example.com/favicon.png"
        />
        <div>
          <label htmlFor="sp-css" className="pg-label">
            Custom CSS (optional)
          </label>
          <textarea
            id="sp-css"
            rows={4}
            value={d.custom_css}
            onChange={(e) => set({ custom_css: e.target.value })}
            placeholder=".ps-title { text-transform: uppercase; }"
            className="pg-textarea font-mono"
          />
        </div>
        <Check checked={d.hide_powered_by} onChange={(v) => set({ hide_powered_by: v })}>
          Hide “Powered by Uptime”
        </Check>
      </fieldset>
    </>
  );
}
