import { MODULE_ID } from "./ids.mjs";
import { shipDifferences, shipFromActor } from "./ship.mjs";
import { SPECIALITY_ALIASES, damageFormula, entries, readSkills, squash, toLevel } from "./traveller.mjs";

const NAMES = { guncombat: "Gun Combat", heavyweapons: "Heavy Weapons", vaccsuit: "Vacc Suit", jackofalltrades: "Jack-of-All-Trades",
  mDrive: "M-drive", jDrive: "J-drive", portable: "Man Portable", galanglic: "Anglic" };
const pretty = (id, own) => NAMES[id] ?? (own && !/^MGT2\./.test(own) ? own : id.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()));
/** Text from an actor must not be able to close the block, or the GM section, it is written into. */
const safe = (text) => String(text ?? "").replace(/`{3,}|:{3,}/g, "").replace(/\s+/g, " ").trim();
const plainText = (html) => safe(String(html ?? "").replace(/<[^>]*>/g, " "));
const filled = (raw) => raw && (Array.isArray(raw) ? raw.length : typeof raw === "object" && Object.keys(raw).length);

function skillsFromActor(skills, existing) {
  const found = [];
  for (const [id, skill] of Object.entries(skills ?? {})) {
    if (id === "untrained" || !skill) continue;
    const name = safe(pretty(id, skill.label)), level = toLevel(skill.value) ?? 0;
    const specs = Object.entries(skill.specialities ?? {}).filter(([, spec]) => spec && (spec.trained || toLevel(spec.value) > 0));
    for (const [specId, spec] of specs) found.push([`${name} (${safe(pretty(specId, spec.label))})`, toLevel(spec.value) ?? 0]);
    if (level > 0 || (skill.trained && !specs.length)) found.push([name, level]);
  }
  // Skills Foundry has no place for are kept as the wiki has them.
  for (const { name, speciality, level } of readSkills(existing)) {
    if (!skills?.[squash(name)]) found.push([speciality ? `${name} (${speciality})` : name, level]);
  }
  return Object.fromEntries(found.sort(([a, x], [b, y]) => y - x || a.localeCompare(b)));
}

const wording = ({ quantity, parts }) => [quantity, ...parts].filter((part) => part !== undefined && part !== null && part !== "").join(", ");

/** Current weapons, armour or gear, keeping the wiki's own wording for anything that has not changed. */
function gearFrom(items, existing, same, describe) {
  const known = new Map(existing.map((entry) => [squash(entry.name), entry]));
  return Object.fromEntries(items.map((item) => {
    const old = known.get(squash(item.name));
    return [safe(item.name), old && same(item, old) ? wording(old) : safe(describe(item))];
  }));
}

/** The stat sheet for a Traveller or NPC actor, laid over whatever the wiki page already says. */
export function sheetFromActor(actor, existing = {}) {
  const { system, items = [] } = actor.toObject?.() ?? actor, sheet = { ...existing }, of = (type) => [...items].filter((item) => item.type === type);
  sheet.name ||= safe(actor.name);
  const who = system.sophont ?? {};
  // The system starts everyone as an 18-year-old Vilani, so those two say nothing.
  if (!sheet.species && who.species && who.species !== "Vilani") sheet.species = safe(who.species);
  if (!sheet.age && Number(who.age) && Number(who.age) !== 18) sheet.age = Number(who.age);
  if (!sheet.career && who.profession) sheet.career = safe(who.profession);
  if (!sheet.homeworld && who.homeworld) sheet.homeworld = safe(who.homeworld);
  const characteristics = { ...(existing.characteristics ?? {}) };
  for (const key of ["STR", "DEX", "END", "INT", "EDU", "SOC", "PSI"]) {
    const value = toLevel(system.characteristics?.[key]?.value);
    if (value !== null && (key !== "PSI" || value > 0 || existing.characteristics?.PSI != null)) characteristics[key] = value;
  }
  sheet.characteristics = characteristics;
  sheet.skills = skillsFromActor(system.skills, existing.skills);
  const tl = (item) => Number(item.system?.tl) ? `TL${Number(item.system.tl)}` : "";
  sheet.weapons = gearFrom(of("weapon"), entries(existing.weapons), (item, old) => damageFormula(old.parts[0]) === damageFormula(item.system?.weapon?.damage), (item) => {
    const { damage, range, traits } = item.system?.weapon ?? {};
    return [String(damage ?? "").replace(/D6/i, "D").replace(/\s/g, ""), Number(range) ? Number(range) : "Melee", tl(item), traits].filter(Boolean).join(", ");
  });
  sheet.armour = gearFrom(of("armour"), entries(existing.armour), (item, old) => Number.parseInt(String(old.parts[0] ?? "").replace(/^\D+/, ""), 10) === Number(item.system?.armour?.protection),
    (item) => [Number(item.system?.armour?.protection) || 0, tl(item)].filter((part) => part !== "").join(", "));
  const gearKey = ["gear", "equipment", "items"].find((key) => filled(existing[key])) ?? "gear", count = (item) => Number(item.system?.quantity) || 1;
  // A weapon or armour the wiki gives no numbers for is plain gear in Foundry. Leave it where the wiki lists it.
  const unnumbered = new Set();
  for (const key of ["weapons", "armour"]) for (const entry of entries(existing[key])) {
    if (!of("item").some((item) => squash(item.name) === squash(entry.name))) continue;
    unnumbered.add(squash(entry.name));
    sheet[key][safe(entry.name)] = wording(entry);
  }
  const gear = gearFrom(of("item").filter((item) => !unnumbered.has(squash(item.name))), ["equipment", "gear", "items"].flatMap((key) => entries(existing[key])),
    (item, old) => (Number.parseInt(old.quantity ?? old.parts[0], 10) || 1) === count(item), (item) => [count(item) > 1 ? count(item) : "", plainText(item.system?.notes)].filter(Boolean).join(", "));
  for (const key of ["equipment", "gear", "items"]) delete sheet[key];
  if (filled(gear)) sheet[gearKey] = gear;
  for (const key of ["weapons", "armour"]) if (!filled(sheet[key])) delete sheet[key];
  const cash = Number(system.finance?.cash);
  if (cash || existing.credits) sheet.credits = cash || 0;
  return sheet;
}

const skillMap = (raw) => {
  const map = new Map(readSkills(raw).map(({ name, speciality, level }) => {
    const spec = squash(speciality), known = squash(SPECIALITY_ALIASES[spec] ?? spec);
    return [spec ? `${squash(name)}.${known}` : squash(name), { label: speciality ? `${name} (${speciality})` : name, level }];
  }));
  // "Electronics 0" beside "Electronics (Computers) 1" says nothing extra.
  for (const [key, { level }] of map) if (!level && [...map.keys()].some((other) => other.startsWith(`${key}.`))) map.delete(key);
  return map;
};

/** What sending `after` would change, in words. Empty when the wiki already says the same. */
export function sheetDifferences(before, after) {
  const out = [], old = skillMap(before?.skills), next = skillMap(after.skills);
  for (const [key, value] of Object.entries(after.characteristics)) {
    const was = toLevel(before?.characteristics?.[key]);
    if (was !== value) out.push(was === null ? `${key} ${value}` : `${key} ${was} to ${value}`);
  }
  for (const [key, { label, level }] of next) if (old.get(key)?.level !== level) out.push(old.has(key) ? `${label} ${old.get(key).level} to ${level}` : `${label} ${level}`);
  for (const [key, { label }] of old) if (!next.has(key)) out.push(`removes ${label}`);
  const things = (sheet, keys) => new Map(keys.flatMap((key) => entries(sheet?.[key])).map((item) => [squash(item.name), `${item.name}|${wording(item)}`]));
  for (const keys of [["weapons"], ["armour"], ["equipment", "gear", "items"]]) {
    const [a, b] = [things(before, keys), things(after, keys)], name = (text) => text.split("|")[0];
    for (const [key, text] of b) if (a.get(key) !== text) out.push(a.has(key) ? `${name(text)} changed` : name(text));
    for (const [key, text] of a) if (!b.has(key)) out.push(`removes ${name(text)}`);
  }
  if (Number(before?.credits ?? 0) !== Number(after.credits ?? 0)) out.push(`Cr${after.credits}`);
  return out;
}

const KINDS = {
  "traveller-sheet": { heading: "Traveller Stats", read: "sheet", build: sheetFromActor, compare: sheetDifferences },
  "traveller-ship": { heading: "Ship Stats", read: "ship", build: shipFromActor, compare: shipDifferences }
};
const fenceFor = (type) => ({ traveller: "traveller-sheet", npc: "traveller-sheet", spacecraft: "traveller-ship" })[type];

/** Actors tied to a wiki page, with what the page would gain. */
export function sendRows(actors, catalog) {
  const bySlug = new Map(catalog.actors.map((entry) => [entry.slug, entry])), rows = [];
  for (const actor of actors) {
    const flags = actor.flags?.[MODULE_ID], fence = fenceFor(actor.type), entry = flags?.repo === catalog.repo && bySlug.get(flags.page ?? flags.slug);
    if (!entry || !fence) continue;
    const { read, build, compare } = KINDS[fence], before = entry[read], after = build(actor, before ?? { name: entry.name });
    // Characters and vessels show their stats on the page. Everyone else's stay in a GM block.
    const open = before ? entry.openStats : ["character", "vehicle"].includes(entry.type);
    rows.push({ id: actor.id, actor, entry, name: actor.name, fence, after, changes: compare(before, after), isNew: !before, open, publicPage: open && entry.visible });
  }
  return rows.sort((a, b) => !a.changes.length - !b.changes.length || a.name.localeCompare(b.name));
}

function findBlock(text, fence) {
  const hidden = [...text.matchAll(/:::(?:gm|secret\s+group="[^"]+")\s*[\s\S]*?:::/g)].map((m) => [m.index, m.index + m[0].length]);
  const blocks = [...text.matchAll(new RegExp(`\`\`\`${fence}\\s*\\n([\\s\\S]*?)\`\`\``, "g"))];
  return blocks.find((block) => !hidden.some(([from, to]) => block.index > from && block.index < to)) ?? blocks[0];
}

