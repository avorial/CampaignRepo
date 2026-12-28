// Turns a CampaignRepo `traveller-sheet` block into actor data for the mgt2e system.

export const SPECIALITY_ALIASES = {
  manportable: "portable", anglic: "galanglic", mdrive: "mDrive", jdrive: "jDrive"
};
export const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const clone = (value) => JSON.parse(JSON.stringify(value));

export function toLevel(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

/** Accepts both sheet styles: a list of {name, speciality, level} or "Skill (Spec)": 1. */
export function readSkills(raw) {
  if (Array.isArray(raw)) {
    return raw.map((entry) => typeof entry === "string" ? splitSkill(entry, null)
      : entry && { name: entry.name, speciality: entry.speciality, level: toLevel(entry.level) })
      .filter((entry) => entry?.name && entry.level !== null);
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw).map(([label, level]) => splitSkill(label, toLevel(level))).filter((s) => s.level !== null);
  }
  return [];
}

function splitSkill(label, level) {
  const match = /^(.*?)\s*(?:\(([^)]+)\))?\s*(-?\d+)?$/.exec(String(label).trim());
  return { name: match[1], speciality: match[2], level: level ?? toLevel(match[3]) };
}

/**
 * Start from the system's complete skill list and lay the sheet's levels on
 * top. mgt2e reads some specialities without checking they exist, so a partial
 * skill list would break the actor sheet.
 */
export function buildSkills(rawSkills, baseSkills) {
  const skills = {}, unknown = [];
  for (const [id, base] of Object.entries(baseSkills)) {
    const skill = { ...clone(base), id, value: 0, trained: false };
    skill.icon ||= `systems/mgt2e/icons/skills/${id}.svg`;
    for (const [specId, spec] of Object.entries(skill.specialities ?? {})) {
      Object.assign(spec, { id: specId, value: 0, trained: false });
    }
    skills[id] = skill;
  }
  for (const { name, speciality, level } of readSkills(rawSkills)) {
    const skill = skills[squash(name)];
    if (!skill) { unknown.push(speciality ? `${name} (${speciality}) ${level}` : `${name} ${level}`); continue; }
    skill.trained = true;
    if (!speciality) { skill.value = Math.max(skill.value, level); continue; }
    const wanted = SPECIALITY_ALIASES[squash(speciality)] ?? squash(speciality);
    skill.specialities ??= {};
    const known = Object.keys(skill.specialities).find((id) => squash(id) === squash(wanted));
    if (known) Object.assign(skill.specialities[known], { value: level, trained: true });
    else skill.specialities[squash(speciality)] = { id: squash(speciality), label: String(speciality), value: level, trained: true };
  }
  return { skills, unknown };
}

export function buildCharacteristics(raw, baseCharacteristics) {
  const out = clone(baseCharacteristics);
  for (const [key, value] of Object.entries(raw ?? {})) {
    const n = toLevel(value), id = key.toUpperCase();
    if (n === null || !out[id]) continue;
    Object.assign(out[id], { value: n, current: n, show: true });
  }
  return out;
}

export function entries(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => typeof item === "string" ? { name: item, parts: [] }
      : item && { name: item.name ?? item.item, quantity: item.quantity, parts: [item.damage ?? item.protection, item.range, item.notes].filter((p) => p != null && p !== "").map(String) })
      .filter((item) => item?.name);
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw).map(([name, detail]) => ({
      name, parts: (Array.isArray(detail) ? detail : String(detail ?? "").split(",")).map((p) => String(p).trim()).filter(Boolean)
    }));
  }
  return [];
}

/** "3D", "2D+2" and "4D6" all become dice Foundry can roll. */
export function damageFormula(text) {
  const match = /^(\d+)\s*D(?:6)?\s*([+-]\s*\d+)?/i.exec(String(text ?? "").trim());
  return match ? `${match[1]}D6${(match[2] ?? "").replace(/\s/g, "")}` : null;
}

function buildItems(sheet) {
  const items = [];
  for (const { name, parts } of entries(sheet.weapons)) {
    const damage = damageFormula(parts[0]);
    // Without a damage value there is nothing to roll, so keep it as plain gear.
    if (!damage) { items.push({ name, type: "item", system: { notes: parts.join(", "), quantity: 1 } }); continue; }
    const range = Number.parseInt(parts[1], 10) || 0;
    items.push({ name, type: "weapon", system: {
      notes: parts.slice(1).join(", "), quantity: 1,
      weapon: { scale: "traveller", damage, range, characteristic: "DEX", skill: weaponSkill(name, range) }
    } });
  }
  for (const { name, parts } of entries(sheet.armour)) {
    const protection = Number.parseInt(String(parts[0] ?? "").replace(/^\D+/, ""), 10);
    items.push(Number.isFinite(protection)
      ? { name, type: "armour", system: { notes: parts.join(", "), quantity: 1, armour: { protection } } }
      : { name, type: "item", system: { notes: parts.join(", "), quantity: 1 } });
  }
  for (const { name, parts, quantity } of [sheet.equipment, sheet.gear, sheet.items].flatMap(entries)) {
    const count = Number.parseInt(quantity ?? parts[0], 10);
    items.push({ name, type: "item", system: { notes: parts.join(", "), quantity: count > 0 ? count : 1 } });
  }
  return items;
}

/**
 * True while an actor still has nothing but the system's defaults: no items, no
 * trained skills, and every characteristic at its starting value.
 */
export function isBlank(actor, baseCharacteristics) {
  if ([...(actor.items ?? [])].length) return false;
  if (actor.type === "spacecraft") return !Number(actor.system?.spacecraft?.mdrive) && !Number(actor.system?.spacecraft?.jdrive);
  if (Object.values(actor.system?.skills ?? {}).some((skill) => skill?.trained || skill?.value > 0)) return false;
  return ["STR", "DEX", "END", "INT", "EDU", "SOC"].every((key) => {
    const value = actor.system?.characteristics?.[key]?.value;
    return value === undefined || value === baseCharacteristics[key]?.value;
  });
}

function weaponSkill(name, range) {
  if (!range) return /baton|club|cudgel|mace|staff/i.test(name) ? "melee.bludgeon" : "melee.blade";
  return /laser|stun|plasma|fusion/i.test(name) ? "guncombat.energy" : "guncombat.slug";
}

/** Actor `system` data and items for a sheet. `type` is an mgt2e actor type. */
export function travellerActor(sheet, type, base) {
  const characteristics = buildCharacteristics(sheet.characteristics, base.characteristics);
  const { skills, unknown } = buildSkills(sheet.skills, base.skills);
  const hits = characteristics.STR.value + characteristics.DEX.value + characteristics.END.value;
  const system = {
    characteristics, skills,
    hits: { value: hits, max: hits, damage: 0, tmpDamage: 0 },
    sophont: {
      species: String(sheet.species ?? ""), profession: [sheet.career, sheet.rank].filter((v) => v && v !== "n/a").join(" - "),
      homeworld: String(sheet.homeworld ?? ""), speciesTraits: [sheet.speciesTraits ?? sheet.traits ?? []].flat().join(", ")
    }
  };
  if (Number.isFinite(Number(sheet.age)) && sheet.age !== null && sheet.age !== "") system.sophont.age = Number(sheet.age);
  const credits = Number.parseInt(String(sheet.credits ?? "").replace(/,/g, ""), 10);
  if (Number.isFinite(credits)) system.finance = { cash: credits };
  return { system, items: ["traveller", "npc"].includes(type) ? buildItems(sheet) : [], unknown };
}
