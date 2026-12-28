// @ts-nocheck -- exercises the plain-JavaScript Foundry module through an in-memory Foundry.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { installFakeFoundry, memoryRepo } from "./helpers/fake-foundry.mjs";

const moduleDir = path.resolve(__dirname, "../foundry/campaignrepo-bridge");
let ownPlans, send, ship, staleSceneTokens, wiki, buildCatalog, compare, Importer, parseRepo, RepoSnapshot, matchByName, buildSkills, travellerActor, world;

beforeAll(async () => {
  // The shipped browser bundle looks for a window when it loads.
  const { window } = new JSDOM("");
  Object.assign(globalThis, { window, document: window.document });
  wiki = await import("../foundry/campaignrepo-bridge/scripts/vendor/renderer.mjs");
  ({ buildCatalog } = await import("../foundry/campaignrepo-bridge/scripts/catalog.mjs"));
  ({ compare, staleSceneTokens } = await import("../foundry/campaignrepo-bridge/scripts/compare.mjs"));
  send = await import("../foundry/campaignrepo-bridge/scripts/send.mjs");
  ({ ownPlans } = await import("../foundry/campaignrepo-bridge/scripts/own.mjs"));
  ship = await import("../foundry/campaignrepo-bridge/scripts/ship.mjs");
  ({ Importer } = await import("../foundry/campaignrepo-bridge/scripts/apply.mjs"));
  ({ parseRepo, RepoSnapshot } = await import("../foundry/campaignrepo-bridge/scripts/github.mjs"));
  ({ matchByName } = await import("../foundry/campaignrepo-bridge/scripts/match.mjs"));
  ({ buildSkills, travellerActor } = await import("../foundry/campaignrepo-bridge/scripts/traveller.mjs"));
});

const page = (name, body, { type = "npc", visibility = "players", approval = "approved", extra = "" } = {}) =>
  `---\ncategory: ${type}\ntype: ${type}\nname: ${JSON.stringify(name)}\nsummary: About ${name}\ntags: []\nvisibility: ${visibility}\napprovalStatus: ${approval}\n${extra}---\n\n# ${name}\n\n${body}\n`;

const base = {
  "wiki/campaign.yaml": "name: Test Campaign\nmutedTags: [category:clue]\n",
  "wiki/pages/Mara.md": page("Mara", "Runs [[The Dock|the dock]]. ![Mara](/wiki/media/Mara%20Face.png)\n\n## Secrets\n\n:::gm\nMara is the SMUGGLER-KING.\n:::\n\nAfter."),
  "wiki/pages/The-Dock.md": page("The Dock", "See [[Nobody]] and [[Mara#Secrets]].", { type: "location" }),
  "wiki/pages/Vault.md": page("Vault", "HIDDEN-VAULT text", { type: "location", visibility: "gm" }),
  "wiki/pages/Peek.md": page("Peek", "![[Vault]]", { type: "location" }),
  "wiki/pages/Draft.md": page("Draft", "Not checked", { approval: "unapproved" }),
  "wiki/pages/Kit.md": page("Kit", "A bag.", { type: "item" }),
  "wiki/pages/Pilot-Ann.md": page("Pilot (Ann)", "```traveller-sheet\nname: Pilot\nage: 30\ncharacteristics: { STR: 8, DEX: 9, END: 10 }\nskills:\n  - { name: Medic, level: 1 }\n  - { name: Gun Combat, speciality: Energy, level: 3 }\nweapons:\n  Laser Pistol: \"3D, 20, TL9\"\n```", { type: "character" }),
  "wiki/pages/Rumours.md": page("Rumours", "## Heard\n\n| D6 | Rumour |\n| --- | --- |\n| 1-3 | Ask [[Mara]] |\n| 4–6 | Nothing |\n\n| Item | Cost |\n| --- | --- |\n| Rope | 3 |", { type: "lore" }),
  "wiki/maps/Port.json": JSON.stringify({ name: "Port", image: "Port.png", pins: [{ x: 0.5, y: 0.25, pageSlug: "The-Dock", label: "Dock" }] }),
  "wiki/media/Mara Face.png": "png", "wiki/media/Port.png": "png"
};

const read = (files) => async (paths) => new Map(paths.map((p) => [p, files[p]]));
const catalogOf = (files, options) => buildCatalog(memoryRepo(files, options), wiki, read(files));
const collections = { scenes: "scenes", actors: "actors", items: "items", journals: "journal", tables: "tables" };
const rowsFor = (catalog, kind) => compare(kind, catalog[kind], world[collections[kind]]);
const rowOf = (catalog, kind, name) => rowsFor(catalog, kind).find((row) => row.name === name);
async function importRows(files, catalog, kind, names, options = {}) {
  const rows = rowsFor(catalog, kind).filter((row) => names.includes(row.name));
  return new Importer(catalog, memoryRepo(files)).run(rows, { journalRows: rowsFor(catalog, "journals"), ...options });
}
const journal = (name) => [...world.journal].find((doc) => doc.name === name);
const content = (name, index = 0) => [...journal(name).pages][index].text.content;

beforeEach(() => { world = installFakeFoundry(); });

describe("reading a campaign", () => {
  it("sorts wiki pages into scenes, actors, items, journals and tables", async () => {
    const catalog = await catalogOf(base);
    expect(catalog.name).toBe("Test Campaign");
    expect(catalog.actors.map((a) => a.name).sort()).toEqual(["Draft", "Mara", "Pilot (Ann)"]);
    expect(catalog.items.map((i) => i.name)).toEqual(["Kit"]);
    expect(catalog.scenes.map((s) => s.name)).toEqual(["Port"]);
    expect(catalog.journals).toHaveLength(8);
    expect(catalog.tables).toHaveLength(1);
    expect(catalog.tables[0]).toMatchObject({ name: "Rumours: Rumour", formula: "1d6" });
    expect(catalog.tables[0].results.map((r) => r.range)).toEqual([[1, 3], [4, 6]]);
  });

  it("skips one broken page instead of failing the whole import", async () => {
    const files = { ...base, "wiki/pages/Bad.md": "---\nname: [oops\n---\ntext" };
    const catalog = await catalogOf(files);
    expect(catalog.journals).toHaveLength(8);
    expect(catalog.warnings.join()).toMatch(/Bad was skipped/);
  });

  it("refuses a repository that is not a campaign", async () => {
    await expect(catalogOf({ "README.md": "hi" })).rejects.toThrow(/does not look like/);
  });
});

