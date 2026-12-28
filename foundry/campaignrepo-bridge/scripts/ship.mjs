// Reads and writes a CampaignRepo `traveller-ship` block for the mgt2e system.

const number = (value) => { const n = Number.parseFloat(String(value ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const spaced = (id) => String(id ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
const joined = (text) => String(text ?? "").trim().toLowerCase().replace(/[^a-z0-9]+(.)/g, (_m, c) => c.toUpperCase());
const present = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== "" && value !== 0));
export const shipLists = (raw) => (Array.isArray(raw) ? raw : []).map((item) => typeof item === "string" ? { name: item } : item).filter((item) => item?.name);

/**
 * Opening an item's form makes the system work its figures out again, so give it
 * the inputs that lead back to the wiki's: per ton for armour and power plants,
 * fixed amounts for the rest.
 */
function basis(item, shipTons, shape) {
  const tons = number(item.tons), cost = number(item.cost), rating = number(item.rating), each = (total) => tons ? total / tons : 0;
  const fixed = { tons, percent: 0, cost, minimum: 0, tonCalc: "fixedTons", costCalc: "fixedCost", powerCalc: "fixedPower" };
  if (item.kind === "power") return { powerPerTon: each(rating), tonnage: { ...fixed, cost: each(cost) } };
  // The same allowance for hull shape and small hulls that the system makes.
  const bulk = shipTons * (globalThis.CONFIG?.MGT2?.SHIP_CONFIGURATION?.[shape]?.armour ?? 1) * (shipTons < 16 ? 4 : shipTons < 26 ? 3 : shipTons < 100 ? 2 : 1);
  if (item.kind === "armour") return { powerPerTon: number(item.power), tonnage: { ...fixed, percent: rating && bulk ? tons * 100 / (rating * bulk) : 0, cost: each(cost) } };
  return { powerPerTon: number(item.power), tonnage: fixed };
}

/** Actor `system` data and items for a ship block. */
export function shipActor(ship) {
  const computer = /(\d+)\s*\/?\s*(fib|bis)?/i.exec(String(ship.computer ?? "").replace(/^computer\//i, ""));
  const hull = number(ship.hull), power = number(ship.power), fuel = number(ship.fuel), used = number(ship.powerUsed);
  const system = {
    ...(hull ? { hits: { value: hull, max: hull, damage: 0 } } : {}),
    spacecraft: {
      ...present({ dtons: number(ship.tons), type: ship.class, configuration: joined(ship.configuration), hullOptions: joined(ship.options), tl: number(ship.tl), cost: number(ship.cost) }),
      armour: number(ship.armour), cargo: number(ship.cargo), mdrive: number(ship.thrust), jdrive: number(ship.jump),
      power: { value: power, max: power, used }, fuel: { value: fuel, max: fuel },
      ...(computer ? { computer: { processing: Number(computer[1]), fib: /fib/i.test(computer[2] ?? ""), bis: /bis/i.test(computer[2] ?? "") } } : {})
    }
  };
  const hardware = shipLists(ship.systems).map((item) => ({
    name: item.name, type: "hardware", system: {
      quantity: number(item.quantity) || 1, tl: number(item.tl), cost: number(item.cost), active: true, status: "ACTIVE",
      hardware: {
        system: item.kind || "general", tons: number(item.tons), power: number(item.power), rating: number(item.rating), advantages: String(item.advantages ?? ""),
        ...basis(item, number(ship.tons), joined(ship.configuration)),
        ...(item.kind === "computer" ? { isComputerFib: /fib/i.test(item.name), isComputerBis: /bis/i.test(item.name) } : {})
      }
    }
  }));
  const software = shipLists(ship.software).map((item) => ({
    name: item.name, type: "software", system: { quantity: 1, tl: number(item.tl), cost: number(item.cost), status: "INACTIVE",
      software: { class: "spacecraft", type: "generic", interface: "none", bandwidth: number(item.bandwidth) } }
  }));
  return { system, items: [...hardware, ...software], unknown: [] };
}

/** The ship block for a spacecraft actor. Current damage is left out, because it belongs to the table. */
export function shipFromActor(actor, existing = {}) {
  const { system, items = [] } = actor.toObject?.() ?? actor, craft = system.spacecraft ?? {}, of = (type) => [...items].filter((item) => item.type === type);
  const hardware = of("hardware"), computers = hardware.filter((item) => item.system?.hardware?.system === "computer");
  const ship = {
    name: existing.name || actor.name, class: craft.type, tl: number(craft.tl), tons: number(craft.dtons), configuration: spaced(craft.configuration), options: spaced(craft.hullOptions),
    hull: number(system.hits?.max), armour: number(craft.armour), thrust: number(craft.mdrive), jump: number(craft.jdrive),
    power: number(craft.power?.max), powerUsed: number(craft.power?.used), fuel: number(craft.fuel?.max), cargo: number(craft.cargo),
    computer: computers.map((item) => item.name).join(", ") || (number(craft.computer?.processing) ? `Computer/${craft.computer.processing}` : ""), cost: number(craft.cost)
  };
  const zeroCounts = { armour: ship.armour, thrust: ship.thrust, jump: ship.jump, cargo: ship.cargo };
  const systems = hardware.map(({ name, system: s }) => present({
    name, kind: s.hardware?.system === "general" ? "" : s.hardware?.system, quantity: number(s.quantity) > 1 ? number(s.quantity) : 0, rating: number(s.hardware?.rating),
    tons: number(s.hardware?.tons), power: number(s.hardware?.power), cost: number(s.cost), tl: number(s.tl), advantages: s.hardware?.advantages
  }));
  const software = of("software").map(({ name, system: s }) => present({ name, bandwidth: number(s.software?.bandwidth), tl: number(s.tl), cost: number(s.cost) }));
  const fresh = { ...present(ship), ...zeroCounts, systems, software, crew: of("role").map((item) => item.name) };
  // Keep the block's own order, with anything the wiki adds, such as notes, at the end.
  const ordered = Object.fromEntries([...Object.keys(ship), "systems", "software", "crew"].filter((key) => key in fresh).map((key) => [key, fresh[key]]));
  return { ...ordered, ...Object.fromEntries(Object.entries(existing).filter(([key]) => !(key in ship) && !(key in fresh))) };
}

export const SHIP_LABELS = { class: "class", tl: "TL", tons: "tonnage", configuration: "hull shape", options: "hull options", hull: "Hull", armour: "Armour", thrust: "Thrust", jump: "Jump", power: "Power",
  powerUsed: "Power used", fuel: "fuel", cargo: "cargo", computer: "computer", cost: "cost" };

const TEXT = ["class", "configuration", "options", "computer"];
export const sameFigure = (a, b) => String(a ?? "") === String(b ?? "") || (stringNumber(a) && stringNumber(b) && Number(a || 0) === Number(b || 0));
const stringNumber = (value) => Number.isFinite(Number(value ?? 0));

/** The figures a ship block actually gives, written the way `shipFromActor` writes them. */
export function statedFigures(ship) {
  return Object.fromEntries(Object.keys(SHIP_LABELS).filter((key) => ship[key] !== undefined && ship[key] !== null && ship[key] !== "")
    .map((key) => [key, !TEXT.includes(key) ? number(ship[key]) : ["configuration", "options"].includes(key) ? spaced(joined(ship[key])) : String(ship[key])]));
}

export function shipDifferences(before, after) {
  const out = [];
  for (const [key, label] of Object.entries(SHIP_LABELS)) {
    const [a, b] = [before?.[key] ?? "", after[key] ?? ""].map(String);
    if (a !== b && !(Number(a) === 0 && Number(b) === 0)) out.push(before ? `${label} ${a || "none"} to ${b || "none"}` : `${label} ${b}`);
  }
  for (const key of ["systems", "software", "crew"]) {
    // Foundry keeps its own order, so a different order alone is not a change.
    const plain = (raw) => JSON.stringify(shipLists(raw).map((item) => JSON.stringify(Object.entries(item).filter(([, v]) => v !== "" && v != null).sort())).sort());
    if (plain(before?.[key]) !== plain(after[key])) out.push(before ? `${key} changed` : `${shipLists(after[key]).length} ${key === "crew" ? "crew roles" : key}`);
  }
  return out;
}
