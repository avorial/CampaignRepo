#!/usr/bin/env node
// Give every NPC in a Traveller campaign repository a stat block.
//
//   npm run npc-stats -- <campaign folder>                 show what would be written
//   npm run npc-stats -- <campaign folder> --write         write it into the pages
//   npm run npc-stats -- <campaign folder> --write --redo  also refresh blocks nobody has edited
//   ... --only Slug-One,Slug-Two                           limit it to some pages
//
// Stats go in a GM-only block at the end of the page, so players never see them.
// In order of trust, they come from:
//   1. what the page already states: age, species, "Suggested Traveller skills", a STR/DEX/... table
//   2. the campaign's wiki/npc-stats.yaml, where the GM says who is what
//   3. a guess from the page's tags, title and summary, listed in the output as a guess
// Dice are seeded from the page name, so running it again gives the same person.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import YAML from "yaml";

export const CHARACTERISTICS = ["STR", "DEX", "END", "INT", "EDU", "SOC"];

export const ARSENAL = {
  "body-pistol": ["Body Pistol", "2D, 5, TL8"],
  autopistol: ["Autopistol", "3D-3, 10, TL6"],
  "gauss-pistol": ["Gauss Pistol", "3D, 20, TL13, AP 3, Auto 2"],
  stunner: ["Stunner", "2D, 5, TL8, Stun"],
  shotgun: ["Shotgun", "4D, 50, TL4, Bulky"],
  baton: ["Baton", "1D, Melee"],
  cloth: ["Cloth", "8, TL10"]
};