describe("keeping GM material away from players", () => {
  it("puts GM blocks on a separate closed page", async () => {
    await importRows(base, await catalogOf(base), "journals", ["Mara"]);
    const [main, gm] = [...journal("Mara").pages];
    expect(journal("Mara").ownership.default).toBe(2);
    expect(main.text.content).toContain("After.");
    expect(main.text.content).not.toContain("SMUGGLER-KING");
    expect(gm.text.content).toContain("SMUGGLER-KING");
    expect(gm.text.content).toContain("Secrets");
    expect(gm.ownership.default).toBe(0);
  });

  it("closes hidden and unapproved pages, and never embeds a hidden page in an open one", async () => {
    await importRows(base, await catalogOf(base), "journals", ["Vault", "Draft", "Peek"]);
    expect(journal("Vault").ownership.default).toBe(0);
    expect(journal("Draft").ownership.default).toBe(0);
    expect(content("Peek")).not.toContain("HIDDEN-VAULT");
  });

  it("removes the GM page when the wiki block is gone, and closes a page that becomes hidden", async () => {
    await importRows(base, await catalogOf(base), "journals", ["Mara"]);
    const files = { ...base, "wiki/pages/Mara.md": page("Mara", "Plain.", { visibility: "gm" }) };
    await importRows(files, await catalogOf(files), "journals", ["Mara"]);
    expect(journal("Mara").pages.size).toBe(1);
    expect(journal("Mara").ownership.default).toBe(0);
  });

  it("respects a journal the GM opened or closed by hand", async () => {
    await importRows(base, await catalogOf(base), "journals", ["Vault"]);
    journal("Vault").ownership.default = 2;
    const files = { ...base, "wiki/pages/Vault.md": page("Vault", "New text", { type: "location", visibility: "gm" }) };
    await importRows(files, await catalogOf(files), "journals", ["Vault"]);
    expect(content("Vault")).toContain("New text");
    expect(journal("Vault").ownership.default).toBe(2);
  });
});

describe("links and pictures", () => {
  it("turns wiki links into Foundry links and saves pictures locally", async () => {
    const catalog = await catalogOf(base);
    await importRows(base, catalog, "journals", ["Mara", "The Dock"]);
    const dock = journal("The Dock");
    expect(content("Mara")).toContain(`@UUID[JournalEntry.${dock.id}.JournalEntryPage.${[...dock.pages][0].id}]{the dock}`);
    expect(content("The Dock")).toContain("#secrets]{");
    expect(content("The Dock")).toContain('<span class="wiki-link missing">Nobody</span>');
    const src = /src="([^"]+)"/.exec(content("Mara"))[1];
    expect(world.uploads.has(src)).toBe(true);
    expect(src).not.toMatch(/\s|%/);
  });

  it("falls back to GitHub when Foundry will not store a picture", async () => {
    foundry.applications.apps.FilePicker.implementation.upload = async () => false;
    const report = await importRows(base, await catalogOf(base), "journals", ["Mara"]);
    expect(content("Mara")).toContain("https://raw.example/wiki/media/Mara Face.png");
    expect(report.problems).toHaveLength(1);
  });
});

describe("importing again", () => {
  it("creates nothing twice and reports everything up to date", async () => {
    const catalog = await catalogOf(base);
    for (const kind of Object.keys(collections)) await importRows(base, catalog, kind, catalog[kind].map((e) => e.name));
    for (const kind of Object.keys(collections)) {
      expect(rowsFor(await catalogOf(base), kind).every((row) => row.status === "current"), kind).toBe(true);
    }
    expect(world.journal.size).toBe(8);
  });

  it("spots hand edits and tells them apart from ordinary updates", async () => {
    await importRows(base, await catalogOf(base), "journals", ["Mara", "The Dock"]);
    [...journal("Mara").pages][0].text.content += "<p>My note</p>";
    expect(rowOf(await catalogOf(base), "journals", "Mara").status).toBe("current");
    const files = { ...base, "wiki/pages/Mara.md": page("Mara", "Changed"), "wiki/pages/The-Dock.md": page("The Dock", "Changed", { type: "location" }) };
    const catalog = await catalogOf(files);
    expect(rowOf(catalog, "journals", "Mara").status).toBe("edited");
    expect(rowOf(catalog, "journals", "The Dock").status).toBe("update");
    // Bringing in the actor must not quietly replace the edited journal.
    await importRows(files, catalog, "actors", ["Mara"]);
    expect(content("Mara")).toContain("My note");
  });
});

