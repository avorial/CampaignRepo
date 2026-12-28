// Works out how to bring an actor you made yourself in line with its wiki page.
// Only what the page states is changed, and items are edited where they are, so
// crew roles, assignments, pictures and anything the wiki does not list survive.
import { MODULE_ID } from "./ids.mjs";
import { sheetDifferences, sheetFromActor } from "./send.mjs";
import { SHIP_LABELS, sameFigure, shipActor, shipFromActor, shipLists, statedFigures } from "./ship.mjs";
import { buildSkills, damageFormula, entries, readSkills, squash, toLevel, travellerActor } from "./traveller.mjs";

const number = (value) => Number.parseFloat(value) || 0;
const idOf = (item) => item.id ?? item._id;
const stated = (value) => value !== undefined && value !== null && value !== "";
const marked = (item) => ({ ...item, flags: { [MODULE_ID]: { stats: true } } });

/** Pair wiki items with the actor's by name. Several with one name pair up in order. */
function pairUp(wanted, items) {
  const free = [...items];
  const pairs = wanted.map((want) => {
    const named = (item) => squash(item.name) === squash(want.name);
    let at = free.findIndex((item) => item.type === want.type && named(item));
    if (at < 0) at = free.findIndex(named);
    return [want, at < 0 ? null : free.splice(at, 1)[0]];
  });
  return { pairs, spare: free };
}

/** Items the wiki does not list stay, unless this module added them from the wiki earlier. */
function sortSpare(plan, spare) {
  for (const item of spare) {
    if (item.flags?.[MODULE_ID]?.stats) { plan.remove.push(idOf(item)); plan.changes.push(`removes ${item.name}`); }
    else plan.kept.push(item.name);
  }
}

function planItem(plan, item, now, want, write) {
  const differ = Object.keys(now).filter((key) => stated(want[key]) && !sameFigure(now[key], want[key]));
  if (!differ.length) return;
  plan.update.push({ _id: idOf(item), system: write(differ) });
  plan.changes.push(`${item.name}: ${differ.map((key) => `${key} ${now[key] || "none"} to ${want[key]}`).join(", ")}`);
}

function shipPlan({ system, items, type }, ship, plan) {
  const now = shipFromActor({ system, items, type }), want = statedFigures(ship), differ = Object.keys(want).filter((key) => !sameFigure(now[key], want[key]));
  for (const key of differ) plan.changes.push(`${SHIP_LABELS[key]} ${now[key] || "none"} to ${want[key] || "none"}`);
  const built = shipActor({ ...now, ...want }).system.spacecraft, craft = {}, changed = (...keys) => keys.some((key) => differ.includes(key));
  const fields = { class: "type", tl: "tl", tons: "dtons", configuration: "configuration", options: "hullOptions", armour: "armour", thrust: "mdrive", jump: "jdrive", cargo: "cargo", cost: "cost" };
  for (const [key, field] of Object.entries(fields)) if (changed(key)) craft[field] = built[field] ?? (typeof want[key] === "number" ? 0 : "");
  if (changed("power", "powerUsed")) craft.power = built.power;
  if (changed("computer") && built.computer) craft.computer = built.computer;
  if (changed("fuel")) {
    const { value, max } = system.spacecraft?.fuel ?? {};
    craft.fuel = { max: want.fuel, value: number(value) >= number(max) ? want.fuel : Math.min(number(value), want.fuel) };
  }
  if (Object.keys(craft).length) plan.system.spacecraft = craft;
  const damage = number(system.hits?.damage);
  if (want.hull && (damage || changed("hull"))) plan.system.hits = { max: want.hull, value: want.hull, damage: 0 };
  if (want.hull && damage) plan.changes.push(`clears ${damage} damage`);

  const tons = want.tons || now.tons, configuration = want.configuration ?? now.configuration;
  for (const [key, kind] of [["systems", "hardware"], ["software", "software"]]) {
    if (!Array.isArray(ship[key])) continue;
    const { pairs, spare } = pairUp(shipLists(ship[key]).map((item) => ({ ...item, type: kind })), items.filter((item) => item.type === kind));
    for (const [want, item] of pairs) {
      const build = (entry) => shipActor({ tons, configuration, [key]: [entry] }).items[0];
      if (!item) { plan.create.push(marked(build(want))); plan.changes.push(`adds ${want.name}`); continue; }
      const s = item.system ?? {}, h = s.hardware ?? {};
      if (kind === "software") {
        const now = { bandwidth: number(s.software?.bandwidth), tl: number(s.tl), cost: number(s.cost) };
        planItem(plan, item, now, want, (differ) => ({
          ...(differ.includes("tl") ? { tl: number(want.tl) } : {}), ...(differ.includes("cost") ? { cost: number(want.cost) } : {}),
          ...(differ.includes("bandwidth") ? { software: { bandwidth: number(want.bandwidth) } } : {})
        }));
        continue;
      }
      const now = { kind: h.system ?? "general", quantity: number(s.quantity) || 1, rating: number(h.rating), tons: number(h.tons), power: number(h.power), cost: number(s.cost), tl: number(s.tl), advantages: h.advantages ?? "" };
      planItem(plan, item, now, want, (differ) => {
        // Rebuilt from the item as it will be, then cut down to what differs.
        const has = (...keys) => keys.some((key) => differ.includes(key));
        const next = build({ ...now, ...Object.fromEntries(Object.entries(want).filter(([, value]) => stated(value))) }).system, { tonnage } = next.hardware, out = {}, hardware = {}, method = {};
        for (const key of ["quantity", "tl", "cost"]) if (has(key)) out[key] = next[key];
        for (const [key, field] of [["kind", "system"], ["rating", "rating"], ["tons", "tons"], ["power", "power"], ["advantages", "advantages"]]) if (has(key)) hardware[field] = next.hardware[field];
        if (has("tons")) Object.assign(method, { tons: tonnage.tons, percent: tonnage.percent, minimum: 0, tonCalc: tonnage.tonCalc });
        if (has("cost")) Object.assign(method, { cost: tonnage.cost, costCalc: tonnage.costCalc });
        if (has("power")) method.powerCalc = tonnage.powerCalc;
        if (has("power") || (next.hardware.system === "power" && has("rating", "tons"))) hardware.powerPerTon = next.hardware.powerPerTon;
        if (Object.keys(method).length) hardware.tonnage = method;
        return Object.keys(hardware).length ? { ...out, hardware } : out;
      });
    }
    sortSpare(plan, spare);
  }
}

