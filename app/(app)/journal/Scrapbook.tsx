"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { addElementAction, deleteElementAction, deleteMealAction, updateElementAction } from "../actions";
import { Book } from "@/components/journal/Book";
import { MealPhoto } from "@/components/journal/MealPhoto";

type Kind = "photo" | "sticker" | "tape" | "text" | "doodle" | "meal_card" | "mood" | "habit";

export type Element = {
  id: string;
  kind: Kind;
  /** x and w are percentages of the page width; y is pixels from the top. */
  x: number;
  y: number;
  w: number;
  h?: number | null;
  rot: number;
  z: number;
  text?: string | null;
  data?: Record<string, unknown>;
  photo_path?: string | null;
  meal_id?: string | null;
};

/** The sticker sheet, cut into `public/stickers/`. The name is what an element stores. */
const STICKERS = [
  "ketchup", "mayo", "soy-sauce",
  "berry-good", "fresh", "good-menu",
  "dailybite",
  "star-blue", "star-green", "star-pink",
  "flower-blue", "flower-yellow", "flower-pink"
] as const;
const STICKER_LABEL: Record<string, string> = {
  ketchup: "Ketchup", mayo: "Mayo", "soy-sauce": "Soy sauce",
  "berry-good": "Berry Good", fresh: "Fresh", "good-menu": "Good menu",
  dailybite: "DailyBite", "star-blue": "Blue star", "star-green": "Green star",
  "star-pink": "Pink star", "flower-blue": "Blue flower", "flower-yellow": "Yellow flower",
  "flower-pink": "Pink flower"
};
const isSticker = (t: string | null | undefined): t is string => !!t && (STICKERS as readonly string[]).includes(t);
/** Post-it papers and the pin that holds each one up. */
const POSTITS: { paper: string; pin: string; label: string }[] = [
  { paper: "#FFD84A", pin: "#C9960B", label: "Yellow" },
  { paper: "#FF9DC0", pin: "#E0417F", label: "Pink" },
  { paper: "#BFA6F5", pin: "#6C4BC4", label: "Lilac" },
  { paper: "#A8E6CF", pin: "#2C8F6B", label: "Mint" }
];
/** A post-it is a text element carrying its paper colour — no new kind, so no migration. */
const isPostit = (el: Element) => el.kind === "text" && !!el.data?.postit;

export type Meal = {
  id: string;
  slot: string;
  name: string;
  notes?: string | null;
  place?: string | null;
  kcal?: number | null;
  status: string;
  photo_path?: string | null;
};

const clampX = (v: number) => Math.min(96, Math.max(0, v));
const clampY = (v: number) => Math.max(0, v);

/**
 * The scrapbook page (docs/PLAN.md Phase 4, design/wireframes/D05-Journal).
 *
 * Stickers, tape, text, mood stamps and doodles on the day page, dragged, resized and
 * rotated with pointer events. Stored in `journal_elements` with x and w as percentages
 * of the page width and y in pixels, so a page made on a laptop still reads on a phone.
 * Edits save 500 ms after you stop moving things.
 */