describe("actors", () => {
  it("connects to an existing actor without touching it", async () => {
    const mine = await foundry.documents.Actor.implementation.create({ name: "Pilot", type: "traveller", img: "mine.png", system: { hits: { value: 3 } } });
    const before = JSON.stringify([mine.name, mine.img, mine.system]);
    const catalog = await catalogOf(base);
    expect(rowOf(catalog, "actors", "Pilot (Ann)").status).toBe("link");
    const report = await importRows(base, catalog, "actors", ["Pilot (Ann)"]);
    expect(JSON.stringify([mine.name, mine.img, mine.system])).toBe(before);
    expect(report.linked).toBe(1);
    expect(world.actors.size).toBe(1);
    expect(rowOf(catalog, "actors", "Pilot (Ann)").status).toBe("current");
  });

  it("builds a new Traveller from the wiki sheet, then never changes the stats again", async () => {
    await importRows(base, await catalogOf(base), "actors", ["Pilot (Ann)"]);
    const actor = [...world.actors][0];
    expect(actor.type).toBe("traveller");
    expect(actor.system.characteristics.END.value).toBe(10);
    expect(actor.system.skills.medic).toMatchObject({ value: 1, trained: true });
    expect(actor.items[0]).toMatchObject({ type: "weapon", system: { weapon: { damage: "3D6", range: 20 } } });
    actor.system.characteristics.END.value = 4;
    actor.system.description = "<p>Player's own words</p>";
    const files = { ...base, "wiki/pages/Pilot-Ann.md": base["wiki/pages/Pilot-Ann.md"].replace("About Pilot", "Now about Pilot").replace("END: 10", "END: 12") };
    const catalog = await catalogOf(files);
    expect(rowOf(catalog, "actors", "Pilot (Ann)").status).toBe("update");
    await importRows(files, catalog, "actors", ["Pilot (Ann)"]);
    expect(actor.system.characteristics.END.value).toBe(4);
    expect(actor.system.description).toBe("<p>Player's own words</p>");
  });

  it("fills an actor from stats in a GM block without showing them to players", async () => {
    const files = { ...base, "wiki/pages/Mara.md": base["wiki/pages/Mara.md"] + "\n:::gm\n```traveller-sheet\nportrait: Secret-Face.png\ncharacteristics: { STR: 11, PSI: 9 }\nskills: { Telepathy: 2 }\nweapons: { Stunner: \"2D, 5\", Baton: \"1D, Melee\" }\n```\n:::\n", "wiki/media/Secret-Face.png": "png" };
    const catalog = await catalogOf(files);
    expect(catalog.actors.find((a) => a.name === "Mara").portrait).toBe("wiki/media/Mara Face.png");
    expect(catalog.journals.find((j) => j.name === "Mara").playerHtml).not.toMatch(/tsheet|Telepathy|Stunner/);
    await importRows(files, catalog, "actors", ["Mara"]);
    const actor = [...world.actors][0];
    expect(actor.ownership.default).toBe(0);
    expect(actor.system.characteristics).toMatchObject({ STR: { value: 11 }, PSI: { value: 9, show: true } });
    expect(actor.items.map((item) => item.system.weapon.skill)).toEqual(["guncombat.energy", "melee.bludgeon"]);
  });

  it("fills a blank actor once its page gains stats, but never one that was changed", async () => {
    await importRows(base, await catalogOf(base), "actors", ["Mara", "Draft"]);
    const [mara, draft] = ["Mara", "Draft"].map((name) => [...world.actors].find((a) => a.name === name));
    draft.system.characteristics = { STR: { value: 12 } };
    const stats = "\n:::gm\n```traveller-sheet\ncharacteristics: { STR: 5 }\nskills: { Medic: 1 }\nweapons: { Knife: \"1D+2, Melee\" }\n```\n:::\n";
    const files = { ...base, "wiki/pages/Mara.md": base["wiki/pages/Mara.md"] + stats, "wiki/pages/Draft.md": base["wiki/pages/Draft.md"] + stats };
    const catalog = await catalogOf(files);
    expect(rowOf(catalog, "actors", "Mara").status).toBe("update");
    const report = await importRows(files, catalog, "actors", ["Mara", "Draft"]);
    expect(mara.system.characteristics.STR.value).toBe(5);
    expect(mara.items).toHaveLength(1);
    expect(mara.system.description).toContain("About Mara");
    expect(draft.system.characteristics.STR.value).toBe(12);
    expect(draft.items ?? []).toHaveLength(0);
    expect(report.notes.join()).toContain("1 that still had blank stats was filled in");
    expect(rowOf(catalog, "actors", "Mara").status).toBe("current");
  });

  it("gives the token its picture when the wiki gains or changes one, but never replaces a chosen image", async () => {
    const bare = { ...base, "wiki/pages/Mara.md": page("Mara", "No picture yet") }, token = () => [...world.actors][0].prototypeToken.texture?.src;
    const stock = "systems/mgt2e/icons/actors/traveller-red.svg";
    const changed = { ...base, "wiki/media/Mara Face.png": "a different picture", "wiki/media/New.png": "new" };
    changed["wiki/pages/Mara.md"] = base["wiki/pages/Mara.md"].replace("Mara%20Face.png", "New.png");
    // [actor picture, token image] as they stand before the update, and what they should become.
    for (const [img, src, wantImg, wantToken] of [
      [stock, "icons/svg/mystery-man.svg", "wiki", "wiki"], [stock, stock, "wiki", "wiki"], [stock, undefined, "wiki", "wiki"],
      [stock, "worlds/a/top-down.webp", "wiki", "worlds/a/top-down.webp"],
      ["worlds/a/mine.webp", "icons/svg/mystery-man.svg", "worlds/a/mine.webp", "icons/svg/mystery-man.svg"]
    ]) {
      world = installFakeFoundry();
      await importRows(bare, await catalogOf(bare), "actors", ["Mara"]);
      const actor = [...world.actors][0];
      await actor.update({ img, "prototypeToken.texture": { src } });
      for (const files of [base, changed]) {
        const catalog = await catalogOf(files), expected = catalog.actors.find((a) => a.name === "Mara").img;
        await importRows(files, catalog, "actors", ["Mara"]);
        expect(actor.img, `${img} + ${src}`).toBe(wantImg === "wiki" ? expected : wantImg);
        expect(token(), `${img} + ${src}`).toBe(wantToken === "wiki" ? expected : wantToken);
        expect(rowOf(catalog, "actors", "Mara").status).toBe("current");
      }
    }
  });

  it("offers an actor whose picture arrived through an older version without reaching its token", async () => {
    const catalog = await catalogOf(base);
    await importRows(base, catalog, "actors", ["Mara"]);
    const actor = [...world.actors][0];
    delete actor.flags["campaignrepo-bridge"].token;
    expect(rowOf(catalog, "actors", "Mara").status).toBe("current");
    actor.prototypeToken.texture.src = "icons/svg/mystery-man.svg";
    expect(rowOf(catalog, "actors", "Mara").status).toBe("update");
    await importRows(base, catalog, "actors", ["Mara"]);
    expect(actor.prototypeToken.texture.src).toBe(actor.img);
    expect(rowOf(catalog, "actors", "Mara").status).toBe("current");
    // A mystery token chosen afterwards is the GM's decision, so it is not offered again.
    actor.prototypeToken.texture.src = "icons/svg/mystery-man.svg";
    expect(rowOf(catalog, "actors", "Mara").status).toBe("current");
  });

  it("refreshes a description nobody has edited", async () => {
    await importRows(base, await catalogOf(base), "actors", ["Mara"]);
    const files = { ...base, "wiki/pages/Mara.md": base["wiki/pages/Mara.md"].replace("About Mara", "Rewritten") };
    await importRows(files, await catalogOf(files), "actors", ["Mara"]);
    expect([...world.actors][0].system.description).toContain("Rewritten");
  });

  it("matches the names used at the table, and refuses to guess", () => {
    const p = (slug, name, aliases = []) => ({ slug, name, aliases });
    const pages = [p("a", "0-31 Saichi Maru (Annette)"), p("b", "Oduya", ["Two-Ton Tony"]), p("c", "Victor Mendes (Steinbach)"),
      p("d", "Captain Victor Mendes", ["Victor Mendes (freight captain)"]), p("e", "Lee (Sam)"), p("f", "Lee (Kim)")];
    const { linked, ambiguous } = matchByName(pages, ["0-31 Saichi Maru", "Two Ton Tony", "Victor Mendes", "Lee"].map((name) => ({ name })));
    expect([...linked.keys()].sort()).toEqual(["a", "b", "c"]);
    expect([...ambiguous.keys()].sort()).toEqual(["e", "f"]);
  });

  it("works in a game system it knows nothing about", async () => {
    world = installFakeFoundry({ systemId: "other", actorTypes: ["base", "hero", "npc"], itemTypes: ["base", "gear"] });
    const report = await importRows(base, await catalogOf(base), "actors", ["Mara", "Pilot (Ann)"]);
    expect(report.problems).toEqual([]);
    expect([...world.actors].map((a) => a.type).sort()).toEqual(["hero", "npc"]);
  });
});

