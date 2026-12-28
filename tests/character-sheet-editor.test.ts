// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CharacterSheetEditor from "@/app/components/character-sheet-editor";

let root: Root;
let container: HTMLDivElement;
let fetcher: ReturnType<typeof vi.fn>;
const key = "campaignrepo:sheet-draft:11:Bernard";
const initial = { name: "Bernard", version: "0".repeat(64), segments: ["# Bernard\n\n```yellow-king-paris-sheet\nname: Bernard\ngeneral:\n  Athletics: 3\nplayerNotes: Original notes\n```"], properties: {} };
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  fetcher = vi.fn(async (_url: string, options?: RequestInit) => new Response(JSON.stringify(options?.method === "PUT" ? { ok: true, version: "1".repeat(64) } : initial), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

async function render() { await act(async () => root.render(createElement(CharacterSheetEditor, { campaignId: 11, slug: "Bernard", onClose: vi.fn(), onSaved: vi.fn() }))); }
async function edit(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
  await act(async () => node.dispatchEvent(new Event("input", { bubbles: true })));
}

it("keeps notes focused when their length moves the sheet block", async () => {
  await render();
  const notes = container.querySelector<HTMLTextAreaElement>('[aria-label="Character notes 1"]')!;
  notes.focus();
  await edit(notes, "# Bernard\n\nAdditional history.\n\n");
  expect(container.querySelector('[aria-label="Character notes 1"]')).toBe(notes);
  expect(document.activeElement).toBe(notes);
  expect(sessionStorage.getItem(key)).toContain("Additional history");
});

it("saves field edits with a version and no permission metadata", async () => {
  await render();
  await edit(container.querySelector<HTMLInputElement>('[aria-label="Athletics"]')!, "4");
  await act(async () => Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Save sheet")!.click());
  const input = JSON.parse(fetcher.mock.calls.find(([, options]) => options?.method === "PUT")![1]!.body as string);
  expect(input.segments[0]).toContain("Athletics: 4");
  expect(Object.keys(input).sort()).toEqual(["properties", "segments", "version"]);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(container.textContent).toContain("Sheet saved.");
});

it("retains the draft and input after a stale-version conflict", async () => {
  await render();
  await edit(container.querySelector<HTMLInputElement>('[aria-label="Athletics"]')!, "5");
  fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "The sheet changed." }), { status: 409 }));
  await act(async () => Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Save sheet")!.click());
  expect(container.textContent).toContain("The sheet changed.");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Athletics"]')!.value).toBe("5");
  expect(sessionStorage.getItem(key)).toContain("Athletics: 5");
});
