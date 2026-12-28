import { MODULE_ID, hash } from "./ids.mjs";
import { repoFolder } from "./catalog.mjs";
import { matchByName } from "./match.mjs";

export const KINDS = {
  scenes: { label: "Scenes", collection: "scenes", icon: "fa-map", blurb: "Maps, with pins linked to the wiki" },
  actors: { label: "Actors", collection: "actors", icon: "fa-user", blurb: "Characters, NPCs, creatures and vehicles" },
  items: { label: "Items", collection: "items", icon: "fa-suitcase", blurb: "Gear and objects from the wiki" },
  journals: { label: "Journals", collection: "journal", icon: "fa-book-open", blurb: "Any wiki page, with GM notes kept separate" },
  tables: { label: "Roll tables", collection: "tables", icon: "fa-table-list", blurb: "Dice tables found in wiki pages" }
};

/** What an importable document looks like right now, for spotting edits made in Foundry. */
export const fingerprint = {
  journals: (doc, entry) => {
    const page = doc.pages.get(entry.pageId), gm = doc.pages.get(entry.gmPageId);
    return hash([doc.name, page?.text?.content ?? null, gm?.text?.content ?? null]);
  },
  tables: (doc) => hash([doc.name, doc.formula, [...doc.results].map((r) => [[...r.range], r.description ?? ""]).sort((a, b) => a[0][0] - b[0][0])])
};

/** True for the pictures Foundry and game systems hand out themselves, which nobody chose. */
export const isStockPicture = (src) => !src || /^(icons\/svg|systems\/[^/]+\/icons)\//.test(src);
export const tokenPicture = (doc) => doc.prototypeToken?.texture?.src;

/** Before 0.2.1 an update gave an actor its picture but left the token without one. */
const lacksTokenPicture = (doc, flags) => Boolean(flags.img) && flags.token === undefined && doc.img === flags.img && isStockPicture(tokenPicture(doc));

const PART_NAMES = { name: "new name", summary: "summary changed", picture: "new picture", text: "text changed", gm: "GM notes changed",
  visible: "who can read it changed", pins: "pins changed", map: "new map picture (swap it by hand)" };

/** In a few words, what is different in the wiki since this was last imported. */
export function whatChanged(kind, entry, doc) {
  const flags = doc?.flags?.[MODULE_ID], now = entry.parts, was = flags?.parts;
  if (!now || !flags) return [];
  if (was) {
    const out = Object.keys(now).filter((key) => (now[key] ?? null) !== (was[key] ?? null))
      .map((key) => key !== "stats" ? PART_NAMES[key] : !was.stats ? "stats added" : now.stats ? "stats changed" : "stats removed");
    return out.length || kind !== "actors" ? out : lacksTokenPicture(doc, flags) ? ["token picture"] : out;
  }
  // Imported before 0.3.0, which did not record each part, so say only what is certain.
  if (kind !== "actors" && kind !== "items") return [];
  if (flags.hash === entry.hash) return ["token picture"];
  if (now.stats && flags.hash === hash([entry.name, entry.summary, now.picture])) return ["stats added"];
  return [flags.name !== entry.name && "new name", entry.img && !flags.img && "new picture"].filter(Boolean);
}

/** Tokens already on scenes that still show an old wiki picture or none. Hand-picked images are not included. */
export function staleSceneTokens(scenes, doc, repo) {
  const flags = doc.flags?.[MODULE_ID], img = flags?.img;
  if (!flags?.slug || !img || tokenPicture(doc) !== img) return [];
  const fromWiki = (src) => src.startsWith(`${repoFolder(repo)}/`) || src.startsWith(`https://raw.githubusercontent.com/${repo}/`);
  return [...scenes].flatMap((scene) => {
    const tokens = [...(scene.tokens ?? [])].filter((token) => token.actorId === doc.id && token.texture?.src !== img && (isStockPicture(token.texture?.src) || fromWiki(token.texture.src)));
    return tokens.length ? [{ scene, tokens }] : [];
  });
}

/**
 * Decide what each catalog entry would do. Statuses:
 *   new      not in this world yet
 *   update   changed in CampaignRepo since it was imported
 *   edited   changed in CampaignRepo AND by hand in Foundry; importing replaces the hand edits
 *   link     you already have one with this name; it is connected, not changed
 *   unclear  something here has the same or a similar name; importing adds a separate copy
 *   current  nothing to do
 */
export function compare(kind, entries, collection) {
  const docs = [...collection];
  const ours = new Map(docs.filter((d) => d.flags?.[MODULE_ID]?.slug).map((d) => [d.id, d]));
  const connected = new Map();
  for (const doc of docs) {
    const flags = doc.flags?.[MODULE_ID];
    if (flags?.linked) connected.set(flags.linked, [...(connected.get(flags.linked) ?? []), doc]);
  }
  const canLink = kind === "actors" || kind === "items" || kind === "scenes";
  const loose = docs.filter((d) => !ours.has(d.id) && !d.flags?.[MODULE_ID]?.linked);
  const { linked, ambiguous } = canLink ? matchByName(entries, loose) : { linked: new Map(), ambiguous: new Map() };
  // A scene that shares a map's name may use different art, so it is never adopted.
  if (kind === "scenes") for (const [slug, found] of linked) { ambiguous.set(slug, found); linked.delete(slug); }

  return entries.map((entry) => {
    const id = kind === "journals" ? entry.entryId : entry.id, doc = ours.get(id);
    const row = { kind, id, entry, name: entry.name, docs: doc ? [doc] : [] };
    if (doc) {
      const flags = doc.flags[MODULE_ID];
      const newerStats = flags.parts && entry.parts?.stats && flags.parts.stats !== entry.parts.stats;
      const changes = whatChanged(kind, entry, doc);
      if (flags.hash === entry.hash && !newerStats) return kind === "actors" && lacksTokenPicture(doc, flags) ? { ...row, changes, status: "update" } : { ...row, status: "current" };
      const edited = fingerprint[kind] && flags.local !== fingerprint[kind](doc, entry);
      return { ...row, changes, status: edited ? "edited" : "update" };
    }
    if (connected.has(id)) return { ...row, status: "current", docs: connected.get(id) };
    if (linked.has(entry.slug)) return { ...row, status: "link", docs: linked.get(entry.slug) };
    if (ambiguous.has(entry.slug)) return { ...row, status: "unclear", docs: ambiguous.get(entry.slug) };
    return { ...row, status: "new" };
  });
}