export function Scrapbook({
  date,
  initial,
  photoUrls,
  meals,
  title
}: {
  date: string;
  initial: Element[];
  photoUrls: Record<string, string>;
  meals: Meal[];
  title?: string | null;
}) {
  const [els, setEls] = useState<Element[]>(initial);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState("");
  // Signed URLs for photos added in this session, on top of the ones the page sent.
  const [urls, setUrls] = useState<Record<string, string>>(photoUrls);
  const [, start] = useTransition();

  const pageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: string;
    mode: "move" | "resize" | "rotate";
    dx: number;
    dy: number;
    /** rotation: the element's centre in client pixels, and the angle already "used up" at grab time */
    cx: number;
    cy: number;
    a0: number;
    /** the element's own size in pixels, so dragging can stop at the edge of the page */
    ew: number;
    eh: number;
    /** the binding down the middle, in page pixels, or null on a phone where there is none */
    gl: number | null;
    gr: number;
    /** a tilted element's painted box is wider than the box it is positioned by */
    offX: number;
    offY: number;
  } | null>(null);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => clearTimeout(t));
  }, []);


  const mealById = new Map(meals.map((m) => [m.id, m]));

  /**
   * A meal appears on the page as a `meal_card` element, which is what gives it a
   * position of its own. Any meal that has not been placed yet gets a card the first
   * time the page is opened, laid out down the left-hand page.
   *
   * The ref is load-bearing: effects run twice in development, and `addEl` is async, so
   * without it the second pass sees the same empty `els` and files a second card for
   * every meal. Any duplicate already saved is cleared out here too.
   */
  const placing = useRef<Set<string>>(new Set());
  useEffect(() => {
    const cards = els.filter((e) => e.kind === "meal_card");
    const seen = new Set<string>();
    const extra: Element[] = [];
    for (const c of cards) {
      if (!c.meal_id) continue;
      if (seen.has(c.meal_id)) extra.push(c);
      else seen.add(c.meal_id);
    }
    if (extra.length) {
      const ids = new Set(extra.map((e) => e.id));
      setEls((l) => l.filter((e) => !ids.has(e.id)));
      start(async () => { for (const e of extra) await deleteElementAction(e.id); });
      return;
    }

    const missing = meals.filter((m) => !seen.has(m.id) && !placing.current.has(m.id));
    if (!missing.length) return;
    let row = seen.size;
    for (const m of missing) {
      placing.current.add(m.id);
      const i = row++;
      void addEl("meal_card", {
        meal_id: m.id,
        x: 5 + (i % 2) * 4,
        y: 30 + i * 330,
        w: 26,
        rot: i % 2 ? 1.6 : -1.8
      });
    }
    // meals and els are both read fresh above; watching els would loop on every drag
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meals, els.length]);

  /** Debounced per element, so dragging one thing doesn't rewrite the others. */
  const persist = useCallback((el: Element) => {
    const map = timers.current;
    const existing = map.get(el.id);
    if (existing) clearTimeout(existing);
    map.set(
      el.id,
      setTimeout(() => {
        start(async () => {
          try {
            await updateElementAction(el.id, {
              x: Math.round(el.x * 10) / 10,
              y: Math.round(el.y),
              w: Math.round(el.w * 10) / 10,
              rot: Math.round(el.rot),
              z: el.z,
              text: el.text ?? null,
              data: el.data ?? {}
            });
            setStatus("Saved");
            setTimeout(() => setStatus(""), 1200);
          } catch {
            setStatus("Could not save");
          }
        });
      }, 500)
    );
  }, []);

  const patch = (id: string, p: Partial<Element>) => {
    setEls((list) => {
      const next = list.map((e) => (e.id === id ? { ...e, ...p } : e));
      const changed = next.find((e) => e.id === id);
      if (changed) persist(changed);
      return next;
    });
  };

  async function addEl(kind: Kind, extra: Partial<Element> = {}) {
    const base = {
      kind,
      x: 12 + Math.random() * 50,
      y: 40 + Math.random() * 240,
      w: kind === "text" ? 34 : 14,
      rot: Math.round(Math.random() * 12 - 6),
      z: els.length,
      data: {},
      ...extra
    };
    try {
      const created = (await addElementAction(date, base)) as Element;
      setEls((l) => [...l, { ...base, ...created } as Element]);
      setSelected(created.id);
    } catch {
      setStatus("Could not add that");
    }
  }

  function remove(id: string) {
    setEls((l) => l.filter((e) => e.id !== id));
    setSelected(null);
    start(async () => { await deleteElementAction(id); });
  }

  // ---- pointer handling on the page ----
  function pagePos(e: React.PointerEvent) {
    const box = pageRef.current?.getBoundingClientRect();
    if (!box) return null;
    return { xPct: ((e.clientX - box.left) / box.width) * 100, yPx: e.clientY - box.top, box };
  }

  function onElementDown(e: React.PointerEvent, el: Element, mode: "move" | "resize" | "rotate") {
    // Everything on the page can be picked up at any time.
    e.stopPropagation();
    const pos = pagePos(e);
    if (!pos) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setSelected(el.id);

    // Turning has to be measured in real pixels around the element's own centre, and
    // against the angle it was grabbed at — otherwise it snaps to the pointer and jitters.
    let cx = 0;
    let cy = 0;
    let a0 = 0;
    const box = (e.currentTarget as HTMLElement).closest(".scrap-el")?.getBoundingClientRect();
    if (mode === "rotate" && box) {
      cx = box.left + box.width / 2;
      cy = box.top + box.height / 2;
      a0 = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI - el.rot;
    }
    // The rings and the spine run down the fold. Nothing should be laid across them,
    // so the band they occupy is measured from the page itself — which also means
    // the rule disappears on a phone, where the book is one page and has no fold.
    const gutter = pageRef.current?.closest(".book-spread")?.querySelector(".book-gutter");
    const g = gutter?.getBoundingClientRect();
    const hasGutter = !!g && g.width > 0;

    drag.current = {
      id: el.id, mode, dx: pos.xPct - el.x, dy: pos.yPx - el.y, cx, cy, a0,
      ew: box?.width ?? 0, eh: box?.height ?? 0,
      gl: hasGutter ? g!.left - pos.box.left : null,
      gr: hasGutter ? g!.right - pos.box.left : 0,
      offX: box ? box.left - pos.box.left - (el.x / 100) * pos.box.width : 0,
      offY: box ? box.top - pos.box.top - el.y : 0
    };
  }

  function onPageMove(e: React.PointerEvent) {
    const pos = pagePos(e);
    if (!pos) return;

    const d = drag.current;
    if (!d) return;
    e.preventDefault();
    const el = els.find((x) => x.id === d.id);
    if (!el) return;

    if (d.mode === "move") {
      // Stop at the paper. The page is the whole spread, and an element is placed by
      // its top-left corner, so the limit is the page less the element's own size —
      // otherwise a polaroid dragged downwards hangs off the bottom of the book.
      // Everything below is reckoned on the painted box, which for a tilted element
      // is wider and taller than the box it is positioned by; offX/offY bridge the two.
      const W = pos.box.width;
      let seenX = ((pos.xPct - d.dx) / 100) * W + d.offX;   // where the painted left edge wants to be
      let seenY = pos.yPx - d.dy + d.offY;

      seenX = Math.min(Math.max(0, seenX), Math.max(0, W - d.ew));
      seenY = Math.min(Math.max(0, seenY), Math.max(0, pos.box.height - d.eh));

      // Keep it off the binding: an element belongs to one page or the other, and it
      // goes to whichever side it is mostly on.
      if (d.gl !== null && d.ew > 0 && seenX < d.gr && seenX + d.ew > d.gl) {
        const toLeftPage = seenX + d.ew / 2 < (d.gl + d.gr) / 2;
        const placed = toLeftPage ? d.gl - d.ew : d.gr;
        seenX = Math.min(Math.max(0, placed), Math.max(0, W - d.ew));
      }

      patch(el.id, { x: clampX(((seenX - d.offX) / W) * 100), y: Math.max(0, seenY - d.offY) });
    } else if (d.mode === "resize") {
      // and it cannot be widened off the right-hand edge, or across the binding
      let max = Math.min(90, 100 - el.x);
      if (d.gl !== null) {
        const leftPct = (d.gl / pos.box.width) * 100;
        if (el.x < leftPct) max = Math.min(max, leftPct - el.x);
      }
      patch(el.id, { w: Math.min(max, Math.max(6, pos.xPct - el.x)) });
    } else {
      if (!d.cx && !d.cy) return;
      let deg = (Math.atan2(e.clientY - d.cy, e.clientX - d.cx) * 180) / Math.PI - d.a0;
      deg = (((deg + 180) % 360) + 360) % 360 - 180;       // keep it in -180..180
      if (Math.abs(deg) < 3) deg = 0;                       // a light snap back to straight
      patch(el.id, { rot: Math.round(deg) });
    }
  }

  function onPageDown() {
    setSelected(null);
  }

  function onPageUp() {
    drag.current = null;
  }

  const sel = els.find((e) => e.id === selected) ?? null;

  return (
    <div className="scrapbook">
      {editing && (
      <section className="card elements-tray" aria-label="Add to the page">
        <div className="head">
          <h2 className="h2" style={{ flex: 1 }}>Add to the page</h2>
          <button className="btn sm" onClick={() => { setEditing(false); setSelected(null); }}>Close</button>
        </div>
        <div className="scrap-toolbar">
          <button className="btn sm" onClick={() => void addEl("text", { text: "", w: 30 })}>Text box</button>
          <span className="scrap-sep" aria-hidden="true" />
          {POSTITS.map((n) => (
            <button
              key={n.paper}
              className="postit-pick"
              style={{ background: n.paper }}
              onClick={() => void addEl("text", { text: "", w: 42, data: { postit: true, paper: n.paper, pin: n.pin } })}
              aria-label={`Add a ${n.label.toLowerCase()} post-it`}
              title={`${n.label} post-it`}
            />
          ))}
          <span className="scrap-sep" aria-hidden="true" />
          {STICKERS.map((st) => (
            <button
              key={st}
              className="sticker-pick"
              onClick={() => void addEl("sticker", { text: st, w: st === "dailybite" || st === "fresh" ? 22 : 14 })}
              aria-label={`Add the ${STICKER_LABEL[st].toLowerCase()} sticker`}
              title={STICKER_LABEL[st]}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/stickers/${st}.png`} alt="" draggable={false} />
            </button>
          ))}
          <span className="muted" role="status" style={{ fontSize: 12 }}>{status}</span>
        </div>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          Drag anything on the page to move it, the corner to resize, the top dot to turn it, × to remove.
        </p>
      </section>
      )}

      <Book>
        <div className={`journal-sheet ${editing ? "is-editing" : ""}`}>
          <div className="journal-canvas">
      <div
        ref={pageRef}
        className={`scrap-page ${editing ? "is-editing" : ""}`}
        onPointerDown={onPageDown}
        onPointerMove={onPageMove}
        onPointerUp={onPageUp}
        onPointerCancel={onPageUp}
      >
        {els.length === 0 && !editing && (
          <p className="scrap-empty">Nothing on today&apos;s page yet — press Edit Journal.</p>
        )}

        {els.filter((el) => el.kind !== "tape" && el.kind !== "mood" && el.kind !== "doodle").map((el) => {
          // Polaroids are what you stick things ON. Whatever their own z says, a
          // sticker, a post-it or a line of writing sits on top of the photo.
          const layer = el.kind === "meal_card" ? el.z : 1000 + el.z;
          const isSel = el.id === selected;
          const url = el.photo_path ? urls[el.photo_path] : null;
          const note = isPostit(el);
          return (
            <div
              key={el.id}
              className={`scrap-el scrap-${el.kind} ${note ? "scrap-postit" : ""} ${isSel ? "is-selected" : ""}`}
              style={{
                left: `${el.x}%`,
                top: `${el.y}px`,
                width: `${el.w}%`,
                transform: `rotate(${el.rot}deg)`,
                zIndex: layer,
                background: note ? ((el.data?.paper as string) ?? POSTITS[0].paper) : undefined,
                cursor: "grab"
              }}
              onPointerDown={(e) => onElementDown(e, el, "move")}
            >
              {el.kind === "meal_card" ? (
                (() => {
                  const m = el.meal_id ? mealById.get(el.meal_id) : undefined;
                  if (!m) return <span className="muted">Meal removed</span>;
                  return (
                    <div className="polaroid">
                      <MealPhoto mealId={m.id} src={m.photo_path ? urls[m.photo_path] : null} alt={m.name} />
                      <p className="polaroid-caption">{m.notes?.trim() || m.name}</p>
                      <p className="polaroid-meta">
                        {[m.slot, m.place, `${m.kcal ?? "?"} kcal`].filter(Boolean).join(" \u00b7 ")}
                      </p>
                    </div>
                  );
                })()
              ) : null}
              {note && <span className="postit-pin" style={{ background: (el.data?.pin as string) ?? POSTITS[0].pin }} aria-hidden="true" />}
              {note ? (
                <textarea
                  className="postit-text"
                  value={el.text ?? ""}
                  placeholder={editing ? "Write a note…" : ""}
                  readOnly={!editing}
                  onChange={(e) => patch(el.id, { text: e.target.value })}
                  onPointerDown={(e) => { if (editing) e.stopPropagation(); }}
                  aria-label="Post-it note"
                />
              ) : el.kind === "doodle" ? (
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="scrap-doodle">
                  <path d={(el.data?.path as string) ?? ""} fill="none" stroke="var(--ink)" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              ) : el.kind === "photo" && url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt={el.text ?? "Journal photo"} />
              ) : el.kind === "text" ? (
                <textarea
                  className="scrap-input"
                  value={el.text ?? ""}
                  placeholder="Write here…"
                  onChange={(e) => patch(el.id, { text: e.target.value })}
                  onPointerDown={(e) => { if (isSel) e.stopPropagation(); }}
                  aria-label="Text box"
                />
              ) : el.kind === "meal_card" ? null : el.kind === "sticker" && isSticker(el.text) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="sticker-art" src={`/stickers/${el.text}.png`} alt="" draggable={false} />
              ) : (
                <span>{el.text}</span>
              )}

              {isSel && (
                <>
                  <button className="scrap-handle resize" onPointerDown={(e) => onElementDown(e, el, "resize")} aria-label="Resize" />
                  <button className="scrap-handle rotate" onPointerDown={(e) => onElementDown(e, el, "rotate")} aria-label="Rotate" />
                  <button
                    className="scrap-handle del"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      if (el.kind === "meal_card" && el.meal_id) {
                        const m = mealById.get(el.meal_id);
                        if (!confirm(`Delete ${m?.name ?? "this meal"}?`)) return;
                        const mealId = el.meal_id;
                        remove(el.id);
                        start(async () => { await deleteMealAction(mealId); });
                        return;
                      }
                      remove(el.id);
                    }}
                    aria-label={el.kind === "meal_card" ? "Delete meal" : "Delete"}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          );
        })}

      </div>

          </div>
        </div>
      </Book>

      <div className="book-actions one">
        <button className="btn pri" onClick={() => { setEditing(!editing); setSelected(null); }} aria-pressed={editing}>
          {editing ? "Done editing" : "Edit Journal"}
        </button>
      </div>

      {sel?.kind === "photo" && meals.length > 0 && (
        <label className="field" style={{ maxWidth: 360 }}>
          Which meal is this?
          <select
            className="input"
            value={sel.meal_id ?? ""}
            onChange={(e) => {
              const meal_id = e.target.value || null;
              setEls((l) => l.map((x) => (x.id === sel.id ? { ...x, meal_id } : x)));
              start(async () => { await updateElementAction(sel.id, { meal_id }); });
            }}
          >
            <option value="">Not linked</option>
            {meals.map((m) => (
              <option key={m.id} value={m.id}>{m.slot}: {m.name}</option>
            ))}
          </select>
        </label>
      )}

      {sel && (
        <p className="muted" style={{ fontSize: 12 }}>
          {sel.kind} selected — drag to move, corner to resize, top dot to rotate, × to delete.
        </p>
      )}
    </div>
  );
}

/** Points are [x%, yOffsetPx]; the doodle SVG uses a 0–100 box in both directions. */
function toPath(points: [number, number][]): string {
  if (!points.length) return "";
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
}
