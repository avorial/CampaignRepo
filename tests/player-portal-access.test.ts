// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import PlayerPortalClient from "@/app/campaigns/[id]/player/player-portal-client";
import { parsePage } from "@/lib/markdown";
import type { Campaign } from "@/lib/types";

it("reports a failed player load and retries source reads instead of showing a false empty library", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const page = parsePage("Published", "---\nname: Published\ncategory: character\nvisibility: players\napprovalStatus: approved\n---\nPublic handout text.");
  let first = true;
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/pages?")) {
      if (first) { first = false; return new Response(JSON.stringify({ error: "Repository temporarily unavailable" }), { status: 503 }); }
      return new Response(JSON.stringify({ pages: [page] }));
    }
    return new Response(JSON.stringify({ page, canEditSheet: true }));
  });
  vi.stubGlobal("fetch", fetcher);
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(PlayerPortalClient, { campaign: { id: 11, role: "player" } as Campaign, categories: [{ id: "character", label: "Characters" }] })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Repository temporarily unavailable");
    expect(container.textContent).not.toContain("No approved player-visible pages yet");
    await act(async () => Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Retry")!.click());
    expect(fetcher.mock.calls.some(([url]) => url.includes("refresh=wait"))).toBe(true);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector(".player-reader")?.textContent).toContain("Public handout text.");
    expect(container.querySelector('a[href="/campaigns/11/pages/Published"]')?.textContent).toContain("Edit character sheet");
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});
