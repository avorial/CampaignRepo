// @ts-nocheck -- exercises the plain-JavaScript Foundry module through an in-memory Foundry.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { installFakeFoundry, memoryRepo } from "./helpers/fake-foundry.mjs";

const moduleDir = path.resolve(__dirname, "../foundry/campaignrepo-bridge");
let wiki, buildCatalog, compare, Importer, parseRepo, RepoSnapshot, matchByName, buildSkills, travellerActor, world;

beforeAll(async () => {
  // The shipped browser bundle looks for a window when it loads.
  const { window } = new JSDOM("");
  Object.assign(globalThis, { window, document: window.document });
  wiki = await import("../foundry/campaignrepo-bridge/scripts/vendor/renderer.mjs");
  ({ buildCatalog } = await import("../foundry/campaignrepo-bridge/scripts/catalog.mjs"));
  ({ compare } = await import("../foundry/campaignrepo-bridge/scripts/compare.mjs"));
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
