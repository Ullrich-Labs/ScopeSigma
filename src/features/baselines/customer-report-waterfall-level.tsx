"use client";

import { useLayoutEffect, useRef } from "react";

export function WaterfallLevel({ text, y, width }: { text: string; y: number; width: number }) {
  const ref = useRef<SVGTextElement>(null);

  useLayoutEffect(() => {
    const label = ref.current;
    if (!label) return;

    function fit() {
      if (!label) return;
      label.removeAttribute("textLength");
      if (label.getComputedTextLength() > width) label.setAttribute("textLength", String(width));
    }

    fit();
    const printMedia = window.matchMedia("print");
    printMedia.addEventListener("change", fit);
    // The report font can finish loading after the initial measurement.
    let active = true;
    void document.fonts.ready.then(() => { if (active) fit(); });
    return () => {
      active = false;
      printMedia.removeEventListener("change", fit);
    };
  }, [text, width]);

  return <text ref={ref} className="waterfall-level" x="0" y={y} lengthAdjust="spacingAndGlyphs">{text}</text>;
}
