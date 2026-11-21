"use client";

import { Button as AstryxButton } from "@astryxdesign/core/Button";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Button, useCowriteEditor } from "@whomade/editor-sdk";

type EditorFlow = ReturnType<typeof useCowriteEditor>;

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
    let frame = 0, mountFrame = 0, endTimer: ReturnType<typeof setTimeout> | undefined;
    const place = () => {
      frame = 0;
      if (!allowed || !window.matchMedia("(max-width: 767px)").matches || composing.current ||
        editor.isDestroyed || !editor.isInitialized || !editor.isEditable || editor.view.composing ||
        (!editor.isFocused && document.activeElement !== ref.current) || !editor.state.selection.empty) {
        setPosition(null); return;
      }
      const viewport = visibleViewport(), cursor = editor.view.coordsAtPos(editor.state.selection.head);
      const width = ref.current?.offsetWidth || 144, height = ref.current?.offsetHeight || 48;
      const bottom = viewport.top + viewport.height;
      if (cursor.bottom < viewport.top || cursor.top > bottom || viewport.height < height + 24) {
        setPosition(null); return;
      }
      const top = cursor.bottom + height + 12 <= bottom ? cursor.bottom + 8 : cursor.top - height - 8;
      setPosition({ left: Math.max(viewport.left + 8, Math.min(cursor.left + 8, viewport.left + viewport.width - width - 8)),
        top: Math.max(viewport.top + 8, Math.min(top, bottom - height - 8)) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    // Keyboard and responsive layout changes can settle on different frames.
    const layout = new ResizeObserver(schedule);
    const start = () => { composing.current = true; setPosition(null); };
    const end = () => { composing.current = false; schedule(); endTimer = setTimeout(schedule, 80); };
    editor.on("selectionUpdate", schedule); editor.on("transaction", schedule);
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
    window.addEventListener("resize", schedule); window.addEventListener("scroll", schedule, true);
    viewport?.addEventListener("resize", schedule); viewport?.addEventListener("scroll", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame); cancelAnimationFrame(mountFrame); clearTimeout(endTimer);
      layout.disconnect();
      editor.off("selectionUpdate", schedule); editor.off("transaction", schedule);
      editor.off("focus", schedule); editor.off("blur", schedule);
      dom?.removeEventListener("compositionstart", start); dom?.removeEventListener("compositionend", end);
      window.removeEventListener("resize", schedule); window.removeEventListener("scroll", schedule, true);
      viewport?.removeEventListener("resize", schedule); viewport?.removeEventListener("scroll", schedule);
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
