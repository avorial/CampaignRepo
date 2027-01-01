import { expect, it } from "vitest";
import { sheetSystems } from "@/lib/game-systems";
import { renderMarkdown } from "@/lib/markdown";

it("registers each sheet block once", () => {
  expect(new Set(sheetSystems.map(s => s.block)).size).toBe(sheetSystems.length);
});
it.each(sheetSystems)("renders $name through the shared renderer", ({ block }) => {
  const sheet = ["```" + block, "name: RegistryPilot", "```"].join("\n");
  expect(String(renderMarkdown(sheet, "gm"))).toContain("RegistryPilot");
});