// `best` starts with the two characteristics the job leans on, which get the highest rolls.
// `skills` runs from most to least important. "*" is replaced by the NPC's own field.
export const ROLES = {
  "naval-officer": { best: "INT EDU END DEX STR", skills: ["Leadership", "Tactics (Naval)", "Admin", "Pilot (Capital Ships)", "Diplomat", "Electronics (Sensors)", "Gun Combat (Slug)", "Vacc Suit", "Advocate"], weapons: ["autopistol"] },
  "marine-officer": { best: "END INT DEX STR EDU", skills: ["Leadership", "Tactics (Military)", "Gun Combat (Slug)", "Admin", "Recon", "Melee (Blade)", "Athletics (Endurance)", "Vacc Suit", "Heavy Weapons (Man Portable)"], weapons: ["gauss-pistol"], armour: ["cloth"] },
  "walker-officer": { best: "DEX INT END EDU STR", skills: ["Drive (Walker)", "Heavy Weapons (Vehicle)", "Tactics (Military)", "Leadership", "Gun Combat (Slug)", "Mechanic", "Electronics (Sensors)", "Recon", "Admin"], weapons: ["autopistol"], armour: ["cloth"] },
  "staff-officer": { best: "EDU INT END DEX STR", skills: ["Admin", "Leadership", "Tactics (Military)", "Electronics (Comms)", "Gun Combat (Slug)", "Diplomat", "Advocate", "Vacc Suit", "Recon"], weapons: ["autopistol"] },
  marine: { best: "END DEX STR INT EDU", skills: ["Gun Combat (Slug)", "Vacc Suit", "Melee (Unarmed)", "Athletics (Endurance)", "Recon", "Leadership", "Explosives", "Medic", "Tactics (Military)"], weapons: ["shotgun"], armour: ["cloth"] },
  agent: { best: "INT DEX END EDU STR", skills: ["Investigate", "Deception", "Gun Combat (Slug)", "Stealth", "Streetwise", "Recon", "Electronics (Comms)", "Melee (Unarmed)", "Persuade", "Advocate"], weapons: ["body-pistol"] },
  investigator: { best: "INT EDU END DEX STR", skills: ["Investigate", "Advocate", "Streetwise", "Recon", "Persuade", "Gun Combat (Slug)", "Admin", "Electronics (Computers)", "Melee (Unarmed)"], weapons: ["stunner"] },
  "customs-officer": { best: "INT EDU END DEX STR", skills: ["Investigate", "Admin", "Electronics (Sensors)", "Advocate", "Recon", "Persuade", "Broker", "Gun Combat (Slug)", "Streetwise"], weapons: ["stunner"] },
  enforcer: { best: "END DEX INT STR EDU", skills: ["Gun Combat (Slug)", "Leadership", "Recon", "Investigate", "Melee (Bludgeon)", "Tactics (Military)", "Persuade", "Admin", "Athletics (Strength)"], weapons: ["autopistol", "baton"], armour: ["cloth"] },
  administrator: { best: "EDU INT END DEX STR", skills: ["Admin", "Leadership", "Advocate", "Electronics (Computers)", "Persuade", "Diplomat", "Broker", "Investigate", "Carouse"] },
  politician: { best: "INT EDU END DEX STR", skills: ["Persuade", "Leadership", "Diplomat", "Admin", "Deception", "Advocate", "Carouse", "Streetwise", "Investigate"] },
  diplomat: { best: "INT EDU DEX END STR", skills: ["Diplomat", "Persuade", "Broker", "Advocate", "Carouse", "Investigate", "Deception", "Admin", "Science (Sophontology)"] },
  executive: { best: "INT EDU END DEX STR", skills: ["Broker", "Admin", "Leadership", "Persuade", "Advocate", "Deception", "Diplomat", "Carouse", "Science (Economics)"] },
  clerk: { best: "EDU INT DEX END STR", skills: ["Admin", "Electronics (Computers)", "Persuade", "Steward", "Broker", "Streetwise", "Carouse", "Advocate"] },
  analyst: { best: "INT EDU DEX END STR", skills: ["Science (Economics)", "Electronics (Computers)", "Investigate", "Admin", "Advocate", "Broker", "Science (Psychology)", "Persuade"] },
  lawyer: { best: "EDU INT END DEX STR", skills: ["Advocate", "Admin", "Persuade", "Investigate", "Diplomat", "Broker", "Deception", "Electronics (Computers)"] },
  broker: { best: "INT EDU DEX END STR", skills: ["Broker", "Persuade", "Streetwise", "Admin", "Carouse", "Deception", "Electronics (Computers)", "Advocate", "Diplomat"] },
  fixer: { best: "INT DEX EDU END STR", skills: ["Streetwise", "Deception", "Broker", "Electronics (Computers)", "Investigate", "Persuade", "Gun Combat (Slug)", "Stealth", "Melee (Blade)"], weapons: ["body-pistol"] },
  smuggler: { best: "DEX INT END STR EDU", skills: ["Streetwise", "Pilot (Small Craft)", "Deception", "Broker", "Stealth", "Gun Combat (Slug)", "Persuade", "Vacc Suit", "Electronics (Comms)"], weapons: ["body-pistol"] },
  scientist: { best: "EDU INT DEX END STR", field: "Science (Biology)", skills: ["*", "Electronics (Computers)", "Investigate", "Admin", "Medic", "Persuade", "Advocate", "Science (Chemistry)"] },
  doctor: { best: "EDU DEX INT END STR", skills: ["Medic", "Science (Biology)", "Admin", "Persuade", "Electronics (Computers)", "Investigate", "Diplomat", "Science (Psychology)"] },
  teacher: { best: "EDU INT END DEX STR", skills: ["Science (Psychology)", "Persuade", "Admin", "Leadership", "Science (History)", "Medic", "Art (Write)", "Carouse"] },
  journalist: { best: "INT EDU END DEX STR", skills: ["Investigate", "Art (Write)", "Persuade", "Streetwise", "Electronics (Computers)", "Deception", "Recon", "Carouse", "Advocate"] },
  activist: { best: "INT END EDU DEX STR", skills: ["Persuade", "Leadership", "Streetwise", "Carouse", "Deception", "Art (Write)", "Stealth", "Advocate"] },
  organiser: { best: "END INT EDU DEX STR", skills: ["Persuade", "Streetwise", "Admin", "Medic", "Leadership", "Carouse", "Steward", "Diplomat"] },
  steward: { best: "INT DEX EDU END STR", skills: ["Steward", "Diplomat", "Carouse", "Persuade", "Admin", "Deception", "Broker", "Medic"] },
  engineer: { best: "INT EDU DEX END STR", field: "Engineer (M-drive)", skills: ["*", "Mechanic", "Electronics (Computers)", "Vacc Suit", "Admin", "Drive (Wheel)", "Athletics (Strength)", "Recon"] },
  signals: { best: "INT EDU DEX END STR", skills: ["Electronics (Sensors)", "Electronics (Comms)", "Electronics (Computers)", "Vacc Suit", "Mechanic", "Investigate", "Gun Combat (Slug)", "Recon"] },
  captain: { best: "INT DEX EDU END STR", skills: ["Pilot (Spacecraft)", "Leadership", "Astrogation", "Broker", "Admin", "Vacc Suit", "Persuade", "Gun Combat (Slug)", "Electronics (Sensors)"], weapons: ["body-pistol"] },
  submariner: { best: "INT DEX END EDU STR", skills: ["Seafarer (Submarine)", "Leadership", "Navigation", "Electronics (Sensors)", "Vacc Suit", "Mechanic", "Tactics (Naval)", "Persuade", "Gun Combat (Slug)"] },
  spacer: { best: "DEX INT END EDU STR", skills: ["Vacc Suit", "Mechanic", "Electronics (Comms)", "Streetwise", "Carouse", "Gun Combat (Slug)", "Athletics (Dexterity)", "Steward"] },
  civilian: { best: "INT EDU END DEX STR", skills: ["Carouse", "Admin", "Persuade", "Streetwise", "Drive (Wheel)", "Electronics (Computers)"] }
};

