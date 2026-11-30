"use client";

import { useEffect, useRef, useState } from "react";

const replayEvent = "yanwu:replay-intro";

export function replayArenaIntro() {
  window.dispatchEvent(new Event(replayEvent));
}

export function ArenaIntro() {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const show = () => { if (!motion.matches) setOpen(true); };
    const respectMotion = () => { if (motion.matches) setOpen(false); };
    window.addEventListener(replayEvent, show);
    motion.addEventListener("change", respectMotion);
    return () => {
      window.removeEventListener(replayEvent, show);
      motion.removeEventListener("change", respectMotion);
    };
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const previous = document.activeElement;
    element.showModal();
    const timeout = window.setTimeout(() => setOpen(false), 1700);
    return () => {
      window.clearTimeout(timeout);
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  return open ? <dialog ref={dialog} className="edition-opening" aria-label="演武堂开场动画" onCancel={() => setOpen(false)}>
      <div className="edition-imprint">
        <span className="edition-seal" aria-hidden="true" />
        <p>王者演武堂</p>
      </div>
      <button type="button" onClick={() => setOpen(false)} aria-label="跳过开场动画">跳过</button>
    </dialog> : null;
}
