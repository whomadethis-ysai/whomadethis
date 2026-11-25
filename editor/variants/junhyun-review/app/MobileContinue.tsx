"use client";

import { Button as AstryxButton } from "@astryxdesign/core/Button";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Button, useCowriteEditor } from "@whomade/editor-sdk";

type EditorFlow = ReturnType<typeof useCowriteEditor>;

/** Quiet time after viewport, layout or text movement before the button is shown again. */
const SETTLE_MS = 180;

export function visibleViewport() {
  const v = window.visualViewport;
  const top = v?.offsetTop ?? 0;
  let bottom = top + (v?.height ?? window.innerHeight);
  // A visible fixed submit bar must remain usable below the overlay.
  const footer = document.querySelector(".mt-bar")?.getBoundingClientRect();
  if (footer && footer.top >= top && footer.top < bottom) bottom = footer.top;
  return { left: v?.offsetLeft ?? 0, top,
    width: v?.width ?? window.innerWidth, height: Math.max(0, bottom - top) };
}

/** An overlay outside the document; never dispatches a selection or document transaction. */
export function MobileContinue({ cw, button }: { cw: EditorFlow; button: Button | null }) {
  const ref = useRef<HTMLButtonElement>(null);
  const latest = useRef({ cw, button });
  latest.current = { cw, button };
  const composing = useRef(false);
  const inFlight = useRef(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const editor = cw.editor;
  const allowed = !!button && cw.load.status === "ready" && cw.ai.status === "idle" &&
    !cw.aiBlocked && !cw.submitting && (cw.sync.state === "synced" || cw.sync.state === "pending");

  useEffect(() => {
    if (!editor) return;
    let frame = 0, mountFrame = 0, settleTimer: ReturnType<typeof setTimeout> | undefined;
    // Last committed position and the side of the caret it uses. The side is kept while it still
    // fits, so viewport-only changes (iOS keyboard animation, scroll settling) cannot flip it.
    let shown: { left: number; top: number } | null = null;
    let side: "below" | "above" | null = null, head = -1;
    const commit = (next: { left: number; top: number } | null) => {
      if (next ? shown && Math.abs(shown.left - next.left) < 1 && Math.abs(shown.top - next.top) < 1 : !shown) return;
      shown = next; setPosition(next);
    };
    const place = () => {
      frame = 0;
      if (settleTimer) return;
      if (!allowed || !window.matchMedia("(max-width: 767px)").matches || composing.current ||
        editor.isDestroyed || !editor.isInitialized || !editor.isEditable || editor.view.composing ||
        (!editor.isFocused && document.activeElement !== ref.current) || !editor.state.selection.empty) {
        side = null; commit(null); return;
      }
      const { head: at } = editor.state.selection;
      if (at !== head) { head = at; side = null; }
      // Both rects are layout-viewport coordinates, the same space as `position: fixed`;
      // the visible part is [offsetTop, offsetTop + height] of that space.
      const viewport = visibleViewport(), cursor = editor.view.coordsAtPos(at);
      const width = ref.current?.offsetWidth || 144, height = ref.current?.offsetHeight || 48;
      const top = viewport.top + 8, bottom = viewport.top + viewport.height - 8;
      const below = cursor.bottom + 8, above = cursor.top - 8 - height;
      // A side fits only if the whole button is visible there (a caret under the keyboard has none).
      const inside = (y: number) => y >= top && y + height <= bottom;
      const fits = { below: inside(below), above: inside(above) };
      if (!side || !fits[side]) side = fits.below ? "below" : fits.above ? "above" : null;
      // Never clamp onto the caret line: with no room on either side, hide.
      if (!side) { commit(null); return; }
      commit({ left: Math.round(Math.max(viewport.left + 8, Math.min(cursor.left + 8, viewport.left + viewport.width - width - 8))),
        top: Math.round(side === "below" ? below : above) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    // Keyboard animation, page scroll, typing and IME composition move the caret or the visible
    // area over several frames (and on iOS fixed elements lag behind scrolling). Hide while that
    // happens and place once, after it has been still for SETTLE_MS.
    const settle = () => {
      if (document.activeElement !== ref.current) commit(null);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { settleTimer = undefined; schedule(); }, SETTLE_MS);
    };
    const layout = new ResizeObserver(settle);
    const start = () => { composing.current = true; side = null; commit(null); };
    const end = () => { composing.current = false; settle(); };
    const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) settle(); else schedule();
    };
    editor.on("selectionUpdate", schedule); editor.on("transaction", changed);
    editor.on("focus", schedule); editor.on("blur", schedule);
    let dom: HTMLElement | undefined;
    const viewport = window.visualViewport;
    const attach = () => {
      if (!editor.isInitialized) { mountFrame = requestAnimationFrame(attach); return; }
      if (editor.isDestroyed) return;
      dom = editor.view.dom;
      layout.observe(dom);
      layout.observe(document.documentElement);
      composing.current = editor.view.composing;
      dom.addEventListener("compositionstart", start); dom.addEventListener("compositionend", end);
      schedule();
    };
    attach();
    window.addEventListener("resize", settle); window.addEventListener("scroll", settle, true);
    viewport?.addEventListener("resize", settle); viewport?.addEventListener("scroll", settle);
    schedule();
    return () => {
      cancelAnimationFrame(frame); cancelAnimationFrame(mountFrame); clearTimeout(settleTimer);
      layout.disconnect();
      editor.off("selectionUpdate", schedule); editor.off("transaction", changed);
      editor.off("focus", schedule); editor.off("blur", schedule);
      dom?.removeEventListener("compositionstart", start); dom?.removeEventListener("compositionend", end);
      window.removeEventListener("resize", settle); window.removeEventListener("scroll", settle, true);
      viewport?.removeEventListener("resize", settle); viewport?.removeEventListener("scroll", settle);
    };
  }, [editor, allowed]);

  function request() {
    const { cw, button } = latest.current;
    if (!button || !cw.editor || !cw.editor.isInitialized || cw.editor.isDestroyed || !cw.editor.isEditable || cw.editor.view.composing || composing.current ||
      inFlight.current || cw.ai.status !== "idle" || cw.aiBlocked || cw.submitting ||
      !["synced", "pending"].includes(cw.sync.state)) return;
    inFlight.current = true;
    void cw.requestAI(button).finally(() => { inFlight.current = false; });
  }
  if (!allowed || !position) return null;
  return <AstryxButton ref={ref} type="button" label="AI 이어쓰기" variant="primary" className="jr-mobile-continue" aria-label="커서 위치에서 AI 이어쓰기"
    style={{ "--jr-cursor-left": `${position.left}px`, top: position.top } as CSSProperties} onPointerDown={e => e.preventDefault()} onClick={request} />;
}
