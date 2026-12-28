import { MODULE_ID, stableId } from "./ids.mjs";
import { mediaTarget, repoFolder } from "./catalog.mjs";
import { fingerprint, isStockPicture, staleSceneTokens, tokenPicture } from "./compare.mjs";
import { pooled } from "./github.mjs";
import { applyPlan, ownPlans } from "./own.mjs";
import { shipActor } from "./ship.mjs";
import { isBlank, travellerActor } from "./traveller.mjs";

const flagged = (data) => ({ [MODULE_ID]: data });
const escapeHtml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const CATEGORY_NAMES = { npc: "NPCs", character: "Characters", lore: "Lore", clue: "Clues", vehicle: "Vehicles", creature: "Creatures" };
const categoryName = (type) => CATEGORY_NAMES[type] ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}${/s$/.test(type) ? "" : "s"}`.replace(/ys$/, "ies");

/** Where each game system keeps the free-text description. */
const DESCRIPTION_PATHS = {
  mgt2e: { Actor: "system.description", Item: "system.description" },
  dnd5e: { Actor: "system.details.biography.value", Item: "system.description.value" },
  pf2e: { Actor: null, Item: "system.description.value" }
};
const TYPE_CHOICES = {
  character: ["traveller", "character", "pc", "player", "investigator"],
  npc: ["npc", "adversary", "character"],
  creature: ["creature", "monster", "npc", "character"],
  vehicle: ["vehicle", "ship", "npc", "character"],
  spacecraft: ["spacecraft", "starship", "ship", "vehicle", "npc", "character"],
  item: ["item", "equipment", "gear", "loot", "object"]
};

export function pickType(entry, available) {
  let key = entry.ship ? "spacecraft" : entry.type;
  if (key === "vehicle") {
    const text = [entry.name, entry.summary, ...entry.tags].join(" ").toLowerCase();
    if (/\b(ship|starship|spaceship|spacecraft|trader|freighter|jump)\b/.test(text) && !/\b(undersea|submarine|submersible|minisub|ocean)\b/.test(text)) key = "spacecraft";
  }
  const usable = available.filter((type) => type !== "base");
  return TYPE_CHOICES[key]?.find((type) => usable.includes(type)) ?? usable[0];
}

const getPath = (object, path) => path?.split(".").reduce((value, key) => value?.[key], object);
function setPath(object, path, value) {
  const keys = path.split("."), last = keys.pop();
  keys.reduce((target, key) => target[key] ??= {}, object)[last] = value;
}

export class Importer {
  constructor(catalog, snapshot, { onProgress = () => {} } = {}) {
    Object.assign(this, { catalog, snapshot, onProgress });
    this.repo = catalog.repo;
    this.report = { created: 0, updated: 0, linked: 0, journals: 0, filled: 0, replaced: 0, tokens: 0, newerStats: [], problems: [], notes: [], noStats: [] };
    this.fallbackMedia = new Map();
  }

  /**
   * Bring in the chosen rows. `withJournals` also adds the wiki pages they point
   * to, `replaceStats` overwrites the stats of actors this module made,
   * `replaceOwn` brings actors made by hand in line with the wiki, and
   * `sceneTokens` gives tokens on scenes the current picture.
   */
  async run(rows, { withJournals = true, journalRows = [], replaceStats = false, replaceOwn = false, sceneTokens = false } = {}) {
    Object.assign(this, { replaceStats, replaceOwn, sceneTokens });
    const bySlug = new Map(journalRows.map((row) => [row.entry.slug, row]));
    const kind = rows[0]?.kind;
    let journals = kind === "journals" ? rows : [];
    if (withJournals && kind !== "journals") {
      const wanted = new Set(rows.flatMap((row) => kind === "scenes" ? row.entry.pins.map((pin) => pin.slug) : [row.entry.slug]));
      // Pages edited by hand are left for the person to choose from the Journals list.
      journals = [...wanted].map((slug) => bySlug.get(slug)).filter((row) => row && ["new", "update"].includes(row.status));
    }
    const main = kind === "journals" ? [] : rows;
    const media = new Set([...journals.flatMap((row) => row.entry.media), ...main.filter((row) => row.status !== "link" && !this.#byHand(row)).flatMap((row) => row.entry.media ?? [])]);
    if (kind === "tables") media.clear();
    await this.#uploadMedia([...media]);
    for (const [index, row] of journals.entries()) {
      this.onProgress(`Journal ${index + 1} of ${journals.length}: ${row.name}`);
      await this.#attempt(row, () => this.#journal(row, kind !== "journals"));
    }
    const write = { scenes: this.#scene, actors: this.#actorOrItem, items: this.#actorOrItem, tables: this.#table }[kind];
    for (const [index, row] of main.entries()) {
      this.onProgress(`${index + 1} of ${main.length}: ${row.name}`);
      await this.#attempt(row, () => write.call(this, row));
    }
    const { noStats, notes, filled, replaced, tokens, newerStats } = this.report;
    if (replaced) notes.push(`${replaced} had ${replaced === 1 ? "its" : "their"} stats replaced with the wiki's.`);
    if (tokens) notes.push(`${tokens} token${tokens === 1 ? "" : "s"} on scenes got the new picture.`);
    if (newerStats.length) notes.push(`The wiki has newer stats for ${newerStats.join(", ")}. Yours were kept. To use the wiki's, tick "Replace their stats with the wiki's" and import again.`);
    if (filled) notes.push(`${filled} that still had blank stats ${filled === 1 ? "was" : "were"} filled in from the wiki.`);
    if (noStats.length) notes.push(`${noStats.length} came in with the game system's default stats, because their wiki pages have no stat block this module can read: ${noStats.join(", ")}.`);
    return this.report;
  }

  async #attempt(row, work) {
    try { await work(); }
    catch (error) {
      console.error(`${MODULE_ID} | ${row.name}`, error);
      this.report.problems.push(`${row.name}: ${error.message}`);
    }
  }

  #count(row, extra) {
    if (extra) this.report.journals++;
    else this.report[row.docs.length && row.status !== "unclear" ? "updated" : "created"]++;
  }

  /* ---------- media ---------- */

  async #uploadMedia(paths) {
    if (!paths.length) return;
    const Picker = foundry.applications.apps.FilePicker.implementation, folder = repoFolder(this.repo);
    const present = new Set();
    try {
      const [parent] = folder.split("/");
      for (const [inside, dir] of [["", parent], [parent, folder]]) {
        const { dirs } = await Picker.browse("data", inside);
        if (!dirs.map(decodeURIComponent).includes(dir)) await Picker.createDirectory("data", dir);
      }
      const listing = await Picker.browse("data", folder);
      for (const file of listing.files) present.add(decodeURIComponent(file).split("/").at(-1));
    } catch (error) {
      this.report.problems.push(`Pictures could not be saved in Foundry's ${folder} folder (${error.message}).`);
    }
    const known = { ...game.settings.get(MODULE_ID, "media") };
    let done = 0;
    await pooled(paths, 4, async (path) => {
      const target = mediaTarget(this.repo, path.slice("wiki/media/".length)), name = target.split("/").at(-1), sha = this.snapshot.files.get(path);
      if (!(present.has(name) && known[target] === sha)) {
        try {
          const blob = await this.snapshot.blob(path);
          const type = blob.type && !/^(text\/plain|application\/octet-stream)/.test(blob.type) ? blob.type : mimeType(name);
          const saved = await Picker.upload("data", folder, new File([blob], name, { type }), {}, { notify: false });
          if (!saved?.path) throw new Error("Foundry refused the file");
          known[target] = sha;
        } catch (error) {
          this.report.problems.push(`Picture ${path.split("/").at(-1)}: ${error.message}. ${this.snapshot.token ? "It will be missing." : "It will load from GitHub instead."}`);
          if (!this.snapshot.token) this.fallbackMedia.set(target, this.snapshot.rawUrl(path));
        }
      }
      this.onProgress(`Pictures: ${++done} of ${paths.length}`);
    });
    await game.settings.set(MODULE_ID, "media", known);
  }

  #src(target) { return this.fallbackMedia.get(target) ?? target; }

  #html(html) {
    for (const [target, url] of this.fallbackMedia) html = html.replaceAll(`"${target}"`, `"${url}"`);
    return html;
  }

  /* ---------- folders ---------- */

  async #folder(type, category) {
    const root = await this.#ensureFolder(type, this.catalog.name, null, "root");
    return category ? this.#ensureFolder(type, categoryName(category), root, category) : root;
  }

  async #ensureFolder(type, name, parent, key) {
    const id = stableId(this.repo, "folder", type, key);
    if (!game.folders.get(id)) await foundry.documents.Folder.implementation.create({ _id: id, name, type, folder: parent }, { keepId: true });
    return id;
  }

  /* ---------- journals ---------- */

  async #journal(row, extra) {
    const { entry } = row, Journal = foundry.documents.JournalEntry.implementation;
    const { NONE, OBSERVER, INHERIT } = CONST.DOCUMENT_OWNERSHIP_LEVELS;
    const access = entry.visible ? OBSERVER : NONE;
    const text = (html) => ({ format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML, content: this.#html(html) });
    const main = { _id: entry.pageId, name: entry.name, type: "text", sort: 0, text: text(entry.playerHtml) };
    const gm = entry.gmHtml && { _id: entry.gmPageId, name: "GM Notes", type: "text", sort: 100000, text: text(entry.gmHtml), ownership: { default: NONE } };
    const flags = { repo: this.repo, slug: entry.slug, hash: entry.hash, parts: entry.parts, access };
    let doc = row.docs[0];
    if (!doc) {
      doc = await Journal.create({
        _id: entry.entryId, name: entry.name, folder: await this.#folder("JournalEntry", entry.type), ownership: { default: access },
        flags: flagged(flags), pages: [{ ...main, ownership: { default: INHERIT } }, ...(gm ? [gm] : [])]
      }, { keepId: true });
    } else {
      const before = doc.flags[MODULE_ID].access;
      const change = { name: entry.name };
      // A GM who opened or hid this journal by hand keeps that choice.
      if (doc.ownership.default === before) change["ownership.default"] = access;
      await doc.update(change);
      const pages = [main, ...(gm ? [gm] : [])];
      const existing = pages.filter((page) => doc.pages.get(page._id)).map(({ _id, name, text }) => _id === entry.pageId ? { _id, name, text } : { _id, text });
      const missing = pages.filter((page) => !doc.pages.get(page._id));
      if (existing.length) await doc.updateEmbeddedDocuments("JournalEntryPage", existing);
      if (missing.length) await doc.createEmbeddedDocuments("JournalEntryPage", missing, { keepId: true });
      if (!gm && doc.pages.get(entry.gmPageId)) await doc.deleteEmbeddedDocuments("JournalEntryPage", [entry.gmPageId]);
    }
    // Foundry tidies HTML as it saves, so remember what was stored, not what was sent.
    await doc.update({ [`flags.${MODULE_ID}`]: { ...flags, local: fingerprint.journals(doc, entry) } });
    this.#count(row, extra);
  }

  /* ---------- actors and items ---------- */

  #description(entry) {
    const journal = game.journal.get(entry.entryId);
    return [entry.summary && `<p>${escapeHtml(entry.summary)}</p>`, journal && `<p>@UUID[${journal.uuid}]{Open the wiki page}</p>`].filter(Boolean).join("");
  }

  /** Traveller stats for a page, or null when it has none or this is another game system. */
  #stats(entry, type) {
    const base = CONFIG.MGT2;
    const mark = (built) => ({ ...built, items: built.items.map((item) => ({ ...item, flags: flagged({ stats: true }) })) });
    if (game.system.id === "mgt2e" && type === "spacecraft" && entry.ship) return mark(shipActor(entry.ship));
    if (game.system.id !== "mgt2e" || !["traveller", "npc"].includes(type) || !entry.sheet || !base?.getDefaultSkills) return null;
    const built = travellerActor(entry.sheet, type, { characteristics: base.CHARACTERISTICS, skills: base.getDefaultSkills() });
    if (built.unknown.length) this.report.notes.push(`${entry.name}: these skills are not in the Traveller system and were left out: ${built.unknown.join(", ")}.`);
    return mark(built);
  }

  /** Overwrite an actor's stats and the items that came with them. Anything else it carries stays. */
  async #replaceStats(doc, built) {
    const incoming = new Set(built.items.map((item) => `${item.type}|${item.name}`));
    const old = [...(doc.items ?? [])].filter((item) => item.flags?.[MODULE_ID]?.stats || incoming.has(`${item.type}|${item.name}`)).map((item) => item.id);
    // A speciality that only the actor has would otherwise survive with its old level.
    for (const [id, skill] of Object.entries(doc.system?.skills ?? {})) {
      const next = built.system.skills?.[id];
      for (const spec of Object.keys(skill?.specialities ?? {})) if (next && !next.specialities?.[spec]) (next.specialities ??= {})[spec] = { value: 0, trained: false };
    }
    if (old.length) await doc.deleteEmbeddedDocuments("Item", old);
    await doc.update({ system: built.system });
    if (built.items.length) await doc.createEmbeddedDocuments("Item", built.items);
  }

  /** True for an actor or item someone made in Foundry and later connected to the wiki. */
  #byHand(row) { return row.status === "current" && row.docs.length > 0 && !row.docs[0].flags?.[MODULE_ID]?.slug; }

  async #actorOrItem(row) {
    const { entry, kind } = row, isActor = kind === "actors", documentName = isActor ? "Actor" : "Item";
    const Doc = foundry.documents[documentName].implementation;
    if (row.status === "link" || this.#byHand(row)) {
      const plans = isActor && this.replaceOwn ? ownPlans(row) : [];
      if (row.status === "link") {
        for (const doc of row.docs) await doc.update({ [`flags.${MODULE_ID}`]: { repo: this.repo, linked: row.id, page: entry.slug, entryId: entry.entryId } });
        this.report.linked += row.docs.length - plans.length;
      }
      for (const { doc, plan } of plans) {
        await applyPlan(doc, plan);
        this.report.updated++;
        this.report.replaced++;
        this.report.notes.push(`${doc.name}: ${plan.changes.join("; ")}.`);
        if (plan.unknown.length) this.report.notes.push(`${doc.name}: these skills are not in the Traveller system and were left out: ${plan.unknown.join(", ")}.`);
      }
      return;
    }
    const path = DESCRIPTION_PATHS[game.system.id]?.[documentName] ?? null;
    const img = entry.img ? this.#src(entry.img) : null, description = this.#description(entry);
    const flags = { repo: this.repo, slug: entry.slug, page: entry.slug, entryId: entry.entryId, hash: entry.hash, parts: entry.parts, name: entry.name, img, description };

    const doc = row.status === "unclear" ? null : row.docs[0];
    if (doc) {
      // Change a field only while it still holds what the last import put there.
      const last = doc.flags[MODULE_ID], hadStats = last.parts?.stats, change = { [`flags.${MODULE_ID}`]: flags };
      if (doc.name === last.name) change.name = entry.name;
      if (img && (last.img ? doc.img === last.img : isStockPicture(doc.img))) change.img = img;
      if (isActor && img && (change.img || doc.img === img)) {
        // The token follows the picture unless someone gave it one of its own.
        const token = tokenPicture(doc), ours = last.token ?? last.img;
        if (token === ours || (!last.token && (token === doc.img || isStockPicture(token)))) {
          change["prototypeToken.texture.src"] = img;
          flags.token = img;
        } else flags.token = last.token ?? "";
      }
      if (path && (getPath(doc, path) ?? "") === (last.stored ?? last.description)) change[path] = description;
      await doc.update(change);
      if (path && change[path] !== undefined) await doc.update({ [`flags.${MODULE_ID}.stored`]: getPath(doc, path) ?? "" });
      // An actor that came in before its page had stats, and was never touched, gets them now.
      const blank = isActor && isBlank(doc, CONFIG.MGT2?.CHARACTERISTICS ?? {});
      const built = blank || (isActor && this.replaceStats) ? this.#stats(entry, doc.type) : null;
      if (built && !blank) {
        await this.#replaceStats(doc, built);
        this.report.replaced++;
      } else if (built) {
        await doc.update({ system: built.system });
        if (built.items.length) await doc.createEmbeddedDocuments("Item", built.items);
        this.report.filled++;
      } else if (isActor && hadStats && entry.parts.stats && hadStats !== entry.parts.stats) this.report.newerStats.push(doc.name);
      if (isActor && this.sceneTokens) {
        for (const { scene, tokens } of staleSceneTokens(game.scenes, doc, this.repo)) {
          await scene.updateEmbeddedDocuments("Token", tokens.map((token) => ({ _id: token.id, "texture.src": img })));
          this.report.tokens += tokens.length;
        }
      }
      this.#count(row);
      return;
    }

    const type = pickType(entry, Doc.TYPES);
    const data = { _id: row.id, name: entry.name, type, folder: await this.#folder(documentName, isActor ? entry.type : null), system: {}, flags: flagged(flags) };
    if (img) data.img = img;
    if (isActor) {
      if (img) data.flags[MODULE_ID].token = img;
      data.prototypeToken = { name: entry.name, actorLink: entry.type === "character", ...(img ? { texture: { src: img } } : {}) };
      const built = this.#stats(entry, type);
      if (built) Object.assign(data, { system: built.system, items: built.items });
      else if (["character", "npc"].includes(entry.type)) {
        this.report.noStats.push(entry.name);
      }
    }
    if (path) setPath(data, path, description);
    const created = await Doc.create(data, { keepId: true });
    if (path) await created.update({ [`flags.${MODULE_ID}.stored`]: getPath(created, path) ?? "" });
    this.#count(row);
  }

  /* ---------- scenes ---------- */

  async #scene(row) {
    const { entry } = row, Scene = foundry.documents.Scene.implementation, src = this.#src(entry.img);
    const doc = row.status === "unclear" ? null : row.docs[0];
    const usesLevels = "levels" in Scene.schema.fields; // Foundry 14 keeps scene art on a Level.
    let width = doc?.width, height = doc?.height;
    if (!doc) ({ width, height } = await imageSize(src));
    const size = Math.max(32, Math.round(Math.max(width, height) / 60));
    const note = (pin) => ({
      _id: pin.id, x: Math.round(pin.x * width), y: Math.round(pin.y * height), text: pin.label, global: true,
      entryId: pin.slug ? stableId(this.repo, "journal", pin.slug) : null, pageId: pin.slug ? stableId(this.repo, "page", pin.slug) : null,
      texture: { src: "icons/svg/book.svg" }, iconSize: size, fontSize: Math.min(128, Math.max(16, Math.round(size * 0.6))),
      flags: flagged({ pin: true, at: [Math.round(pin.x * width), Math.round(pin.y * height)] })
    });
    const flags = { repo: this.repo, slug: entry.slug, hash: entry.hash, parts: entry.parts, name: entry.name, img: src };

    if (doc) {
      const last = doc.flags[MODULE_ID], change = { [`flags.${MODULE_ID}`]: flags };
      if (doc.name === last.name) change.name = entry.name;
      await doc.update(change);
      // Only pins this module placed are touched, and pins that were dragged stay put.
      const mine = [...doc.notes].filter((n) => n.flags?.[MODULE_ID]?.pin), wanted = new Map(entry.pins.map((pin) => [pin.id, note(pin)]));
      const updates = mine.filter((n) => wanted.has(n.id)).map((n) => {
        const next = wanted.get(n.id), [x, y] = n.flags[MODULE_ID].at, moved = n.x !== x || n.y !== y;
        return { _id: n.id, entryId: next.entryId, pageId: next.pageId, flags: next.flags, ...(moved ? {} : { x: next.x, y: next.y }) };
      });
      const additions = [...wanted.values()].filter((n) => !doc.notes.get(n._id)), removals = mine.filter((n) => !wanted.has(n.id)).map((n) => n.id);
      if (updates.length) await doc.updateEmbeddedDocuments("Note", updates);
      if (additions.length) await doc.createEmbeddedDocuments("Note", additions, { keepId: true });
      if (removals.length) await doc.deleteEmbeddedDocuments("Note", removals);
      this.#count(row);
      return;
    }

    const created = await Scene.create({
      _id: entry.id, name: entry.name, width, height, padding: 0, navigation: false, tokenVision: false, folder: await this.#folder("Scene", null),
      grid: { type: CONST.GRID_TYPES.GRIDLESS }, ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      ...(usesLevels ? { initialLevel: entry.levelId, levels: [{ _id: entry.levelId, name: entry.name, background: { src } }] } : { background: { src } }),
      notes: entry.pins.map(note), flags: flagged(flags)
    }, { keepId: true });
    this.#count(row);
    try {
      const { thumb } = await created.createThumbnail();
      if (thumb) await created.update({ thumb });
    } catch (error) { console.warn(`${MODULE_ID} | no thumbnail for ${entry.name}`, error); }
  }

  /* ---------- roll tables ---------- */

  async #table(row) {
    const { entry } = row, Table = foundry.documents.RollTable.implementation;
    const results = entry.results.map(({ range, text }) => ({ type: "text", description: this.#html(text), range, weight: range[1] - range[0] + 1 }));
    const flags = { repo: this.repo, slug: entry.slug, hash: entry.hash };
    let doc = row.docs[0];
    if (doc) {
      await doc.update({ name: entry.name, formula: entry.formula });
      await doc.deleteEmbeddedDocuments("TableResult", [...doc.results].map((r) => r.id));
      await doc.createEmbeddedDocuments("TableResult", results);
    } else {
      doc = await Table.create({ _id: entry.id, name: entry.name, formula: entry.formula, replacement: true, displayRoll: true, results,
        folder: await this.#folder("RollTable", null), flags: flagged(flags) }, { keepId: true });
    }
    await doc.update({ [`flags.${MODULE_ID}`]: { ...flags, local: fingerprint.tables(doc) } });
    this.#count(row);
  }
}

function mimeType(name) {
  const types = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4", webm: "video/webm", pdf: "application/pdf" };
  return types[name.split(".").at(-1).toLowerCase()] ?? "application/octet-stream";
}

function imageSize(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth || 1920, height: image.naturalHeight || 1080 });
    image.onerror = () => reject(new Error("the map image could not be opened"));
    image.src = /^https?:/.test(src) ? src : foundry.utils.getRoute(src);
  });
}