// Levels laid over the role's skill list, and the least the job's main characteristic can be.
export const EXPERIENCE = {
  rookie: { levels: [1, 1, 0, 0, 0], floor: 7 },
  regular: { levels: [2, 1, 1, 1, 0, 0, 0], floor: 8 },
  veteran: { levels: [3, 2, 2, 1, 1, 1, 0, 0], floor: 9 },
  elite: { levels: [4, 3, 2, 2, 1, 1, 1, 0, 0], floor: 10 }
};
export const STANDING = { low: [2, 6], ordinary: [5, 9], senior: [9, 11], high: [12, 14] };

const GUESSES = [
  [/\b(customs|immigration)\b/, "customs-officer"], [/\b(admiral|naval command)\b/, "naval-officer"], [/\b(marine)\b/, "marine-officer"],
  [/\b(solsec|intelligence|spy|operative)\b/, "agent"], [/\b(inspector|investigator|detective)\b/, "investigator"], [/\b(security|guard|enforcement|commissar)\b/, "enforcer"],
  [/\b(general|colonel|major|military)\b/, "staff-officer"], [/\b(smuggl\w*)\b/, "smuggler"], [/\b(underworld|fence|syndicate|criminal)\b/, "fixer"],
  [/\b(physician|doctor|medic|nurse|medical)\b/, "doctor"], [/\b(scientist|researcher|biologist|professor|science)\b/, "scientist"], [/\b(engineer|mechanic|maintenance)\b/, "engineer"],
  [/\b(captain|pilot)\b/, "captain"], [/\b(journalist|editor|press|media)\b/, "journalist"], [/\b(attorney|lawyer|advocate)\b/, "lawyer"], [/\b(broker|merchant|trader)\b/, "broker"],
  [/\b(president|minister|governor|politician)\b/, "politician"], [/\b(teacher|mentor|education|school)\b/, "teacher"], [/\b(purser|steward|passenger)\b/, "steward"],
  [/\b(analyst|auditor|financial)\b/, "analyst"], [/\b(executive)\b/, "executive"], [/\b(director|administrator|administration|manager)\b/, "administrator"], [/\b(clerk|employee|corporate)\b/, "clerk"]
];

const digest = (text) => createHash("sha1").update(text).digest();