/** Put a stat block into a page: over the one it has, or at the end. Nothing else on the page changes. */
export function putBlock(source, fence, body, { open, heading }) {
  const windows = /\r\n/.test(source), text = source.replace(/\r\n/g, "\n"), block = `\`\`\`${fence}\n${body.trim()}\n\`\`\``, found = findBlock(text, fence);
  let out;
  if (found) out = text.slice(0, found.index) + block + text.slice(found.index + found[0].length);
  else {
    const section = `## ${heading}\n\n${block}`;
    out = `${text.replace(/\s*$/, "")}\n\n${open ? section : `:::gm\n${section}\n:::`}\n`;
  }
  return windows ? out.replace(/\n/g, "\r\n") : out;
}

export function toYaml(sheet, yaml) {
  const doc = new yaml.Document(sheet);
  // One system per line reads better than eight lines each.
  for (const key of ["systems", "software"]) for (const item of doc.get(key)?.items ?? []) if (item.items) item.flow = true;
  return doc.toString({ lineWidth: 0 });
}

/** Write the chosen rows to the wiki as one commit. Returns the commit and the pages it changed. */
export async function sendToWiki(rows, { snapshot, wiki, branch, onProgress = () => {} }) {
  const changes = new Map();
  for (const [index, row] of rows.entries()) {
    onProgress(`Reading page ${index + 1} of ${rows.length}`);
    const path = `wiki/pages/${row.entry.slug}.md`;
    if (changes.has(path)) throw new Error(`Two of the chosen actors belong to the same page, ${row.entry.name}. Choose one. Nothing was sent.`);
    const source = await snapshot.text(path), found = findBlock(source, row.fence);
    if (found && !row.entry[KINDS[row.fence].read]) throw new Error(`The stat block on ${row.entry.name}'s page could not be read, so it was not replaced. Nothing was sent.`);
    changes.set(path, putBlock(source, row.fence, toYaml(row.after, wiki.yaml), { open: row.open, heading: KINDS[row.fence].heading }));
  }
  onProgress("Sending to GitHub...");
  const names = rows.map((row) => row.entry.name);
  const message = names.length === 1 ? `Update ${names[0]}'s stats from Foundry` : `Update stats for ${names.length} pages from Foundry\n\n${names.join("\n")}`;
  return { commit: await snapshot.commitFiles(changes, message, branch), names };
}

/** After sending, the actors already match the wiki, so they should not be offered as updates. */
export async function markSent(rows, before, after) {
  const find = (catalog, slug) => catalog.actors.find((entry) => entry.slug === slug);
  for (const { actor, entry } of rows) {
    const flags = actor.flags[MODULE_ID], old = find(before, entry.slug), now = find(after, entry.slug);
    if (!flags.slug || !now) continue;
    const change = {};
    if (flags.hash === old?.hash) Object.assign(change, { [`flags.${MODULE_ID}.hash`]: now.hash, [`flags.${MODULE_ID}.parts`]: { ...(flags.parts ?? old.parts), stats: now.parts.stats } });
    else if (flags.parts) change[`flags.${MODULE_ID}.parts.stats`] = now.parts.stats;
    if (Object.keys(change).length) await actor.update(change);
  }
}
