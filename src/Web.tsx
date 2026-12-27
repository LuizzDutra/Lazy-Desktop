import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { webUrl } from "./layout";
import { browserSession, type Placement } from "./browserSession";
import "./web.css";

let queue = Promise.resolve();
function sync(
  id: string,
  placement: Placement | null,
  error: (value: string) => void,
) {
  queue = queue.then(async () => {
    try {
      await invoke("web_sync", { id, placement });
      error("");
    } catch (e) {
      error(String(e));
    }
  });
}
// Placement is scheduled by the child layout effect. Wait for its IPC before
// focusing a WebView that may still be hidden from the previous mode.
export function restorePageFocus(id: string, current: () => boolean) {
  let cancelled = false;
  const frame = requestAnimationFrame(() => {
    queue = queue.then(async () => {
      if (!cancelled && current()) {
        await invoke("web_focus", { id }).catch(console.error);
      }
    });
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  };
}
function geometry(slot: HTMLElement) {
  const area = slot.getBoundingClientRect();
  if (
    !area.width ||
    !area.height ||
    area.right <= 0 ||
    area.bottom <= 0 ||
    area.left >= innerWidth ||
    area.top >= innerHeight
  )
    return [];
  const boxes = [[area.x, area.y, area.width, area.height]];
  const card = slot.closest("article")!;
  const covers = Array.from(
    document.querySelectorAll("nav, main > form, aside"),
  );
  for (let el = card.nextElementSibling; el; el = el.nextElementSibling)
    covers.push(el);
  for (const el of covers) {
    const r = el.getBoundingClientRect();
    if (
      r.right > area.left &&
      r.left < area.right &&
      r.bottom > area.top &&
      r.top < area.bottom
    )
      boxes.push([r.x, r.y, r.width, r.height]);
  }
  return boxes;
}

export function Web({
  id,
  zoom,
  visible,
  address,
  interactive,
  onChange,
}: {
  id: string;
  zoom: number;
  visible: boolean;
  address: string;
  interactive: boolean;
  onChange: (url: string) => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(address);
  const [invalid, setInvalid] = useState(false);
  const [{ src }, request] = useState(() => ({ src: webUrl(address) }));
  const [canBack, setCanBack] = useState(false);
  const [session] = useState(() =>
    browserSession(src, (placement) => {
      if (!placement) {
        setCanBack(false);
        setTitle("");
      }
      sync(id, placement, setError);
    }),
  );
  const dirty = useRef(false);
  const save = useRef(onChange);
  save.current = onChange;
  useEffect(() => {
    const win = getCurrentWindow();
    const subs = [
      win.listen<string>(`page-title-${id}`, (e) => setTitle(e.payload)),
      win.listen<boolean>(`page-back-${id}`, (e) => setCanBack(e.payload)),
      win.listen<string>(`page-url-${id}`, ({ payload }) => {
        const url = webUrl(payload);
        if (!url) return;
        session.confirm(url);
        if (!dirty.current) setDraft(url);
        save.current(url);
      }),
    ];
    return () => {
      subs.forEach((sub) => sub.then((off) => off()));
      session.close();
    };
  }, [id, session]);
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !src) return;
    if (!visible) {
      session.place(zoom, []);
      return;
    }
    const update = () => session.place(zoom, geometry(node));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  });
  function open(value: string) {
    const url = webUrl(value);
    setInvalid(!url);
    if (!interactive || !url) return;
    setTitle("");
    setDraft(url);
    dirty.current = false;
    session.open(url);
    request({ src: url });
  }
  return (
    <div className="web" inert={!interactive}>
      <div className="web-bar">
        {src && (
          <button
            title="Back"
            aria-label="Back"
            disabled={!canBack}
            onClick={() => {
              dirty.current = false;
              setInvalid(false);
              void invoke("web_back", { id }).catch((e) => setError(String(e)));
            }}
          >
            ←
          </button>
        )}
        <input
          aria-label="Current URL"
          placeholder="Enter an HTTPS or file:/// URL"
          spellCheck={false}
          value={draft}
          onChange={(e) => {
            dirty.current = true;
            setDraft(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") open(draft);
          }}
        />
        <button className="primary" onClick={() => open(draft)}>
          Go
        </button>
        {src && (
          <button title="Reload" onClick={() => open(address || src)}>
            ↺
          </button>
        )}
      </div>
      {invalid && (
        <small role="alert">Use HTTPS without credentials or a local URL like file:///C:/docs/index.html.</small>
      )}
      {src ? (
        <>
          <div ref={slot} className="web-slot">
            {error || "Opening WebView2…"}
          </div>
          <small title={error || title} role={error ? "alert" : undefined}>
            {error ? (
              <>
                <button onClick={() => open(address || src)}>Retry</button>
                {error}
              </>
            ) : title}
          </small>
        </>
      ) : (
        <div className="web-start">
          <strong>
            {interactive
              ? "Open a reference"
              : "Switch to Interactive to open a page"}
          </strong>
          <div className="web-bar">
            <button
              onClick={() =>
                open("https://www.poe2wiki.net/wiki/Path_of_Exile_2_Wiki")
              }
            >
              PoE 2 Wiki
            </button>
            <button
              onClick={() => open("https://terraria.wiki.gg/wiki/Crafting")}
            >
              Terraria Wiki
            </button>
            <button onClick={() => open("https://docs.python.org/3/library/")}>
              Python docs
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