/** A repeatable stream of dice for one page. */
function diceFor(slug) {
  let state = digest(slug).readUInt32LE(0);
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const d6 = () => 1 + Math.floor(next() * 6);
  return { twoD6: () => d6() + d6(), pick: (from, to) => from + Math.floor(next() * (to - from + 1)) };
}

/** "Gun Combat (Energy) 2, Computers 1; suggested PSI 10" */
export function parseSkillLine(line) {
  const skills = {}, characteristics = {};
  for (const part of String(line).split(/[,;]/)) {
    const match = /^\s*(?:suggested\s+)?(.+?)\s+(\d+)\s*\.?\s*$/i.exec(part);
    if (!match) continue;
    const name = match[1].trim(), level = Number(match[2]);
    if (name === "PSI" || CHARACTERISTICS.includes(name)) characteristics[name] = level;
    else skills[name === "Computers" ? "Electronics (Computers)" : name] = level;
  }
  return { skills, characteristics };
}

/** Facts the page already gives, which generated numbers must never contradict. */
export function readStated(body) {
  const stated = { characteristics: {} };
  const field = (label) => new RegExp(`\\*\\*${label}:\\*\\*\\s*([^\\n|]+)`, "i").exec(body)?.[1].trim().replace(/[\s.]+$/, "");
  const age = /^\d+/.exec(field("Age") ?? "");
  if (age) stated.age = Number(age[0]);
  if (field("Species")) stated.species = field("Species");
  const title = field("Occupation") ?? /^\*([^*\n]+)\*\s*$/m.exec(body)?.[1].trim();
  if (title) stated.career = title;
  for (const [, key, value] of body.matchAll(/^\|\s*(STR|DEX|END|INT|EDU|SOC|PSI)\s*\|\s*(\d+)\s*\|/gm)) stated.characteristics[key] = Number(value);
  const line = field("Suggested Traveller skills");
  if (line) {
    const parsed = parseSkillLine(line);
    stated.skills = parsed.skills;
    Object.assign(stated.characteristics, parsed.characteristics);
  }
  return stated;
}

/** "scientist elite senior", or the same words under `is` with extra settings beside them. */
export function readAssignment(raw, where = "npc-stats.yaml") {
  const { is, ...rest } = typeof raw === "string" ? { is: raw } : raw ?? {};
  const out = { ...rest };
  for (const word of String(is ?? "").split(/\s+/).filter(Boolean)) {
    if (ROLES[word]) out.role = word;
    else if (EXPERIENCE[word]) out.experience = word;
    else if (STANDING[word]) out.standing = word;
    else throw new Error(`${where}: "${word}" is not a role, experience or standing`);
  }
  if (!out.role) throw new Error(`${where}: needs a role (${Object.keys(ROLES).join(", ")})`);
  return out;
}

export function guessAssignment(frontmatter, stated) {
  const text = [stated.career, frontmatter.name, frontmatter.summary, ...(frontmatter.tags ?? [])].join(" ").toLowerCase();
  const role = GUESSES.find(([pattern]) => pattern.test(text))?.[1] ?? "civilian";
  const high = /\b(president|minister|admiral|general|governor)\b/.test(text), senior = /\b(director|commissioner|colonel|commander|chief|executive)\b/.test(text);
  return { role, experience: high ? "elite" : senior || /\b(senior|veteran|captain|major)\b/.test(text) ? "veteran" : "regular", standing: high ? "high" : senior ? "senior" : "ordinary", guessed: true };
}

const gearMap = (keys) => Object.fromEntries((keys ?? []).map((key) => {
  if (!ARSENAL[key]) throw new Error(`"${key}" is not in the weapon and armour list`);
  return ARSENAL[key];
}));
const asGear = (value) => Array.isArray(value) ? gearMap(value) : value;