const sheetBlock = (yaml) => `\n:::gm\n## Traveller Stats\n\n\`\`\`traveller-sheet\n${yaml}\n\`\`\`\n:::\n`;
const mara = (yaml, body = "Plain.") => ({ ...base, "wiki/pages/Mara.md": page("Mara", body + sheetBlock(yaml)) });
const first = () => [...world.actors][0];

describe("0.3.0: what is new and what changed", () => {
  it("leaves pages that only list people out of the actors, but keeps them as journals", async () => {
    const files = { ...base,
      "wiki/pages/Staff.md": page("Staff", "List").replace("tags: []", "tags: [roster]"),
      "wiki/pages/Crew.md": page("Crew", "Two people"), "wiki/pages/Boss.md": page("Boss", "One person" + sheetBlock("skills: { Admin: 1 }")),
      "wiki/pages/A.md": page("A", "x", { extra: "parent: Crew\n" }), "wiki/pages/B.md": page("B", "x", { extra: "parent: Crew\n" }),
      "wiki/pages/C.md": page("C", "x", { extra: "parent: Boss\n" }), "wiki/pages/D.md": page("D", "x", { extra: "parent: Boss\n" })
    };
    const catalog = await catalogOf(files), names = catalog.actors.map((a) => a.name);
    expect(names).not.toContain("Staff");
    expect(names).not.toContain("Crew");
    expect(names).toEqual(expect.arrayContaining(["A", "B", "C", "D", "Boss"]));
    expect(catalog.journals.map((j) => j.name)).toEqual(expect.arrayContaining(["Staff", "Crew"]));
  });

  it("marks pages and maps by when they were added", async () => {
    const catalog = await catalogOf(base, { added: new Map([["wiki/pages/Mara.md", "today"], ["wiki/maps/Port.json", "week"]]) });
    expect(rowOf(catalog, "actors", "Mara").entry.added).toBe("today");
    expect(rowOf(catalog, "actors", "Draft").entry.added).toBeNull();
    expect(rowOf(catalog, "scenes", "Port").entry.added).toBe("week");
  });

  it("works out what was added from two moments in GitHub's history, once an hour", async () => {
    const calls = [], now = Date.parse("2026-01-20T12:00:00Z");
    const trees = { t0: ["wiki/pages/Old.md"], t1: ["wiki/pages/Old.md", "wiki/pages/Mid.md"], t2: ["wiki/pages/Old.md", "wiki/pages/Mid.md", "wiki/pages/New.md"] };
    const fetcher = async (url, options) => {
      calls.push(url);
      expect(options.cache).toBe("no-store");
      const tree = /git\/trees\/(\w+)/.exec(url)?.[1], until = /until=([^&]+)/.exec(url)?.[1];
      const body = tree ? { tree: trees[tree].map((p) => ({ path: p, type: "blob", sha: p })) } : until ? [{ commit: { tree: { sha: until < "2026-01-15" ? "t0" : "t1" } } }] : { sha: "head", commit: { tree: { sha: "t2" } } };
      return { ok: true, json: async () => body };
    };
    const snapshot = await RepoSnapshot.open({ repo: "gm/history", branch: "", token: "", fetcher });
    expect([...await snapshot.recentlyAdded(now)]).toEqual([["wiki/pages/Mid.md", "week"], ["wiki/pages/New.md", "today"]]);
    const before = calls.length;
    await snapshot.recentlyAdded(now + 60000);
    expect(calls.length).toBe(before);
  });

  it("says what changed", async () => {
    const start = mara("skills: { Medic: 1 }");
    await importRows(start, await catalogOf(start), "actors", ["Mara"]);
    const changesFor = async (files, kind = "actors") => rowOf(await catalogOf(files), kind, "Mara").changes;
    expect(await changesFor(mara("skills: { Medic: 2 }"))).toEqual(["stats changed"]);
    expect(await changesFor(mara("skills: { Medic: 1 }", "![x](/wiki/media/Port.png)"))).toEqual(["new picture"]);
    expect(await changesFor(mara("skills: { Medic: 1 }", "Reworded."), "journals")).toEqual(["text changed"]);
    expect(await changesFor(mara("skills: { Medic: 2 }"), "journals")).toEqual(["GM notes changed"]);
    // Notes and portraits inside the sheet are not stats.
    expect(rowOf(await catalogOf(mara("skills: { Medic: 1 }\nnotes: hello")), "actors", "Mara").status).toBe("current");
  });
});

describe("0.3.0: replacing stats and tokens", () => {
  it("keeps an actor's stats when the wiki's change, says so once, and replaces them only when asked", async () => {
    const one = mara("characteristics: { STR: 5 }\nskills: { Medic: 1 }\nweapons: { Knife: \"1D, Melee\" }"), two = mara("characteristics: { STR: 9 }\nskills: { Admin: 2 }\nweapons: { Pistol: \"3D, 10\" }");
    await importRows(one, await catalogOf(one), "actors", ["Mara"]);
    await first().createEmbeddedDocuments("Item", [{ name: "Lucky Coin", type: "item", system: {} }]);
    first().system.skills.profession.specialities.butcher = { value: 3, trained: true };
    const catalog = await catalogOf(two);
    expect(rowOf(catalog, "actors", "Mara").status).toBe("update");
    const kept = await importRows(two, catalog, "actors", ["Mara"]);
    expect(first().system.characteristics.STR.value).toBe(5);
    expect(kept.notes.join()).toContain("newer stats for Mara");
    expect(rowOf(catalog, "actors", "Mara").status).toBe("current");

    const report = await importRows(two, catalog, "actors", ["Mara"], { replaceStats: true });
    expect(report.notes.join()).toContain("1 had its stats replaced");
    expect(first().system.characteristics.STR.value).toBe(9);
    expect(first().system.skills.medic.trained).toBe(false);
    expect(first().system.skills.admin.value).toBe(2);
    expect(first().system.skills.profession.specialities.butcher.trained).toBe(false);
    expect(first().items.map((item) => item.name).sort()).toEqual(["Lucky Coin", "Pistol"]);
  });

  it("never replaces the stats of an actor you made yourself", async () => {
    const files = mara("characteristics: { STR: 5 }"), Actor = foundry.documents.Actor.implementation;
    await Actor.create({ name: "Mara", type: "npc", system: { characteristics: { STR: { value: 12 } } } });
    const catalog = await catalogOf(files);
    await importRows(files, catalog, "actors", ["Mara"], { replaceStats: true, sceneTokens: true });
    expect(first().system.characteristics.STR.value).toBe(12);
  });

  it("updates tokens on scenes only when asked, and never a hand-picked one", async () => {
    const plainFiles = { ...base, "wiki/pages/Mara.md": page("Mara", "No picture") };
    await importRows(plainFiles, await catalogOf(plainFiles), "actors", ["Mara"]);
    const token = (n, src, actorId = first().id) => ({ _id: `token0000000000${n}`, actorId, texture: { src } });
    const scene = await foundry.documents.Scene.implementation.create({ name: "Dock", tokens: [token(1, "icons/svg/mystery-man.svg"), token(2, "worlds/x/mine.webp"), token(3, "icons/svg/mystery-man.svg", "somebodyelse0000"), token(4, "campaignrepo/gm-test-campaign/old.png")] });
    const images = () => [...scene.tokens].map((t) => t.texture.src), before = images();
    const catalog = await catalogOf(base);
    await importRows(base, catalog, "actors", ["Mara"]);
    expect(images()).toEqual(before);
    expect(staleSceneTokens(world.scenes, first(), "gm/test-campaign")[0].tokens).toHaveLength(2);
    const report = await importRows(base, catalog, "actors", ["Mara"], { sceneTokens: true });
    expect(images()).toEqual([first().img, before[1], before[2], first().img]);
    expect(report.notes.join()).toContain("2 tokens on scenes");
    expect(staleSceneTokens(world.scenes, first(), "gm/test-campaign")).toEqual([]);
  });
});

