import { MODULE_ID, hash } from "./ids.mjs";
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
      if (flags.hash === entry.hash) return { ...row, status: kind === "actors" && lacksTokenPicture(doc, flags) ? "update" : "current" };
      const edited = fingerprint[kind] && flags.local !== fingerprint[kind](doc, entry);
      return { ...row, status: edited ? "edited" : "update" };
    }
    if (connected.has(id)) return { ...row, status: "current", docs: connected.get(id) };
    if (linked.has(entry.slug)) return { ...row, status: "link", docs: linked.get(entry.slug) };
    if (ambiguous.has(entry.slug)) return { ...row, status: "unclear", docs: ambiguous.get(entry.slug) };
    return { ...row, status: "new" };
  });
}
