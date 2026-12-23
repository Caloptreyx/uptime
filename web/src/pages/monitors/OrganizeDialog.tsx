import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../../components/Dialog";
import { type MonitorGroupItem, type MonitorTagItem, api } from "../../lib/api";

/** Tag colours are stored with the tag, so they stay literal values. */
const TAG_SWATCHES = [
  ["#c6f19d", "Lime"],
  ["#7ec8e3", "Sky"],
  ["#f3c969", "Amber"],
  ["#f2726f", "Coral"],
  ["#9aa39a", "Gray"],
] as const;

/** "Parent / Child" for a nested group. */
export function groupPath(g: MonitorGroupItem, groups: MonitorGroupItem[]): string {
  const parent = g.parent_id ? groups.find((p) => p.id === g.parent_id) : undefined;
  return parent ? `${parent.name} / ${g.name}` : g.name;
}

/** Create and delete monitor groups and coloured tags. */
export function OrganizeDialog({
  open,
  onClose,
  groups,
  tags,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  groups: MonitorGroupItem[];
  tags: MonitorTagItem[];
  onChanged: () => void;
}) {
  const [groupName, setGroupName] = useState("");
  const [parent, setParent] = useState("");
  const [tagName, setTagName] = useState("");
  const [tagColor, setTagColor] = useState<string>(TAG_SWATCHES[0][0]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (request: () => Promise<unknown>, fallback: string) => {
    setError(null);
    try {
      await request();
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
      return false;
    }
  };

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    const ok = await run(
      () =>
        api("/api/v1/groups", {
          method: "POST",
          body: JSON.stringify({ name: groupName.trim(), parent_id: parent || null }),
        }),
      "Could not create the group.",
    );
    if (ok) {
      setGroupName("");
      setParent("");
    }
  };

  const createTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagName.trim()) return;
    const ok = await run(
      () =>
        api("/api/v1/tags", {
          method: "POST",
          body: JSON.stringify({ name: tagName.trim().toLowerCase(), color: tagColor }),
        }),
      "Could not create the tag.",
    );
    if (ok) setTagName("");
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        setConfirming(null);
        setError(null);
        onClose();
      }}
      title="Groups and tags"
      description="Groups split the lists into sections. Tags filter them. Move a monitor to a group from its row menu."
      width={820}
    >
      {error && (
        <p role="alert" className="pg-field-error mb-4">
          {error}
        </p>
      )}
      <div className="grid gap-8 md:grid-cols-2">
        <section aria-labelledby="organize-groups" className="min-w-0 space-y-4">
          <h3 id="organize-groups" className="text-[18px]">
            Groups
          </h3>
          <form onSubmit={createGroup} className="space-y-3">
            <div>
              <label htmlFor="new-group-name" className="pg-label">
                Group name
              </label>
              <input
                id="new-group-name"
                type="text"
                required
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Production APIs"
                className="pg-input"
              />
            </div>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="new-group-parent" className="pg-label">
                  Inside
                </label>
                <select
                  id="new-group-parent"
                  value={parent}
                  onChange={(e) => setParent(e.target.value)}
                  className="pg-select"
                >
                  <option value="">Top level</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="pg-btn pg-btn--primary">
                Add group
              </button>
            </div>
          </form>
          {groups.length === 0 ? (
            <p className="pg-muted">No groups yet.</p>
          ) : (
            <ul>
              {groups.map((g) => (
                <li key={g.id} className="flex min-h-[48px] items-center gap-2 border-t border-[var(--p-line)]">
                  <span className="min-w-0 flex-1 truncate font-medium">{groupPath(g, groups)}</span>
                  {confirming === g.id ? (
                    <>
                      <span className="pg-muted text-[14px]">Its monitors stay.</span>
                      <button
                        type="button"
                        className="pg-btn pg-btn--danger pg-btn--compact"
                        onClick={async () => {
                          await run(() => api(`/api/v1/groups/${g.id}`, { method: "DELETE" }), "Could not delete the group.");
                          setConfirming(null);
                        }}
                      >
                        Delete group
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirming(g.id)}
                      aria-label={`Delete group ${g.name}`}
                      className="pg-icon-btn"
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="organize-tags" className="min-w-0 space-y-4">
          <h3 id="organize-tags" className="text-[18px]">
            Tags
          </h3>
          <form onSubmit={createTag} className="space-y-3">
            <div>
              <label htmlFor="new-tag-name" className="pg-label">
                Tag name
              </label>
              <input
                id="new-tag-name"
                type="text"
                required
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                placeholder="tier-1"
                className="pg-input"
              />
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <fieldset>
                <legend className="pg-label">Colour</legend>
                <div className="flex gap-1.5">
                  {TAG_SWATCHES.map(([swatch, name]) => (
                    <button
                      key={swatch}
                      type="button"
                      aria-label={name}
                      aria-pressed={tagColor === swatch}
                      title={name}
                      onClick={() => setTagColor(swatch)}
                      className="h-10 w-10 rounded-full border-4 border-[var(--p-surface)]"
                      style={{
                        backgroundColor: swatch,
                        boxShadow: tagColor === swatch ? "0 0 0 2.5px var(--p-ink)" : undefined,
                      }}
                    />
                  ))}
                </div>
              </fieldset>
              <button type="submit" className="pg-btn pg-btn--primary">
                Save tag
              </button>
            </div>
          </form>
          {tags.length === 0 ? (
            <p className="pg-muted">No tags yet.</p>
          ) : (
            <ul>
              {tags.map((t) => (
                <li key={t.id} className="flex min-h-[48px] items-center gap-3 border-t border-[var(--p-line)]">
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: t.color }} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                  <button
                    type="button"
                    onClick={() => run(() => api(`/api/v1/tags/${t.id}`, { method: "DELETE" }), "Could not delete the tag.")}
                    aria-label={`Delete tag ${t.name}`}
                    className="pg-icon-btn"
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Dialog>
  );
}
