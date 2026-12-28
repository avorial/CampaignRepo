// @ts-nocheck -- exercises a plain-JavaScript script.
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { ARSENAL, EXPERIENCE, ROLES, planPage, readAssignment, readStated } from "../scripts/npc-stats.mjs";
import { buildSkills } from "../foundry/campaignrepo-bridge/scripts/traveller.mjs";
import { renderMarkdown } from "../lib/markdown";
import systemSkills from "./helpers/mgt2e-skills.json"; // skill ids and specialities from the mgt2e system

const page = (body, front = "") => `---\ncategory: npc\ntype: npc\nname: Mara Vane\nsummary: Port Customs Inspector\ntags:\n  - npc\n${front}visibility: players\n---\n\n# Mara Vane\n\n${body}\n`;
const plain = page("*Customs Inspector*\n\nKeeps the gate.");
const plan = (text, npcs = {}, options) => planPage(text, "Mara-Vane", { npcs: npcs && { "Mara-Vane": npcs }, defaults: { species: "Human (Solomani)" } }, options);
const known = (skill) => {
  const [, name, spec] = /^(.*?)(?: \((.*)\))?$/.exec(skill), squash = (t) => t.toLowerCase().replace(/[^a-z]/g, "");
  const specs = systemSkills[squash(name)]?.map(squash);
  return specs && (!spec || specs.includes({ manportable: "portable" }[squash(spec)] ?? squash(spec)));
};

describe("npc-stats", () => {
  it("only uses skills the Traveller system knows, for every role", () => {
    for (const [role, { skills, field, best, weapons = [], armour = [] }] of Object.entries(ROLES)) {
      expect(skills.map((s) => s === "*" ? field : s).filter((s) => !known(s)), role).toEqual([]);
      expect(best.split(" ").sort(), role).toEqual(["DEX", "EDU", "END", "INT", "STR"]);
      for (const key of [...weapons, ...armour]) expect(ARSENAL[key], key).toBeTruthy();
    }
  });

  it("adds a GM-only block and leaves the rest of the page alone", () => {
    const { status, text } = plan(plain, "customs-officer veteran");
    expect(status).toBe("add");
    expect(text.startsWith(plain.trimEnd())).toBe(true);
    const gm = renderMarkdown(text, "gm"), player = renderMarkdown(text, "player");
    expect(gm).toContain("tsheet-name");
    expect(gm).not.toContain("npc-stats");
    expect(player).toContain("Keeps the gate.");
    expect(player).not.toMatch(/tsheet|Traveller Stats|Generated|Investigate/);
  });

  it("gives the same person every time, and different people different numbers", () => {
    const config = { npcs: { A: "agent veteran", B: "agent veteran" } };
    expect(planPage(plain, "A", config).text).toBe(planPage(plain, "A", config).text);
    expect(planPage(plain, "A", config).sheet).not.toEqual(planPage(plain, "B", config).sheet);
  });

  it("keeps every generated number in a sensible range", () => {
    for (const experience of Object.keys(EXPERIENCE)) for (const role of Object.keys(ROLES)) for (const slug of ["a", "b", "c"]) {
      const { sheet } = planPage(plain, slug, { npcs: { [slug]: `${role} ${experience} senior` } });
      const { SOC, ...rest } = sheet.characteristics;
      expect(Object.values(rest).every((n) => n >= 4 && n <= 12)).toBe(true);
      expect(SOC >= 9 && SOC <= 11).toBe(true);
      expect(Math.max(...Object.values(sheet.skills))).toBe(EXPERIENCE[experience].levels[0]);
      expect(buildSkills(sheet.skills, Object.fromEntries(Object.entries(systemSkills).map(([k, v]) => [k, { specialities: Object.fromEntries(v.map((s) => [s, {}])) }]))).unknown).toEqual([]);
    }
  });

  it("uses what the page already says instead of making it up", () => {
    const body = "**Occupation:** Broker\n**Age:** 67\n\n| STR | 4 |\n| INT | 13 |\n\n:::gm\n**Role:** X | **Species:** Human clone.\n**Suggested Traveller skills:** Broker 2, Computers 1; Telepathy 2, suggested PSI 10.\n:::";
    const { sheet, text } = plan(page(body), "agent elite");
    expect(sheet).toMatchObject({ age: 67, species: "Human clone", career: "Broker" });
    expect(sheet.characteristics).toMatchObject({ STR: 4, INT: 13, PSI: 10 });
    expect(sheet.skills).toEqual({ Broker: 2, Telepathy: 2, "Electronics (Computers)": 1 });
    expect(text).toContain("already written on this page");
    expect(renderMarkdown(text, "gm")).toContain("Psionic Strength");
    expect(readStated("**Age:** Not established").age).toBeUndefined();
    expect(plan(plain, "agent").sheet.age).toBeUndefined();
  });

  it("applies the GM's own settings", () => {
    const { sheet } = plan(plain, { is: "scientist regular", field: "Science (Xenology)", add: { Medic: 2 }, weapons: ["stunner"], characteristics: { SOC: 15 } });
    expect(sheet.skills).toMatchObject({ "Science (Xenology)": 2, Medic: 2 });
    expect(sheet.weapons).toEqual({ Stunner: "2D, 5, TL8, Stun" });
    expect(sheet.characteristics.SOC).toBe(15);
    expect(plan(plain, { is: "enforcer", weapons: {} }).sheet.weapons).toBeUndefined();
    expect(() => readAssignment("scientst elite", "Mara")).toThrow(/Mara: "scientst"/);
    expect(() => readAssignment({ is: "elite" })).toThrow(/needs a role/);
  });

  it("never replaces a hand-written or hand-edited block", () => {
    expect(plan(page("```traveller-sheet\nname: Mine\n```"), "agent").status).toBe("kept");
    const first = plan(plain, "agent").text;
    expect(plan(first, "agent").status).toBe("kept");
    expect(plan(first.replace(/STR: \d+/, "STR: 15"), "agent elite", { redo: true })).toMatchObject({ status: "kept", reason: "stats edited by hand" });
    const again = plan(first, "agent elite", { redo: true });
    expect(again.status).toBe("refresh");
    expect(again.text).toBe(plan(plain, "agent elite").text);
    expect(again.text.match(/traveller-sheet/g)).toHaveLength(1);
  });

  it("keeps text written after the block when it refreshes", () => {
    const first = plan(plain, "agent").text + "\n## Session 12\n\nMet the crew.\n";
    const again = plan(first, "agent elite", { redo: true }).text;
    expect(again).toContain("## Session 12\n\nMet the crew.");
    expect(again).toContain("Keeps the gate.");
  });

  it("skips rosters, other page types and anyone on the skip list, and guesses the rest", () => {
    expect(plan(plain.replace("  - npc\n", "  - npc\n  - roster\n")).status).toBe("skipped");
    expect(plan(plain.replace(/npc\n/g, "location\n")).status).toBe("not an npc");
    expect(planPage(plain, "Mara-Vane", { skip: { "Mara-Vane": "a double" } }).reason).toBe("a double");
    expect(planPage(plain, "Mara-Vane").assignment).toMatchObject({ role: "customs-officer", guessed: true });
  });

  it("keeps Windows line endings", () => {
    const { text } = plan(plain.replace(/\n/g, "\r\n"), "agent");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(YAML.parse(/```traveller-sheet\r\n([\s\S]*?)```/.exec(text)[1]).name).toBe("Mara Vane");
  });
});