/** Build the sheet for one NPC. */
export function buildStats({ slug, name, stated = { characteristics: {} }, assignment, defaults = {} }) {
  const role = ROLES[assignment.role], tier = EXPERIENCE[assignment.experience ?? "regular"], dice = diceFor(slug);
  // People who hold down a job do not have a 2 in anything, so the lowest roll counts as 4.
  const rolls = Array.from({ length: 5 }, () => Math.max(4, dice.twoD6())).sort((a, b) => b - a), characteristics = {};
  const [first, second, ...others] = role.best.split(" ");
  characteristics[first] = Math.max(rolls.shift(), tier.floor);
  characteristics[second] = Math.max(rolls.shift(), tier.floor - 1);
  for (const key of others) characteristics[key] = rolls.splice(dice.pick(0, rolls.length - 1), 1)[0];
  characteristics.SOC = dice.pick(...STANDING[assignment.standing ?? "ordinary"]);
  // Bodies slow down; only applied when the page actually gives an age.
  const age = assignment.age ?? stated.age, wear = age >= 66 ? 2 : age >= 50 ? 1 : 0;
  for (const key of ["STR", "DEX", "END"]) characteristics[key] = Math.max(2, characteristics[key] - wear);
  Object.assign(characteristics, stated.characteristics, assignment.characteristics);

  let skills = assignment.skills ?? stated.skills;
  if (!skills) {
    const names = role.skills.map((skill) => skill === "*" ? assignment.field ?? role.field : skill);
    // The first two define the job. The rest swap places a little so colleagues differ.
    for (let i = 2; i + 1 < names.length; i += 1) if (dice.pick(0, 1)) [names[i], names[i + 1]] = [names[i + 1], names[i]];
    skills = {};
    // Level 0 belongs to a whole skill, not to one speciality of it.
    tier.levels.forEach((level, i) => {
      const skill = names[i], label = level ? skill : skill?.replace(/ \(.*/, "");
      if (label && !(label in skills)) skills[label] = level;
    });
  }
  skills = { ...skills };
  for (const [skill, level] of Object.entries(assignment.add ?? {})) skills[skill] = Math.max(skills[skill] ?? 0, level);
  for (const skill of Object.keys(skills)) {
    const parent = skill.replace(/ \(.*/, "");
    if (parent !== skill) delete skills[parent]; // having a speciality already covers the skill itself
  }

  const sheet = { name, species: assignment.species ?? stated.species ?? defaults.species ?? "Human" };
  if (age) sheet.age = age;
  sheet.career = assignment.career ?? stated.career ?? assignment.role.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  sheet.characteristics = Object.fromEntries([...CHARACTERISTICS, "PSI"].filter((k) => characteristics[k] !== undefined).map((k) => [k, characteristics[k]]));
  sheet.skills = Object.fromEntries(Object.entries(skills).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)));
  for (const kind of ["weapons", "armour"]) {
    const gear = asGear(assignment[kind]) ?? gearMap(role[kind]);
    if (Object.keys(gear).length) sheet[kind] = gear;
  }
  if (assignment.gear) sheet.gear = assignment.gear;
  if (assignment.notes) sheet.notes = assignment.notes;
  return sheet;
}

const MARK = /\n*:::gm\n## Traveller Stats\n([\s\S]*?)<!-- npc-stats ([0-9a-f]{10}) -->\n:::\n?/;
const checksum = (text) => digest(text.trim()).toString("hex").slice(0, 10);

export function statBlock(sheet, basis) {
  const inner = `\n*${basis} Change anything you like: the generator never touches a block that has been edited.*\n\n\`\`\`traveller-sheet\n${YAML.stringify(sheet, { lineWidth: 0 }).trim()}\n\`\`\`\n\n`;
  return `\n\n:::gm\n## Traveller Stats\n${inner}<!-- npc-stats ${checksum(inner)} -->\n:::\n`;
}

