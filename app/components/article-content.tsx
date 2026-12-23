"use client";

import { useEffect, useMemo, useRef, type MouseEvent } from "react";

export default function ArticleContent({ html, onClick }: { html: string; onClick?: (event: MouseEvent<HTMLDivElement>) => void }) {
  const markup = useMemo(() => ({ __html: html }), [html]);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const content = body.current;
    if (!content) return;
    const cleanups = Array.from(content.querySelectorAll<HTMLElement>("[data-yk-sheet]")).map((sheet, index) => {
      const key = `campaignrepo:yk-spent:${window.location.pathname}:${sheet.dataset.ykSheet}:${index}`;
      const dots = Array.from(sheet.querySelectorAll<HTMLInputElement>("input[data-yk-dot]"));
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(key) || "{}");
        if (stored && typeof stored === "object" && !Array.isArray(stored)) {
          for (const dot of dots) dot.checked = (stored as Record<string, unknown>)[dot.dataset.ykDot!] === true;
        }
      } catch { /* Tracking still works when browser storage is unavailable. */ }
      const save = (event: Event) => {
        if (!(event.target instanceof HTMLInputElement) || !event.target.matches("input[data-yk-dot]")) return;
        try {
          localStorage.setItem(key, JSON.stringify(Object.fromEntries(dots.map(dot => [dot.dataset.ykDot!, dot.checked]))));
        } catch { /* Do not block marking points when storage is full or disabled. */ }
      };
      sheet.addEventListener("change", save);
      return () => sheet.removeEventListener("change", save);
    });
    return () => cleanups.forEach(cleanup => cleanup());
  }, [markup]);
  return <div ref={body} className="content-body" onClick={event => {
    const target = event.target as HTMLElement;
    // Native links retain keyboard, middle-click, and modifier-click behavior.
    if (!target.closest("[data-roll]") && target.closest("a")?.querySelector("img")) return;
    onClick?.(event);
  }} dangerouslySetInnerHTML={markup} />;
}
