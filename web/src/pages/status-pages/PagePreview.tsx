import { Monitor, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PublicStatusPayload } from "../../lib/api";
import { resolveDataThemeAttr } from "../../lib/status-themes";
import { StatusView } from "../public-status/StatusView";

const DEVICES = { desktop: 1280, phone: 390 } as const;
type Device = keyof typeof DEVICES;

const BLANK = '<!doctype html><html lang="en"><head></head><body></body></html>';

/**
 * The page as visitors will see it, drawn from the unsaved draft. It lives in its own frame, so its
 * media queries answer to the chosen device width and its custom CSS cannot reach the dashboard.
 */
export function PagePreview({ payload }: { payload: PublicStatusPayload }) {
  const [device, setDevice] = useState<Device>(() => (window.innerWidth < 640 ? "phone" : "desktop"));
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const boxRef = useRef<HTMLDivElement>(null);
  const observer = useRef<MutationObserver | null>(null);

  // The dashboard's stylesheets, kept in step: lazy routes add theirs later.
  const onLoad = useCallback((e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const doc = e.currentTarget.contentDocument;
    if (!doc) return;
    const sync = () => {
      doc.head.replaceChildren(
        ...[...document.head.querySelectorAll("style, link[rel='stylesheet']")].map((n) => doc.importNode(n, true)),
      );
    };
    sync();
    observer.current?.disconnect();
    observer.current = new MutationObserver(sync);
    observer.current.observe(document.head, { childList: true });
    setBody(doc.body);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setBox({ width: entry.contentRect.width, height: entry.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const width = DEVICES[device];
  const scale = box.width ? Math.min(1, box.width / width) : 1;
  const theme = resolveDataThemeAttr(payload.theme, document.documentElement.dataset.scheme === "light");

  return (
    <section aria-label="Preview" className="pv">
      <div className="pv__bar">
        <h2 className="text-[18px]">Preview</h2>
        <div className="pg-segmented" role="group" aria-label="Preview width">
          {(
            [
              ["desktop", "Desktop", Monitor],
              ["phone", "Phone", Smartphone],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              className="pg-segmented__item"
              aria-pressed={device === id}
              onClick={() => setDevice(id)}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>
      <div ref={boxRef} className="pv__box">
        <iframe
          title="Status page preview"
          srcDoc={BLANK}
          onLoad={onLoad}
          style={{
            width,
            height: box.height / scale,
            transform: `scale(${scale})`,
            left: Math.max(0, (box.width - width * scale) / 2),
          }}
        />
        {body && createPortal(<StatusView data={payload} theme={theme} preview />, body)}
      </div>
    </section>
  );
}