const shipYaml = `name: The Lark\nclass: A2S\ntl: 12\ntons: 200\nconfiguration: streamlined\noptions: improved stealth\nhull: 80\narmour: 4\nthrust: 3\njump: 2\npower: 150\npowerUsed: 145\nfuel: 42\ncargo: 61\ncomputer: Computer/15fib\ncost: 100.085
systems:\n  - { name: M-Drive, kind: m-drive, rating: 3, tons: 6, power: 60, cost: 12, tl: 10 }\n  - { name: Computer/15fib, kind: computer, rating: 15, cost: 3, tl: 11 }\n  - { name: Low Berth, kind: stateroom, quantity: 8, rating: 1, tons: 0.5, cost: 0.05, tl: 12 }
software:\n  - { name: Evade/2, bandwidth: 15, tl: 11, cost: 2000000 }`;
const larkFiles = () => ({ ...base, "wiki/pages/Lark.md": page("The Lark", `A ship.\n\n\`\`\`traveller-ship\n${shipYaml}\n\`\`\``, { type: "vehicle" }) });

describe("0.3.0: ships", () => {
  it("builds a spacecraft from the wiki, and reads the same figures back out", async () => {
    const files = larkFiles(), catalog = await catalogOf(files);
    await importRows(files, catalog, "actors", ["The Lark"]);
    const { type, system, items } = first();
    expect(type).toBe("spacecraft");
    expect(system.hits).toEqual({ value: 80, max: 80, damage: 0 });
    expect(system.spacecraft).toMatchObject({ dtons: 200, type: "A2S", configuration: "streamlined", hullOptions: "improvedStealth", mdrive: 3, jdrive: 2, cargo: 61, power: { max: 150, used: 145 }, computer: { processing: 15, fib: true } });
    expect(items.map((item) => item.type)).toEqual(["hardware", "hardware", "hardware", "software"]);
    const { crew, ...back } = ship.shipFromActor(first(), {});
    expect(crew).toEqual([]);
    expect(back).toEqual(wiki.yaml.parse(shipYaml));
    expect(ship.shipDifferences(wiki.yaml.parse(shipYaml), ship.shipFromActor(first(), {}))).toEqual([]);
  });

  it("shows the ship sheet on the wiki without trusting its text", () => {
    const html = wiki.renderMarkdown(`\`\`\`traveller-ship\n${shipYaml}\nnotes: "<img src=x onerror=alert(1)>"\n\`\`\``, "player");
    for (const text of ["The Lark", "Low Berth x8", "145 used", "MCr100.085", "Bandwidth 15"]) expect(html).toContain(text);
    expect(html).not.toMatch(/<img|```/);
  });
});

describe("0.4.0: replacing stats on actors made by hand", () => {
  const own = { replaceOwn: true };
  const makeShip = () => foundry.documents.Actor.implementation.create({ name: "The Lark", type: "spacecraft", img: "worlds/x/mine.webp",
    system: { crewed: { crew: { captain: { role1: { assigned: true } } } }, description: "Mine", hits: { value: 80, max: "80", damage: 20, criticals: {} },
      spacecraft: { ...ship.shipActor(wiki.yaml.parse(shipYaml)).system.spacecraft, dtons: "200", power: { value: 150, max: 150, used: 130 }, fuel: { value: 12, max: 42 } } },
    items: [
      { name: "Pilot", type: "role", system: { role: {} } },
      { name: "M-Drive", type: "hardware", img: "mine.png", system: { quantity: 1, tl: "10", cost: 12, status: "INACTIVE", hardware: { system: "m-drive", rating: 3, tons: 6, power: 45, advantages: "", tonnage: { percent: 3, tonCalc: "pcByHull" } } } },
      { name: "Computer/15fib", type: "hardware", system: { quantity: 1, tl: 11, cost: 3, hardware: { system: "computer", rating: 15, tons: 0, power: 0 } } },
      { name: "Secret Hold", type: "hardware", system: { quantity: 1, hardware: { system: "general", tons: 1 } } },
      { name: "Evade/2", type: "software", system: { tl: 11, cost: 2000000, status: "RUNNING", software: { bandwidth: 15 } } }
    ] });

  it("changes only what differs on a ship, and keeps crew, pictures and your own items", async () => {
    await makeShip();
    const files = larkFiles(), catalog = await catalogOf(files), ids = first().items.map((item) => item.id), row = rowOf(catalog, "actors", "The Lark");
    const [{ plan }] = ownPlans(row);
    expect(plan.changes).toEqual(["Power used 130 to 145", "clears 20 damage", "M-Drive: power 45 to 60", "adds Low Berth"]);
    expect(plan.kept).toEqual(["Secret Hold"]);
    const report = await importRows(files, catalog, "actors", ["The Lark"], own);
    expect(report.problems).toEqual([]);
    expect(report.notes.join()).toContain("M-Drive: power 45 to 60");
    const { system, items, img } = first(), named = (name) => items.find((item) => item.name === name);
    expect(world.actors.size).toBe(1);
    expect(img).toBe("worlds/x/mine.webp");
    expect(system).toMatchObject({ description: "Mine", crewed: { crew: { captain: { role1: { assigned: true } } } }, hits: { value: 80, max: 80, damage: 0, criticals: {} } });
    expect(system.spacecraft).toMatchObject({ dtons: "200", power: { used: 145 }, fuel: { value: 12, max: 42 } });
    expect(items.slice(0, 5).map((item) => item.id)).toEqual(ids);
    // Its own way of working out tonnage stays, because only the power differed.
    expect(named("M-Drive")).toMatchObject({ img: "mine.png", system: { status: "INACTIVE", hardware: { power: 60, tons: 6, tonnage: { percent: 3, tonCalc: "pcByHull", powerCalc: "fixedPower" } } } });
    expect(named("Evade/2").system.status).toBe("RUNNING");
    expect(named("Low Berth").system.quantity).toBe(8);
    expect(ownPlans(rowOf(catalog, "actors", "The Lark"))).toEqual([]);
  });

  it("later removes only what it added itself", async () => {
    await makeShip();
    const files = larkFiles();
    await importRows(files, await catalogOf(files), "actors", ["The Lark"], own);
    const less = { ...files, "wiki/pages/Lark.md": files["wiki/pages/Lark.md"].replace(/  - \{ name: (Low Berth|M-Drive).*\n/g, "") }, catalog = await catalogOf(less);
    expect(ownPlans(rowOf(catalog, "actors", "The Lark"))[0].plan.changes).toEqual(["removes Low Berth"]);
    await importRows(less, catalog, "actors", ["The Lark"], own);
    expect(first().items.map((item) => item.name)).toEqual(["Pilot", "M-Drive", "Computer/15fib", "Secret Hold", "Evade/2"]);
  });

  it("leaves everything alone unless asked, and never uses a merely similar name", async () => {
    await makeShip();
    const files = larkFiles(), catalog = await catalogOf(files), before = JSON.stringify([first().system, first().items]);
    await importRows(files, catalog, "actors", ["The Lark"]);
    await importRows(files, catalog, "actors", ["The Lark"], { replaceStats: true });
    expect(JSON.stringify([first().system, first().items])).toBe(before);
    expect(ownPlans({ ...rowOf(catalog, "actors", "The Lark"), status: "unclear" })).toEqual([]);
  });

  it("changes a person's stated stats only, and keeps their gear, damage and everything the page leaves out", async () => {
    const files = mara("age: 34\ncharacteristics: { STR: 9 }\nskills: { Medic: 2, Basket Weaving: 1 }\nweapons: { Knife: \"1D, Melee\", Pistol: \"3D, 10\" }\narmour: { Cloth: 8 }");
    const base = CONFIG.MGT2, skills = base.getDefaultSkills();
    Object.assign(skills.medic, { value: 1, trained: true, notes: "mine" });
    Object.assign(skills.admin, { value: 1, trained: true });
    await foundry.documents.Actor.implementation.create({ name: "Mara", type: "traveller", system: {
      characteristics: { ...structuredClone(base.CHARACTERISTICS), DEX: { value: 11, current: 11 } }, skills, hits: { value: 20, max: 25, damage: 5 }, damage: { END: { value: 5 } },
      sophont: { age: 18, species: "Vargr", homeworld: "Lair" }, finance: { cash: 900 } },
      items: [{ name: "Pistol", type: "weapon", system: { weapon: { damage: "2D6", range: 10, ammo: 4 } } }, { name: "Cloth", type: "armour", system: { armour: { protection: 5 } } }, { name: "Lucky Coin", type: "item", system: {} }, { name: "Navy", type: "term", system: {} }] });
    const catalog = await catalogOf(files), [{ plan }] = ownPlans(rowOf(catalog, "actors", "Mara"));
    expect(plan.changes).toEqual(["STR 7 to 9", "Medic 1 to 2", "removes Admin", "age 18 to 34", "Pistol: damage 2D6 to 3D6", "Cloth: protection 5 to 8", "adds Knife"].sort((a, b) => plan.changes.indexOf(a) - plan.changes.indexOf(b)));
    expect(plan.kept).toEqual(["Lucky Coin"]);
    const report = await importRows(files, catalog, "actors", ["Mara"], own), { system, items } = first();
    expect(report.notes.join()).toContain("Basket Weaving");
    expect(system.characteristics).toMatchObject({ STR: { value: 9 }, DEX: { value: 11 } });
    expect(system).toMatchObject({ hits: { value: 22, max: 27, damage: 5 }, damage: { END: { value: 5 } }, sophont: { age: 34, species: "Vargr", homeworld: "Lair" }, finance: { cash: 900 } });
    expect(system.skills.medic).toMatchObject({ value: 2, trained: true, notes: "mine" });
    expect(system.skills.admin.trained).toBe(false);
    expect(items.map((item) => item.name)).toEqual(["Pistol", "Cloth", "Lucky Coin", "Navy", "Knife"]);
    expect(items[0].system.weapon).toMatchObject({ damage: "3D6", ammo: 4 });
    expect(ownPlans(rowOf(catalog, "actors", "Mara"))).toEqual([]);
  });

  it("keeps skills when the page lists none, and has nothing to do right after sending", async () => {
    const files = mara("characteristics: { STR: 9 }"), skills = CONFIG.MGT2.getDefaultSkills();
    Object.assign(skills.admin, { value: 1, trained: true });
    await foundry.documents.Actor.implementation.create({ name: "Mara", type: "npc", system: { characteristics: structuredClone(CONFIG.MGT2.CHARACTERISTICS), skills } });
    await importRows(files, await catalogOf(files), "actors", ["Mara"], own);
    expect(first().system.skills.admin).toMatchObject({ value: 1, trained: true });
    const catalog = await catalogOf(files), rows = send.sendRows(world.actors, catalog);
    await send.sendToWiki(rows, { snapshot: memoryRepo(files), wiki });
    expect(ownPlans(rowOf(await catalogOf(files), "actors", "Mara"))).toEqual([]);
  });

  it("gives new systems figures that survive opening their form in Foundry", () => {
    const { items } = ship.shipActor({ tons: 200, systems: [{ name: "Life Support", power: 10 }, { name: "Plant", kind: "power", rating: 150, tons: 10, cost: 10 }, { name: "Plate", kind: "armour", rating: 4, tons: 10, cost: 2 }] });
    const [life, plant, plate] = items.map((item) => item.system.hardware);
    expect(life).toMatchObject({ power: 10, powerPerTon: 10, tonnage: { powerCalc: "fixedPower" } });
    expect([plant.rating / plant.powerPerTon, plant.tonnage.cost * plant.tons]).toEqual([10, 10]);
    expect([plate.rating * 200 * plate.tonnage.percent / 100, plate.tonnage.cost * plate.tons]).toEqual([10, 2]);
    // Small and oddly shaped hulls need more armour, which the system adds itself.
    CONFIG.MGT2.SHIP_CONFIGURATION = { streamlined: { armour: 1.25 } };
    const [boat] = ship.shipActor({ tons: 20, configuration: "Streamlined", systems: [{ name: "Plate", kind: "armour", rating: 4, tons: 3 }] }).items;
    expect(4 * 20 * boat.system.hardware.tonnage.percent * 1.25 * 3 / 100).toBeCloseTo(3);
  });
});

describe("0.3.0: sending stats to the wiki", () => {
  const sendAll = async (files, names) => {
    const catalog = await catalogOf(files), rows = send.sendRows(world.actors, catalog).filter((row) => names.includes(row.name));
    await send.sendToWiki(rows, { snapshot: memoryRepo(files), wiki });
    const after = await catalogOf(files);
    await send.markSent(rows, catalog, after);
    return after;
  };

  it("finds nothing to send straight after an import, whatever style the sheet is in", async () => {
    const files = { ...mara("characteristics: { STR: 5, DEX: 6, END: 7, INT: 8, EDU: 9, SOC: 3 }\nskills: { Electronics: 0, Electronics (Computers): 2, Heavy Weapons (Man Portable): 1, Language (Anglic): 1, Riding: 2 }\nweapons: { Pistol: \"3D-3, 10, TL6\", Baton: \"1D, Melee\" }\narmour: { Cloth: \"8, TL10\" }\ngear: { Medkit: \"2, dented\", Rope: \"\" }"), ...larkFiles(), };
    files["wiki/pages/Mara.md"] = mara("characteristics: { STR: 5, DEX: 6, END: 7, INT: 8, EDU: 9, SOC: 3 }\nskills: { Electronics: 0, Electronics (Computers): 2, Heavy Weapons (Man Portable): 1, Language (Anglic): 1, Riding: 2 }\nweapons: { Pistol: \"3D-3, 10, TL6\", Baton: \"1D, Melee\" }\narmour: { Cloth: \"8, TL10\" }\ngear: { Medkit: \"2, dented\", Rope: \"\" }")["wiki/pages/Mara.md"];
    const catalog = await catalogOf(files);
    await importRows(files, catalog, "actors", ["Mara", "The Lark"]);
    expect(send.sendRows(world.actors, catalog).map((row) => [row.name, row.changes])).toEqual([["Mara", []], ["The Lark", []]]);
  });

  it("changes only the stat block, keeps it hidden, and leaves nothing to import afterwards", async () => {
    const files = mara("characteristics: { STR: 5, DEX: 7, END: 7, INT: 7, EDU: 7, SOC: 7 }\nskills: { Medic: 1 }\nnotes: Keep me"), original = files["wiki/pages/Mara.md"];
    await importRows(files, await catalogOf(files), "actors", ["Mara"]);
    first().system.characteristics.STR.value = 6;
    Object.assign(first().system.skills.medic, { value: 2 });
    Object.assign(first().system.skills.guncombat, { trained: true });
    first().system.skills.guncombat.specialities.slug.value = 1;
    first().items = [{ id: "i1", name: "Odd ::: name ``` here", type: "weapon", system: { tl: 6, weapon: { damage: "3D6", range: 10 } } }];
    const rows = send.sendRows(world.actors, await catalogOf(files));
    expect(rows[0].changes).toEqual(["STR 5 to 6", "Medic 1 to 2", "Gun Combat (Slug) 1", "Odd name here"]);
    expect(rows[0]).toMatchObject({ open: false, publicPage: false });
    const after = await sendAll(files, ["Mara"]), sent = files["wiki/pages/Mara.md"];
    expect(sent.split("```")[0]).toBe(original.split("```")[0]);
    expect(sent.split("```").at(-1)).toBe(original.split("```").at(-1));
    expect(wiki.stripGmBlocks(sent)).not.toMatch(/Medic|Odd/);
    expect(after.actors.find((a) => a.name === "Mara").sheet).toMatchObject({ notes: "Keep me", skills: { Medic: 2, "Gun Combat (Slug)": 1 }, weapons: { "Odd name here": "3D, 10, TL6" } });
    expect(rowOf(after, "actors", "Mara").status).toBe("current");
    expect(send.sendRows(world.actors, after)[0].changes).toEqual([]);
  });

  it("adds a sheet in the open for a character and hidden for an NPC, and only for connected actors", async () => {
    const files = { ...base, "wiki/pages/Hero.md": page("Hero (Bo)", "Text", { type: "character" }).replace(/\n/g, "\r\n") }, Actor = foundry.documents.Actor.implementation;
    const system = () => ({ characteristics: { STR: { value: 8 } }, skills: { medic: { trained: true, value: 1 } }, sophont: { species: "Vilani", age: 18 } });
    for (const [name, type] of [["Hero", "traveller"], ["Draft", "npc"], ["Stranger", "npc"]]) await Actor.create({ name, type, system: system() });
    const catalog = await catalogOf(files);
    await importRows(files, catalog, "actors", ["Hero (Bo)", "Draft"]);
    expect(send.sendRows(world.actors, catalog).map((row) => [row.name, row.open, row.publicPage])).toEqual([["Draft", false, false], ["Hero", true, true]]);
    const after = await sendAll(files, ["Hero", "Draft"]);
    expect(wiki.stripGmBlocks(files["wiki/pages/Hero.md"])).toContain("Medic: 1");
    expect(files["wiki/pages/Hero.md"]).not.toMatch(/[^\r]\n|Vilani/);
    expect(wiki.stripGmBlocks(files["wiki/pages/Draft.md"])).not.toContain("Medic");
    expect(after.actors.find((a) => a.name === "Draft").sheet.skills).toEqual({ Medic: 1 });
  });

  it("will not overwrite a stat block it cannot read", async () => {
    const files = { ...base, "wiki/pages/Draft.md": page("Draft", "```traveller-sheet\nskills: [ {\n```") };
    await foundry.documents.Actor.implementation.create({ name: "Draft", type: "npc", system: { skills: {} } });
    await importRows(files, await catalogOf(files), "actors", ["Draft"]);
    await expect(sendAll(files, ["Draft"])).rejects.toThrow("could not be read");
  });

  it("saves one commit to the right branch, and refuses if the page moved on", async () => {
    const calls = [];
    let blob = "b1", refuse = false;
    const fetcher = async (url, options = {}) => {
      const call = `${options.method ?? "GET"} ${url.replace("https://api.github.com/repos/gm/x", "")}`;
      calls.push([call, options.body && JSON.parse(options.body)]);
      if (refuse && options.method) return { ok: false, status: refuse };
      const body = /\/commits\/HEAD/.test(call) ? { sha: "h0", commit: { tree: { sha: "t0" } } } : /ref\/heads/.test(call) ? { object: { sha: "h1" } } : /git\/commits\/h1/.test(call) ? { tree: { sha: "t1" } }
        : /git\/trees\/t/.test(call) ? { tree: [{ path: "wiki/pages/A.md", type: "blob", sha: blob }] } : /POST/.test(call) ? { sha: /trees/.test(call) ? "t2" : "c2" } : { default_branch: "main" };
      return { ok: true, json: async () => body };
    };
    const snapshot = await RepoSnapshot.open({ repo: "gm/x", branch: "", token: "secret", fetcher }), changes = new Map([["wiki/pages/A.md", "new"]]);
    calls.length = 0;
    expect(await snapshot.commitFiles(changes, "msg", "")).toBe("c2");
    expect(calls.filter(([, body]) => body)).toEqual([
      ["POST /git/trees", { base_tree: "t1", tree: [{ path: "wiki/pages/A.md", mode: "100644", type: "blob", content: "new" }] }],
      ["POST /git/commits", { message: "msg", tree: "t2", parents: ["h1"] }],
      ["PATCH /git/refs/heads/main", { sha: "c2", force: false }]
    ]);
    refuse = 403;
    await expect(snapshot.commitFiles(changes, "msg", "main")).rejects.toThrow("read and write access");
    refuse = 422;
    await expect(snapshot.commitFiles(changes, "msg", "main")).rejects.toThrow("Nothing was sent");
    refuse = false; blob = "someone-else"; calls.length = 0;
    await expect(snapshot.commitFiles(changes, "msg", "main")).rejects.toThrow("A.md");
    expect(calls.some(([, body]) => body)).toBe(false);
  });
});

describe("Traveller skills", () => {
  const skills = { medic: {}, jackofalltrades: {}, athletics: { specialities: { dexterity: {}, strength: {} } }, heavyweapons: { specialities: { portable: {} } }, electronics: { specialities: { remoteOps: {} } } };

  it("keeps the system's full skill list, which its sheets rely on", () => {
    const built = buildSkills([{ name: "Athletics", speciality: "Strength", level: 2 }], skills).skills;
    expect(built.athletics.trained).toBe(true);
    expect(built.athletics.specialities.dexterity.value).toBe(0);
    expect(built.athletics.specialities.strength.value).toBe(2);
    expect(built.medic.trained).toBe(false);
  });

  it("reads both sheet styles and tells level 0 from untrained", () => {
    const built = buildSkills({ Medic: 0, "Jack-of-All-Trades": "", "Heavy Weapons (Man Portable)": 1, "Electronics (Remote Ops)": 2, "Juggling": 1 }, skills);
    expect(built.skills.medic).toMatchObject({ value: 0, trained: true });
    expect(built.skills.jackofalltrades.trained).toBe(false);
    expect(built.skills.heavyweapons.specialities.portable.value).toBe(1);
    expect(built.skills.electronics.specialities.remoteOps.value).toBe(2);
    expect(built.unknown).toEqual(["Juggling 1"]);
  });
});

describe("scenes", () => {
  it.each([[true, "levels"], [false, "background"]])("stores map art where this Foundry version expects it (levels: %s)", async (levels, key) => {
    world = installFakeFoundry({ levels });
    await importRows(base, await catalogOf(base), "scenes", ["Port"]);
    const scene = [...world.scenes][0], src = levels ? [...scene.levels][0].background.src : scene.background.src;
    expect(scene[key]).toBeTruthy();
    expect(world.uploads.has(src)).toBe(true);
    const [note] = [...scene.notes];
    expect(note).toMatchObject({ x: 500, y: 200, text: "Dock", entryId: journal("The Dock").id });
  });

  it("leaves dragged pins, your own notes and tokens alone when the map changes", async () => {
    await importRows(base, await catalogOf(base), "scenes", ["Port"]);
    const scene = [...world.scenes][0], [pin] = [...scene.notes];
    pin.x = 777;
    scene.notes.set("mine", { id: "mine", text: "GM note" });
    scene.tokens = ["token"];
    const map = { name: "Port", image: "Port.png", pins: [{ x: 0.1, y: 0.1, pageSlug: "The-Dock", label: "Dock" }, { x: 0.9, y: 0.9, pageSlug: "Mara", label: "Mara" }] };
    const files = { ...base, "wiki/maps/Port.json": JSON.stringify(map) };
    await importRows(files, await catalogOf(files), "scenes", ["Port"]);
    expect(pin.x).toBe(777);
    expect(scene.notes.size).toBe(3);
    expect(scene.tokens).toEqual(["token"]);
  });
});

describe("GitHub", () => {
  it("accepts the usual ways of writing a repository", () => {
    for (const text of ["avorial/world", "https://github.com/avorial/world", "github.com/avorial/world.git", "git@github.com:avorial/world.git"]) {
      expect(parseRepo(text)).toEqual({ repo: "avorial/world", branch: "" });
    }
    expect(parseRepo("https://github.com/avorial/world/tree/dev")).toEqual({ repo: "avorial/world", branch: "dev" });
    expect(parseRepo("nonsense")).toBeNull();
  });

  it("reads pages by commit so a cached copy is never used, and only sends a token to GitHub's API", async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push([url, init?.headers?.Authorization]);
      const json = url.includes("/commits/") ? { sha: "abc", commit: { tree: { sha: "t1" } } } : { tree: [{ type: "blob", path: "wiki/pages/A.md", sha: "s1" }] };
      return { ok: true, json: async () => json, text: async () => "body" };
    };
    const open = await RepoSnapshot.open({ repo: "a/b", branch: "", token: "", fetcher });
    await open.text("wiki/pages/A.md");
    expect(calls.at(-1)).toEqual(["https://raw.githubusercontent.com/a/b/abc/wiki/pages/A.md", undefined]);
    const closed = await RepoSnapshot.open({ repo: "a/b", branch: "", token: "secret", fetcher });
    await closed.text("wiki/pages/A.md");
    expect(calls.at(-1)).toEqual(["https://api.github.com/repos/a/b/git/blobs/s1", "Bearer secret"]);
  });
});

describe("the download", () => {
  const zip = readFileSync(path.resolve(moduleDir, "../campaignrepo-bridge.zip"));
  const files = new Map();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18), nameLength = zip.readUInt16LE(at + 26), start = at + 30 + nameLength;
    files.set(zip.toString("utf8", at + 30, start), inflateRawSync(zip.subarray(start, start + size)).toString("utf8"));
    at = start + size;
  }

  it("contains exactly the current module files (run `npm run build:foundry` if this fails)", () => {
    const disk = readdirSync(moduleDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.relative(moduleDir, path.join(e.parentPath, e.name)).replaceAll("\\", "/"));
    expect([...files.keys()].sort()).toEqual(disk.sort());
    for (const name of disk) expect(files.get(name) === readFileSync(path.join(moduleDir, name), "utf8").replace(/\r\n/g, "\n"), name).toBe(true);
  });

  it("only styles its own content, so it cannot restyle Foundry", () => {
    const css = files.get("styles/wiki.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{};]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(500);
    expect(selectors.filter((s) => !s.startsWith(".campaignrepo-page"))).toEqual([]);
  });
});