/** What to do with one page. Returns { status, text?, sheet?, assignment? }. */
export function planPage(source, slug, config = {}, { redo = false } = {}) {
  const crlf = /\r\n/.test(source), text = source.replace(/\r\n/g, "\n");
  const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!parts) return { status: "not a page" };
  const frontmatter = YAML.parse(parts[1]) ?? {};
  if ((frontmatter.category ?? frontmatter.type) !== "npc") return { status: "not an npc" };
  if ((frontmatter.tags ?? []).includes("roster")) return { status: "skipped", reason: "a list of people, not a person" };
  if (config.skip?.[slug]) return { status: "skipped", reason: config.skip[slug] };
  const existing = MARK.exec(text);
  if (existing && checksum(existing[1]) !== existing[2]) return { status: "kept", reason: "stats edited by hand" };
  if (existing && !redo) return { status: "kept", reason: "already has generated stats" };
  const base = existing ? text.replace(MARK, "\n") : text;
  if (/```traveller-sheet/.test(base)) return { status: "kept", reason: "already has a stat block" };

  const stated = readStated(base.slice(base.indexOf("\n---\n") + 5)), raw = config.npcs?.[slug];
  const assignment = raw ? readAssignment(raw, slug) : guessAssignment(frontmatter, stated);
  const sheet = buildStats({ slug, name: frontmatter.name, stated, assignment, defaults: config.defaults });
  const label = `${assignment.experience ?? "regular"} ${assignment.role.replace(/-/g, " ")}`;
  const basis = assignment.skills || stated.skills ? `Skills are the ones already written on this page; the rest is generated for a ${label}.` : `Generated for a ${label}.`;
  let out = base.replace(/\s*$/, "") + statBlock(sheet, basis.replace("a elite", "an elite"));
  if (crlf) out = out.replace(/\n/g, "\r\n");
  return { status: out === source ? "unchanged" : existing ? "refresh" : "add", text: out, sheet, assignment };
}

function main() {
  const args = process.argv.slice(2), root = args.find((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--only");
  const has = (flag) => args.includes(`--${flag}`), only = has("only") ? new Set(args[args.indexOf("--only") + 1].split(",")) : null;
  const pagesDir = root && path.join(root, "wiki/pages");
  if (!root || !existsSync(pagesDir)) { console.error("Usage: npm run npc-stats -- <campaign folder> [--write] [--redo] [--only Slug,Slug]"); process.exit(2); }
  const configPath = path.join(root, "wiki/npc-stats.yaml");
  const config = existsSync(configPath) ? YAML.parse(readFileSync(configPath, "utf8")) ?? {} : {};
  const slugs = readdirSync(pagesDir).filter((file) => file.endsWith(".md")).map((file) => file.slice(0, -3));
  const missing = [...Object.keys(config.npcs ?? {}), ...Object.keys(config.skip ?? {})].filter((slug) => !slugs.includes(slug));
  const count = {}, guessed = [];
  // Plan every page before writing any, so one bad entry cannot leave the job half done.
  const plans = slugs.filter((slug) => !only || only.has(slug)).map((slug) => {
    const file = path.join(pagesDir, `${slug}.md`);
    return { slug, file, ...planPage(readFileSync(file, "utf8"), slug, config, { redo: has("redo") }) };
  }).filter((plan) => !["not an npc", "not a page"].includes(plan.status));
  for (const { slug, file, status, reason, text, sheet, assignment } of plans) {
    count[status] = (count[status] ?? 0) + 1;
    if (!sheet) { console.log(`${status.padEnd(9)} ${slug} (${reason})`); continue; }
    if (assignment.guessed) guessed.push(slug);
    const line = (map) => Object.entries(map).map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(`${status.padEnd(9)} ${slug}: ${assignment.experience ?? "regular"} ${assignment.role} | ${Object.values(sheet.characteristics).join("/")} | ${line(sheet.skills)}${sheet.weapons ? ` | ${Object.keys(sheet.weapons).join(", ")}` : ""}`);
    if (has("write") && text) writeFileSync(file, text);
  }
  console.log(`\n${Object.entries(count).map(([k, v]) => `${v} ${k}`).join(", ") || "No NPC pages found"}.${has("write") ? "" : " Nothing was written; add --write to save."}`);
  if (guessed.length) console.log(`Guessed from tags and titles, so worth a look (set them in wiki/npc-stats.yaml): ${guessed.join(", ")}`);
  if (missing.length) console.log(`In npc-stats.yaml but not in wiki/pages: ${missing.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