function personPlan({ name, system, items, type }, sheet, base, plan) {
  const now = sheetFromActor({ name, system, items }, {});
  const known = { ...base.skills, ...Object.fromEntries(Object.entries(system.skills ?? {}).filter(([, skill]) => skill)) };
  delete known.untrained;
  const listed = readSkills(sheet.skills), usable = listed.filter((skill) => known[squash(skill.name)]);
  const characteristics = Object.fromEntries(Object.entries(sheet.characteristics ?? {}).map(([key, value]) => [key.toUpperCase(), toLevel(value)]).filter(([key, value]) => value !== null && base.characteristics[key]));
  const credits = Number.parseInt(String(sheet.credits ?? "").replace(/,/g, ""), 10);
  // A page that lists no skills says nothing about them, so the actor's stay.
  const differences = (part) => sheetDifferences(now, { ...now, ...part });
  const skillChanges = usable.length ? differences({ skills: usable }) : [];
  plan.changes.push(...differences({ characteristics: { ...now.characteristics, ...characteristics } }), ...skillChanges, ...(Number.isFinite(credits) ? differences({ credits }) : []));

  const current = (key) => toLevel(system.characteristics?.[key]?.value), moved = Object.entries(characteristics).filter(([key, value]) => current(key) !== value);
  if (moved.length) plan.system.characteristics = Object.fromEntries(moved.map(([key, value]) => [key, { value, show: true }]));
  if (system.hits && moved.some(([key]) => ["STR", "DEX", "END"].includes(key))) {
    const max = ["STR", "DEX", "END"].reduce((sum, key) => sum + (characteristics[key] ?? current(key) ?? 0), 0);
    plan.system.hits = { max, value: Math.max(0, max - number(system.hits.damage)) };
  }
  if (skillChanges.length) {
    const { skills } = buildSkills(usable, known), level = (skill) => [toLevel(skill?.value) ?? 0, Boolean(skill?.trained)], changed = {};
    for (const [id, next] of Object.entries(skills)) {
      const was = system.skills?.[id];
      if (!was) { changed[id] = next; continue; }
      const out = {};
      if (String(level(was)) !== String(level(next))) Object.assign(out, { value: next.value, trained: next.trained });
      for (const [specId, spec] of Object.entries(next.specialities ?? {})) {
        const old = was.specialities?.[specId];
        if (String(level(old)) !== String(level(spec))) (out.specialities ??= {})[specId] = old ? { value: spec.value, trained: spec.trained } : spec;
      }
      if (Object.keys(out).length) changed[id] = out;
    }
    plan.system.skills = changed;
  }
  if (Number.isFinite(credits) && credits !== number(system.finance?.cash)) plan.system.finance = { cash: credits };

  const built = travellerActor(sheet, type, base), who = built.system.sophont, sophont = {};
  const said = { species: sheet.species, profession: who.profession, homeworld: sheet.homeworld, speciesTraits: who.speciesTraits, age: who.age };
  const label = { profession: "career", speciesTraits: "traits" };
  for (const [key, value] of Object.entries(said)) {
    if (!stated(value) || String(system.sophont?.[key] ?? "") === String(value)) continue;
    sophont[key] = who[key];
    plan.changes.push(`${label[key] ?? key} ${system.sophont?.[key] || "none"} to ${value}`);
  }
  if (Object.keys(sophont).length) plan.system.sophont = sophont;
  plan.unknown = built.unknown.filter((text) => !known[squash(text.replace(/\s*\(.*|\s*-?\d+$/g, ""))]);

  const carried = ["item", "weapon", "armour", "augment", "software"], counts = new Map(["equipment", "gear", "items"].flatMap((key) => entries(sheet[key])).map((entry) => [squash(entry.name), Number.parseInt(entry.quantity ?? entry.parts[0], 10)]));
  const { pairs, spare } = pairUp(built.items, items.filter((item) => carried.includes(item.type)));
  for (const [want, item] of pairs) {
    if (!item) { plan.create.push(marked(want)); plan.changes.push(`adds ${want.name}`); continue; }
    if (item.type !== want.type) continue;
    if (item.type === "weapon") {
      const { damage, range } = item.system?.weapon ?? {}, next = want.system.weapon;
      planItem(plan, item, { damage: damageFormula(damage) ?? damage ?? "", range: number(range) }, { damage: next.damage, range: next.range || "" },
        (differ) => ({ weapon: Object.fromEntries(differ.map((key) => [key, next[key]])) }));
    } else if (item.type === "armour") planItem(plan, item, { protection: number(item.system?.armour?.protection) }, want.system.armour, () => ({ armour: { protection: want.system.armour.protection } }));
    else if (item.type === "item" && counts.get(squash(want.name)) > 0) planItem(plan, item, { quantity: number(item.system?.quantity) || 1 }, want.system, () => ({ quantity: want.system.quantity }));
  }
  sortSpare(plan, spare);
}

/**
 * What replacing this actor's stats would do, or null when the page has none that
 * fit it. `changes` says it in words and is empty when there is nothing to do.
 */
export function planOwn(actor, entry, base) {
  const source = actor.toObject?.() ?? actor, plan = { changes: [], kept: [], unknown: [], system: {}, update: [], create: [], remove: [] };
  const plain = { name: actor.name, type: actor.type, system: source.system ?? {}, items: [...(source.items ?? [])] };
  if (actor.type === "spacecraft" && entry.ship) shipPlan(plain, entry.ship, plan);
  else if (["traveller", "npc"].includes(actor.type) && entry.sheet && base) personPlan(plain, entry.sheet, base, plan);
  else return null;
  return plan;
}

/** Carry out a plan. New items go in first, so a failure part way never leaves the actor with less than it had. */
export async function applyPlan(actor, { system, update, create, remove }) {
  if (create.length) await actor.createEmbeddedDocuments("Item", create);
  if (update.length) await actor.updateEmbeddedDocuments("Item", update);
  if (Object.keys(system).length) await actor.update({ system });
  if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove);
}

/** The game system's own starting values, or null outside Mongoose Traveller 2e. */
export const travellerBase = () => game.system.id === "mgt2e" && CONFIG.MGT2?.getDefaultSkills ? { characteristics: CONFIG.MGT2.CHARACTERISTICS, skills: CONFIG.MGT2.getDefaultSkills() } : null;

/** The actors in a row that someone made by hand, each with its plan, leaving out those that already match. */
export function ownPlans(row, base = travellerBase()) {
  if (row.kind !== "actors" || !base || !["link", "current"].includes(row.status)) return [];
  return row.docs.filter((doc) => !doc.flags?.[MODULE_ID]?.slug).map((doc) => ({ doc, plan: planOwn(doc, row.entry, base) })).filter(({ plan }) => plan?.changes.length);
}
