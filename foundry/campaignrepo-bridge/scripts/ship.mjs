// Reads and writes a CampaignRepo `traveller-ship` block for the mgt2e system.

const number = (value) => { const n = Number.parseFloat(String(value ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const spaced = (id) => String(id ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
const joined = (text) => String(text ?? "").trim().toLowerCase().replace(/[^a-z0-9]+(.)/g, (_m, c) => c.toUpperCase());
const present = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== "" && value !== 0));
const list = (raw) => (Array.isArray(raw) ? raw : []).map((item) => typeof item === "string" ? { name: item } : item).filter((item) => item?.name);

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
  const hardware = list(ship.systems).map((item) => ({
    name: item.name, type: "hardware", system: {
      quantity: number(item.quantity) || 1, tl: number(item.tl), cost: number(item.cost), active: true, status: "ACTIVE",
      hardware: {
        system: item.kind || "general", tons: number(item.tons), power: number(item.power), rating: number(item.rating), advantages: String(item.advantages ?? ""),
        // Fixed figures stop the system working out its own in place of the wiki's.
        tonnage: { tons: number(item.tons), percent: 0, cost: number(item.cost), minimum: 0, tonCalc: "fixedTons", costCalc: "fixedCost", powerCalc: "fixedPower" },
        ...(item.kind === "computer" ? { isComputerFib: /fib/i.test(item.name), isComputerBis: /bis/i.test(item.name) } : {})
      }
    }
  }));
  const software = list(ship.software).map((item) => ({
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

const LABELS = { class: "class", tl: "TL", tons: "tonnage", configuration: "hull shape", options: "hull options", hull: "Hull", armour: "Armour", thrust: "Thrust", jump: "Jump", power: "Power",
  powerUsed: "Power used", fuel: "fuel", cargo: "cargo", computer: "computer", cost: "cost" };

export function shipDifferences(before, after) {
  const out = [];
  for (const [key, label] of Object.entries(LABELS)) {
    const [a, b] = [before?.[key] ?? "", after[key] ?? ""].map(String);
    if (a !== b && !(Number(a) === 0 && Number(b) === 0)) out.push(before ? `${label} ${a || "none"} to ${b || "none"}` : `${label} ${b}`);
  }
  for (const key of ["systems", "software", "crew"]) {
    const plain = (raw) => JSON.stringify(list(raw).map((item) => Object.entries(item).filter(([, v]) => v !== "" && v != null).sort()));
    if (plain(before?.[key]) !== plain(after[key])) out.push(before ? `${key} changed` : `${list(after[key]).length} ${key === "crew" ? "crew roles" : key}`);
  }
  return out;
}
