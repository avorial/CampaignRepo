import matter from "gray-matter";
import yaml from "yaml";
import { marked } from "marked";
import DOMPurify from "isomorphic-dompurify";
import type { ApprovalStatus, Category, SwordChronicleAbility, SwordChronicleSheet, SwordChronicleSpecialty, TravellerSheet, WoDRated, WoDSystem, Visibility, WikiLink, WikiPage, WikiPageFrontmatter } from "@/lib/types";
import { defaultFrontmatter } from "@/lib/templates";

const wikiLinkPattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const gmBlockPattern = /:::gm[\s\S]*?:::/g;

export function parseWikiLinks(content: string): WikiLink[] {
  const links: WikiLink[] = [];
  for (const match of content.matchAll(wikiLinkPattern)) {
    const target = match[1].trim();
    links.push({ target, label: (match[2] || target).trim() });
  }
  return links;
}

export function stripGmBlocks(content: string, visibleGroups?: Set<string>) {
  let out = content.replace(gmBlockPattern, "");
  out = out.replace(secretBlockPattern, (_match, group, inner) => {
    if (visibleGroups?.has(group)) return inner;
    return "";
  });
  return out;
}

export function normalizeFrontmatter(raw: Record<string, unknown>, fallbackName: string): WikiPageFrontmatter {
  const category = String(raw.category || raw.type || "npc").toLowerCase() as Category;
  const name = String(raw.name || raw.title || fallbackName);
  return {
    ...defaultFrontmatter(name, category),
    ...raw,
    category,
    type: String(raw.type || category),
    name,
    summary: String(raw.summary || ""),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    visibility: (raw.visibility === "players" ? "players" : "gm") as Visibility,
    approvalStatus: (raw.approvalStatus || "approved") as ApprovalStatus,
    knownToPlayers: Boolean(raw.knownToPlayers ?? raw.visibility === "players"),
    keyLinks: Array.isArray(raw.keyLinks) ? raw.keyLinks.map(String) : [],
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map(String) : [],
    sheetEditors: Array.isArray(raw.sheetEditors) ? [...new Set(raw.sheetEditors.map(String).map(email => email.trim().toLowerCase()).filter(Boolean))] : undefined,
    parent: raw.parent ? String(raw.parent) : undefined,
    cover: raw.cover ? String(raw.cover) : undefined,
    coverDisplay: ["auto", "portrait", "banner", "none"].includes(String(raw.coverDisplay))
      ? raw.coverDisplay as WikiPageFrontmatter["coverDisplay"] : undefined,
    tradeCodes: Array.isArray(raw.tradeCodes) ? raw.tradeCodes.map(String) : undefined
  };
}

export function parsePage(slug: string, raw: string, sha?: string): WikiPage {
  const parsed = matter(raw);
  const fallbackName = slug.replace(/-/g, " ");
  const frontmatter = normalizeFrontmatter(parsed.data, fallbackName);
  const content = parsed.content.trimStart();
  return {
    slug,
    sha,
    frontmatter,
    content,
    raw,
    outgoingLinks: parseWikiLinks(content),
    backlinks: []
  };
}

export function serializePage(frontmatter: WikiPageFrontmatter, content: string) {
  const fm = yaml.stringify(frontmatter).trim();
  return `---\n${fm}\n---\n\n${content.trimStart()}`;
}

export type RenderMode = "gm" | "player" | "handout";

/** Resolve a `[[target]]` to an href and whether the page is missing. */
export type WikiLinkResolver = (target: string) => { href: string; missing: boolean };
export type MediaPathResolver = (path: string) => string;
/** Return the Markdown content of an embedded `![[Page]]`, or null if missing. */
export type IncludeResolver = (target: string) => string | null;

const gmBlockSplitter = /:::gm\s*([\s\S]*?):::/g;
const secretBlockPattern = /:::secret\s+group="([^"]+)"\s*([\s\S]*?):::/g;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function asNumber(value: unknown, fallback = 0) {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asOptionalNumber(value: unknown) {
  return value == null || value === "" ? undefined : asNumber(value);
}

function asStringArray(value: unknown) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string") return value.split(",").map((item) => item.trim()).filter(Boolean);
  return [];
}

function asRecordArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
}

function asSkillNameParts(label: string) {
  const match = label.trim().match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (!match) return { name: label.trim() };
  return { name: match[1].trim(), speciality: match[2].trim() };
}

function normalizeTravellerSkills(value: unknown): TravellerSheet["skills"] {
  if (Array.isArray(value)) {
    return value.map((skill) => {
      if (typeof skill === "string") return { ...asSkillNameParts(skill) };
      if (!skill || typeof skill !== "object" || Array.isArray(skill)) return null;
      const raw = skill as Record<string, unknown>;
      return {
        name: String(raw.name || ""),
        speciality: raw.speciality ? String(raw.speciality) : undefined,
        level: asOptionalNumber(raw.level)
      };
    }).filter((skill): skill is TravellerSheet["skills"][number] => Boolean(skill?.name));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([label, level]) => ({
      ...asSkillNameParts(label),
      level: asOptionalNumber(level)
    })).filter((skill) => skill.name);
  }
  return [];
}

function compactParts(value: unknown) {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  const text = String(value);
  return text.split(text.includes("|") ? "|" : ",").map((item) => item.trim()).filter(Boolean);
}

function compactRecords<T>(value: unknown, mapper: (name: string, parts: string[]) => T): T[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .map(([name, detailValue]) => mapper(name.trim(), compactParts(detailValue)))
    .filter((item) => Boolean((item as { name?: string }).name));
}

const standardTravellerSkills: TravellerSheet["skills"] = [
  { name: "Admin" }, { name: "Advocate" }, { name: "Animals" }, { name: "Animals", speciality: "Handling" }, { name: "Animals", speciality: "Riding" }, { name: "Animals", speciality: "Veterinary" }, { name: "Animals", speciality: "Training" },
  { name: "Art" }, { name: "Art", speciality: "Performer" }, { name: "Art", speciality: "Holography" }, { name: "Art", speciality: "Instrument" }, { name: "Art", speciality: "Visual Media" }, { name: "Art", speciality: "Write" },
  { name: "Astrogation" }, { name: "Athletics" }, { name: "Athletics", speciality: "Dexterity" }, { name: "Athletics", speciality: "Endurance" }, { name: "Athletics", speciality: "Strength" },
  { name: "Broker" }, { name: "Carouse" }, { name: "Deception" }, { name: "Diplomat" },
  { name: "Drive" }, { name: "Drive", speciality: "Hovercraft" }, { name: "Drive", speciality: "Mole" }, { name: "Drive", speciality: "Track" }, { name: "Drive", speciality: "Walker" }, { name: "Drive", speciality: "Wheel" },
  { name: "Electronics" }, { name: "Electronics", speciality: "Comms" }, { name: "Electronics", speciality: "Computers" }, { name: "Electronics", speciality: "Remote Ops" }, { name: "Electronics", speciality: "Sensors" },
  { name: "Engineer" }, { name: "Engineer", speciality: "M-drive" }, { name: "Engineer", speciality: "J-drive" }, { name: "Engineer", speciality: "Life Support" }, { name: "Engineer", speciality: "Power" },
  { name: "Explosives" }, { name: "Flyer" }, { name: "Flyer", speciality: "Airship" }, { name: "Flyer", speciality: "Grav" }, { name: "Flyer", speciality: "Ornithopter" }, { name: "Flyer", speciality: "Rotor" }, { name: "Flyer", speciality: "Wing" },
  { name: "Gambler" }, { name: "Gun Combat" }, { name: "Gun Combat", speciality: "Archaic" }, { name: "Gun Combat", speciality: "Energy" }, { name: "Gun Combat", speciality: "Slug" },
  { name: "Gunner" }, { name: "Gunner", speciality: "Turret" }, { name: "Gunner", speciality: "Ortillery" }, { name: "Gunner", speciality: "Screen" }, { name: "Gunner", speciality: "Capital" },
  { name: "Heavy Weapons" }, { name: "Heavy Weapons", speciality: "Artillery" }, { name: "Heavy Weapons", speciality: "Man Portable" }, { name: "Heavy Weapons", speciality: "Vehicle" },
  { name: "Investigate" }, { name: "Jack-of-All-Trades" }, { name: "Language" }, { name: "Language", speciality: "Anglic" }, { name: "Language", speciality: "Vilani" }, { name: "Language", speciality: "Zdetl" }, { name: "Language", speciality: "Oynprith" },
  { name: "Leadership" }, { name: "Mechanic" }, { name: "Medic" }, { name: "Melee" }, { name: "Melee", speciality: "Unarmed" }, { name: "Melee", speciality: "Blade" }, { name: "Melee", speciality: "Bludgeon" }, { name: "Melee", speciality: "Natural" }, { name: "Melee", speciality: "Infighting" },
  { name: "Navigation" }, { name: "Persuade" }, { name: "Pilot" }, { name: "Pilot", speciality: "Small Craft" }, { name: "Pilot", speciality: "Spacecraft" }, { name: "Pilot", speciality: "Capital Ships" },
  { name: "Profession" }, { name: "Profession", speciality: "Belter" }, { name: "Profession", speciality: "Biologicals" }, { name: "Profession", speciality: "Civil Engineering" }, { name: "Profession", speciality: "Construction" }, { name: "Profession", speciality: "Hydroponics" }, { name: "Profession", speciality: "K'kree Ritual" }, { name: "Profession", speciality: "Miner" }, { name: "Profession", speciality: "Polymers" }, { name: "Profession", speciality: "Religion" },
  { name: "Recon" }, { name: "Science" }, { name: "Science", speciality: "Archaeology" }, { name: "Science", speciality: "Astronomy" }, { name: "Science", speciality: "Belief" }, { name: "Science", speciality: "Biology" }, { name: "Science", speciality: "Chemistry" }, { name: "Science", speciality: "Cosmology" }, { name: "Science", speciality: "Cybernetics" }, { name: "Science", speciality: "Economics" }, { name: "Science", speciality: "Genetics" }, { name: "Science", speciality: "History" }, { name: "Science", speciality: "Linguistics" }, { name: "Science", speciality: "Philosophy" }, { name: "Science", speciality: "Physics" }, { name: "Science", speciality: "Planetology" }, { name: "Science", speciality: "Psionicology" }, { name: "Science", speciality: "Psychology" }, { name: "Science", speciality: "Robotics" }, { name: "Science", speciality: "Sophontology" }, { name: "Science", speciality: "Xenology" },
  { name: "Seafarer" }, { name: "Seafarer", speciality: "Ocean Ships" }, { name: "Seafarer", speciality: "Personal" }, { name: "Seafarer", speciality: "Sail" }, { name: "Seafarer", speciality: "Submarine" },
  { name: "Stealth" }, { name: "Steward" }, { name: "Streetwise" }, { name: "Survival" }, { name: "Tactics" }, { name: "Tactics", speciality: "Military" }, { name: "Tactics", speciality: "Naval" }, { name: "Vacc Suit" }
];

function travellerSkillKey(skill: { name: string; speciality?: string }) {
  return `${skill.name.toLowerCase()}|${(skill.speciality || "").toLowerCase()}`;
}

function mergeTravellerSkills(skills: TravellerSheet["skills"]) {
  const byKey = new Map(skills.map((skill) => [travellerSkillKey(skill), skill]));
  const merged = standardTravellerSkills.map((standard) => {
    const { name, speciality } = standard;
    const existing = byKey.get(travellerSkillKey({ name, speciality }));
    if (existing) {
      byKey.delete(travellerSkillKey(existing));
      return existing;
    }
    return standard;
  });
  return [...merged, ...byKey.values()];
}

function splitColumns<T>(items: T[], count: number) {
  const size = Math.ceil(items.length / count);
  return Array.from({ length: count }, (_, index) => items.slice(index * size, (index + 1) * size));
}

function normalizeTravellerHeader(raw: Record<string, unknown>): [string, string, string] {
  const fallback: [string, string, string] = ["", "", ""];
  if (Array.isArray(raw.header)) {
    const header = raw.header;
    return [0, 1, 2].map((index) => String(header[index] ?? "")) as [string, string, string];
  }
  if (raw.header && typeof raw.header === "object") {
    const header = raw.header as Record<string | number, unknown>;
    return [
      String(header.left ?? header[0] ?? ""),
      String(header.center ?? header.middle ?? header[1] ?? ""),
      String(header.right ?? header[2] ?? "")
    ];
  }
  return [
    String(raw.headerLeft || fallback[0]),
    String(raw.headerCenter || raw.headerMiddle || fallback[1]),
    String(raw.headerRight || fallback[2])
  ];
}

function normalizeTravellerSheet(input: unknown): TravellerSheet & { name?: string } {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const characteristics = raw.characteristics && typeof raw.characteristics === "object" && !Array.isArray(raw.characteristics)
    ? raw.characteristics as Record<string, unknown>
    : {};
  const skills = normalizeTravellerSkills(raw.skills);
  const equipmentInputs = [raw.equipment, raw.gear, raw.items];
  const peopleInputs = [raw.contacts, raw.people];
  const armour = [
    ...asRecordArray(raw.armour).map((item) => ({ name: String(item.name || ""), protection: item.protection ? String(item.protection) : undefined, notes: item.notes ? String(item.notes) : undefined })),
    ...compactRecords(raw.armour, (name, parts) => ({ name, protection: parts[0], notes: parts.slice(1).join(" - ") || undefined }))
  ].filter((item) => item.name);
  const weapons = [
    ...asRecordArray(raw.weapons).map((item) => ({ name: String(item.name || ""), damage: item.damage ? String(item.damage) : undefined, range: item.range ? String(item.range) : undefined, notes: item.notes ? String(item.notes) : undefined })),
    ...compactRecords(raw.weapons, (name, parts) => ({ name, damage: parts[0], range: parts[1], notes: parts.slice(2).join(" - ") || undefined }))
  ].filter((item) => item.name);
  const equipment = [
    ...equipmentInputs.flatMap((input) => asRecordArray(input).map((item) => ({ name: String(item.name || item.item || ""), quantity: item.quantity == null || item.quantity === "" ? undefined : asNumber(item.quantity), notes: item.notes ? String(item.notes) : undefined }))),
    ...equipmentInputs.flatMap((input) => compactRecords(input, (name, parts) => ({ name, quantity: parts[0] && Number.isFinite(Number.parseInt(parts[0], 10)) ? asNumber(parts[0]) : undefined, notes: (parts[0] && Number.isFinite(Number.parseInt(parts[0], 10)) ? parts.slice(1) : parts).join(" - ") || undefined })))
  ].filter((item) => item.name);
  const holdings = [
    ...asRecordArray(raw.holdings).map((item) => ({ name: String(item.name || ""), notes: item.notes ? String(item.notes) : undefined })),
    ...compactRecords(raw.holdings, (name, parts) => ({ name, notes: parts.join(" - ") || undefined }))
  ].filter((item) => item.name);
  const contacts = [
    ...peopleInputs.flatMap((input) => asRecordArray(input).map((item) => ({ name: String(item.name || ""), notes: item.notes ? String(item.notes) : undefined }))),
    ...peopleInputs.flatMap((input) => compactRecords(input, (name, parts) => ({ name, notes: parts.join(" - ") || undefined })))
  ].filter((item) => item.name);
  const psionics = [
    ...asRecordArray(raw.psionics).map((item) => ({ name: String(item.name || ""), level: item.level == null ? undefined : asNumber(item.level), notes: item.notes ? String(item.notes) : undefined })),
    ...compactRecords(raw.psionics, (name, parts) => ({ name, level: asOptionalNumber(parts[0]), notes: parts.slice(parts[0] && Number.isFinite(Number.parseInt(parts[0], 10)) ? 1 : 0).join(" - ") || undefined }))
  ].filter((item) => item.name);
  return {
    system: "traveller",
    name: raw.name ? String(raw.name) : undefined,
    header: normalizeTravellerHeader(raw),
    portrait: raw.portrait || raw.image ? String(raw.portrait || raw.image) : undefined,
    characteristics: {
      STR: asOptionalNumber(characteristics.STR),
      DEX: asOptionalNumber(characteristics.DEX),
      END: asOptionalNumber(characteristics.END),
      INT: asOptionalNumber(characteristics.INT),
      EDU: asOptionalNumber(characteristics.EDU),
      SOC: asOptionalNumber(characteristics.SOC),
      PSI: asOptionalNumber(characteristics.PSI)
    },
    skills: mergeTravellerSkills(skills),
    age: raw.age == null || raw.age === "" ? undefined : asNumber(raw.age),
    species: raw.species ? String(raw.species) : undefined,
    homeworld: raw.homeworld ? String(raw.homeworld) : undefined,
    uwp: raw.uwp ? String(raw.uwp) : undefined,
    career: raw.career ? String(raw.career) : undefined,
    rank: raw.rank ? String(raw.rank) : undefined,
    dossier: raw.dossier ? String(raw.dossier) : undefined,
    status: raw.status ? String(raw.status) : undefined,
    conditions: asStringArray(raw.conditions),
    speciesTraits: asStringArray(raw.speciesTraits || raw.traits),
    credits: raw.credits == null || raw.credits === "" ? undefined : asNumber(raw.credits),
    armour,
    weapons,
    equipment,
    holdings,
    contacts,
    psionics,
    notes: raw.notes ? String(raw.notes) : undefined
  };
}

function travellerDM(value: number): number {
  if (value <= 0) return -3;
  if (value <= 2) return -2;
  if (value <= 5) return -1;
  if (value <= 8) return 0;
  if (value <= 11) return 1;
  if (value <= 14) return 2;
  return 3;
}

const fmtMod = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
const detail = (parts: unknown[]) => parts.filter((part) => part !== undefined && part !== null && part !== "").map(String).join(" - ");
const mediaPath = (path: string) => /^https?:\/\//i.test(path) || path.startsWith("/") ? path : `/wiki/media/${path}`;

function renderTravellerSheetHtml(rawInput: string) {
  let parsed: unknown;
  try {
    parsed = yaml.parse(rawInput) || {};
  } catch (error) {
    return `<section class="tsheet tsheet-error"><p>Traveller sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const sheet = normalizeTravellerSheet(parsed);
  const chars: Array<[keyof TravellerSheet["characteristics"], string]> = [["STR", "Strength"], ["DEX", "Dexterity"], ["END", "Endurance"], ["INT", "Intellect"], ["EDU", "Education"], ["SOC", "Social Standing"]];
  // Most people have no psionic strength, so the box appears only for those who do.
  if (sheet.characteristics.PSI != null) chars.push(["PSI", "Psionic Strength"]);
  const skills = [...sheet.skills].sort((a, b) => a.name.localeCompare(b.name) || (a.speciality || "").localeCompare(b.speciality || ""));
  const columns = splitColumns(skills, 3);
  const dossier = sheet.dossier || detail([sheet.career, sheet.rank]) || "-";
  const traits = sheet.speciesTraits?.length ? sheet.speciesTraits : (sheet.species ? [sheet.species] : []);
  const weapons = sheet.weapons || [];
  const armour = sheet.armour || [];
  const equipment = sheet.equipment || [];
  const holdings = sheet.holdings || [];
  const contacts = sheet.contacts || [];
  const psionics = sheet.psionics || [];
  const header = sheet.header || ["", "", ""];
  const list = (items: string[]) => `<ul class="tsheet-skills">${items.join("")}</ul>`;
  const upload = sheet.portrait
    ? `<img src="${escapeHtml(mediaPath(sheet.portrait))}" alt="${escapeHtml(sheet.name || "Traveller portrait")}" loading="lazy" />`
    : `<strong>${escapeHtml(sheet.rank || sheet.career ? String((sheet.rank || sheet.career || "").charAt(0)).toUpperCase() : "-")}</strong><span>Upload</span>`;
  return `
<section class="tsheet">
  <header class="tsheet-registry">${header.map((part) => `<span>${escapeHtml(part)}</span>`).join("")}</header>
  <div class="tsheet-dossier">
    <div class="tsheet-upload">${upload}</div>
    <div class="tsheet-identity">
      <strong class="tsheet-name">${escapeHtml(sheet.name || "Unnamed Traveller")}</strong>
      <div class="tsheet-facts">
        <span><b>Race / Species</b>${escapeHtml(sheet.species || "-")}</span>
        <span><b>Age (Years)</b>${sheet.age ?? "-"}</span>
        <span><b>Homeworld</b>${escapeHtml(sheet.homeworld || "-")}</span>
        <span><b>Dossier</b>${escapeHtml(dossier)}</span>
      </div>
    </div>
  </div>
  <section class="tsheet-panel"><h4>Characteristics <span>Click a value to roll 2D6 + that DM</span></h4><div class="tsheet-chars">
      ${chars.map(([key, label]) => {
        const value = sheet.characteristics[key];
        const dm = value != null ? travellerDM(value) : null;
        const rollAttr = dm != null ? ` data-roll="2d6" data-mod="${dm}" data-label="${key} (${label})"` : "";
        return `<div class="tsheet-char"${rollAttr}><span class="tsheet-char-key">${key}</span><span class="tsheet-char-label">${escapeHtml(label)}</span><span class="tsheet-char-val">${value ?? "-"}</span><span class="tsheet-char-mod">${value == null ? "Mod -" : `Mod ${fmtMod(travellerDM(value))}`}</span></div>`;
      }).join("")}
    </div></section>
  <section class="tsheet-panel tsheet-band"><h4>Status &amp; Conditions <span>Wound status + active conditions</span></h4><strong class="tsheet-status">${escapeHtml(sheet.status || "-")}</strong><span>${escapeHtml(sheet.conditions?.length ? sheet.conditions.join(", ") : "No active conditions")}</span></section>
  <section class="tsheet-panel tsheet-band"><h4>Species <span>${escapeHtml(sheet.species || "-")}</span></h4><div class="badges">${traits.map((trait) => `<span>${escapeHtml(trait)}</span>`).join("")}</div></section>
  <details class="tsheet-panel tsheet-skill-details"><summary><h4>Skills <span>Total levels: ${skills.reduce((sum, skill) => sum + (skill.level ?? 0), 0)} · Click to roll</span></h4></summary>${skills.length ? `<div class="tsheet-skill-cols">${columns.map((column) => list(column.map((skill) => { const lbl = skill.name + (skill.speciality ? ` (${skill.speciality})` : ""); return `<li data-roll="2d6" data-mod="${skill.level ?? 0}" data-label="${escapeHtml(lbl)}"><span>${escapeHtml(skill.name)}${skill.speciality ? ` (${escapeHtml(skill.speciality)})` : ""}</span><span class="tsheet-skill-lvl">${skill.level ?? "−"}</span></li>`; }))).join("")}</div>` : `<p class="tsheet-empty">No skills recorded.</p>`}</details>
  <section class="tsheet-panel"><div class="tsheet-cols">
    <div><h4>Armour</h4>${armour.length ? list(armour.map((item) => `<li><span>${escapeHtml(item.name)}</span><span>${escapeHtml(detail([item.protection, item.notes]))}</span></li>`)) : `<p class="tsheet-empty">No armour recorded.</p>`}<h4>Weapons</h4>${weapons.length ? list(weapons.map((item) => `<li><span>${escapeHtml(item.name)}</span><span>${escapeHtml(detail([item.damage, item.range, item.notes]))}</span></li>`)) : `<p class="tsheet-empty">No weapons recorded yet.</p>`}</div>
    <div><h4>Items &amp; Holdings</h4>${equipment.length || holdings.length ? list([...equipment.map((item) => `<li><span>${escapeHtml(item.name)}${item.notes ? ` - ${escapeHtml(item.notes)}` : ""}</span>${item.quantity && item.quantity > 1 ? `<span class="tsheet-skill-lvl">x${item.quantity}</span>` : ""}</li>`), ...holdings.map((item) => `<li><span>${escapeHtml(item.name)}</span><span>${escapeHtml(item.notes || "")}</span></li>`)]): `<p class="tsheet-empty">No items recorded.</p>`}<h4>People &amp; Notes</h4>${contacts.length || psionics.length || sheet.notes ? list([...contacts.map((item) => `<li><span>${escapeHtml(item.name)}</span><span>${escapeHtml(item.notes || "")}</span></li>`), ...psionics.map((item) => `<li><span>${escapeHtml(item.name)}</span><span>${escapeHtml(detail([item.level, item.notes]))}</span></li>`), ...(sheet.notes ? [`<li><span>${escapeHtml(sheet.notes)}</span></li>`] : [])]) : `<p class="tsheet-empty">No people or notes recorded.</p>`}${sheet.credits != null ? `<p class="tsheet-credits">${sheet.credits.toLocaleString()} Cr</p>` : ""}</div>
  </div></section>
</section>`;
}

/** A Traveller ship's figures, in the same style as a character's sheet. */
function renderTravellerShipHtml(rawInput: string) {
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = yaml.parse(rawInput);
    raw = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch (error) {
    return `<section class="tsheet tsheet-error"><p>Ship data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const text = (value: unknown) => value == null || typeof value === "object" ? "" : String(value);
  const parts = (value: unknown) => (Array.isArray(value) ? value : [])
    .map((item) => (item && typeof item === "object" ? item as Record<string, unknown> : { name: item })).filter((item) => text(item.name));
  const box = (key: string, label: string, value: unknown, note = "") =>
    `<div class="tsheet-char"><span class="tsheet-char-key">${key}</span><span class="tsheet-char-label">${label}</span><span class="tsheet-char-val">${escapeHtml(text(value) || "-")}</span><span class="tsheet-char-mod">${escapeHtml(note)}</span></div>`;
  const fact = (label: string, value: string) => `<span><b>${label}</b>${escapeHtml(value || "-")}</span>`;
  const list = (items: Array<Record<string, unknown>>, describe: (item: Record<string, unknown>) => string, empty: string) => items.length
    ? `<ul class="tsheet-skills">${items.map((item) => `<li><span>${escapeHtml(text(item.name))}${Number(item.quantity) > 1 ? ` x${escapeHtml(text(item.quantity))}` : ""}</span><span>${escapeHtml(describe(item))}</span></li>`).join("")}</ul>`
    : `<p class="tsheet-empty">${empty}</p>`;
  const labelled = (item: Record<string, unknown>, key: string, label: string) => text(item[key]) ? `${label} ${text(item[key])}` : "";
  const system = (item: Record<string, unknown>) => detail([labelled(item, "rating", "Rating"), text(item.tons) && `${text(item.tons)} tons`, labelled(item, "power", "Power"), text(item.advantages).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()]);
  const cost = text(raw.cost) ? `MCr${text(raw.cost)}` : "";
  return `
<section class="tsheet">
  <div class="tsheet-identity">
    <strong class="tsheet-name">${escapeHtml(text(raw.name) || "Unnamed ship")}</strong>
    <div class="tsheet-facts">
      ${fact("Class", detail([text(raw.class) && `Type ${text(raw.class)}`, text(raw.tl) && `TL${text(raw.tl)}`]))}
      ${fact("Hull", detail([text(raw.tons) && `${text(raw.tons)} tons`, text(raw.configuration), text(raw.options)]))}
      ${fact("Computer", text(raw.computer))}
      ${fact("Cost", cost)}
    </div>
  </div>
  <section class="tsheet-panel"><h4>Ship figures</h4><div class="tsheet-chars">
    ${box("HULL", "Hull points", raw.hull)}${box("ARM", "Armour", raw.armour)}${box("THR", "Thrust", raw.thrust)}${box("JMP", "Jump", raw.jump)}${box("PWR", "Power", raw.power, text(raw.powerUsed) && `${text(raw.powerUsed)} used`)}${box("CARGO", "Tons", raw.cargo, text(raw.fuel) && `Fuel ${text(raw.fuel)} tons`)}
  </div></section>
  <section class="tsheet-panel"><div class="tsheet-cols">
    <div><h4>Systems</h4>${list(parts(raw.systems), system, "No systems recorded.")}</div>
    <div><h4>Software</h4>${list(parts(raw.software), (item) => labelled(item, "bandwidth", "Bandwidth"), "No software recorded.")}<h4>Crew positions</h4>${list(parts(raw.crew), () => "", "No crew positions recorded.")}</div>
  </div>${text(raw.notes) ? `<p>${escapeHtml(text(raw.notes))}</p>` : ""}</section>
</section>`;
}

/** Heading-anchor slug for in-page section links. */
function anchorize(text: string) {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function renderWikiLink(target: string, label: string, resolve?: WikiLinkResolver) {
  const hashIndex = target.indexOf("#");
  const pageTarget = (hashIndex >= 0 ? target.slice(0, hashIndex) : target).trim();
  const section = hashIndex >= 0 ? target.slice(hashIndex + 1).trim() : "";
  const defaultText = label || (section && pageTarget ? `${pageTarget} › ${section}` : section || pageTarget);
  const text = escapeHtml(defaultText.trim());
  // Same-page section link: [[#Section]]
  if (!pageTarget) return `<a class="wiki-link" href="#${escapeHtml(anchorize(section))}">${text}</a>`;
  if (!resolve) return `<a class="wiki-link">${text}</a>`;
  const { href, missing } = resolve(pageTarget);
  const fullHref = section ? `${href}#${anchorize(section)}` : href;
  const attrs = missing
    ? `class="wiki-link missing" href="${escapeHtml(fullHref)}" data-missing="true" data-target="${escapeHtml(pageTarget)}"`
    : `class="wiki-link" href="${escapeHtml(fullHref)}"`;
  return `<a ${attrs}>${text}</a>`;
}

function addHeadingIds(html: string) {
  return html.replace(/<(h[1-6])>([\s\S]*?)<\/\1>/g, (match, tag, inner) => {
    const id = anchorize(inner.replace(/<[^>]+>/g, ""));
    return id ? `<${tag} id="${id}">${inner}</${tag}>` : match;
  });
}

function linkStandaloneImages(html: string) {
  return html.replace(/<p>(<img\b[^>]*\bsrc="([^"]+)"[^>]*>)<\/p>/g, (_match, image, src) => {
    const href = escapeHtml(String(src));
    return `<p><a class="image-fullsize-link" href="${href}" target="_blank" rel="noreferrer">${image}</a></p>`;
  });
}

/** Convert wiki-link syntax, run through marked, but do not sanitize (caller wraps). */
function renderInline(markdown: string, resolve?: WikiLinkResolver, resolveMedia?: MediaPathResolver) {
  // Any leftover (nested) include markers degrade to normal links.
  const withLinks = markdown
    .replace(/!\[\[/g, "[[")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target, label) =>
      renderWikiLink(String(target), label ? String(label) : "", resolve)
    );
  let html = addHeadingIds(marked.parse(withLinks, { async: false }) as string);
  if (resolveMedia) {
    html = html.replace(/(src|href)="\/wiki\/media\/([^"]+)"/g, (_match, attr, path) => {
      return `${attr}="${escapeHtml(resolveMedia(decodeURIComponent(String(path))))}"`;
    });
  }
  return linkStandaloneImages(html);
}

/**
 * Resolve a stored media reference (frontmatter cover, portrait, etc.) to a
 * servable URL. Mirrors how inline markdown images are resolved: pass http(s)
 * URLs through untouched, otherwise strip an optional leading `wiki/media/`
 * before handing the bare relative path to `resolveMedia`. Exported so cover
 * images resolve the same way inline images do.
 */
export function mediaSrc(path: string, resolveMedia?: MediaPathResolver) {
  const trimmed = path.trim();
  if (/^https?:\/\//i.test(trimmed) || !resolveMedia) return trimmed;
  const rel = trimmed.replace(/^\/?wiki\/media\//, "");
  return resolveMedia(decodeURIComponent(rel));
}

/** Expand `:::gallery ... :::` blocks into an image grid. */
function expandGalleries(content: string, resolveMedia?: MediaPathResolver) {
  return content.replace(/:::gallery\s*([\s\S]*?):::/g, (_match, inner) => {
    const md = [...String(inner).matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)].map((m) => ({ alt: m[1], path: m[2] }));
    const items = md.length
      ? md
      : String(inner)
          .split(/\n+/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((path) => ({ alt: "", path }));
    if (!items.length) return "";
    const imgs = items
      .map((item) => `<a class="gallery-item" href="${escapeHtml(mediaSrc(item.path, resolveMedia))}" target="_blank" rel="noreferrer"><img src="${escapeHtml(mediaSrc(item.path, resolveMedia))}" alt="${escapeHtml(item.alt)}" loading="lazy" /></a>`)
      .join("");
    return `\n\n<div class="gallery">${imgs}</div>\n\n`;
  });
}

// ---- World of Darkness character sheet ----

const WOD_SYSTEM_INFO: Record<WoDSystem, { powerLabel: string; poolLabel: string; morality: string; virtueNames: [string, string, string] }> = {
  "dark-ages-vampire":  { powerLabel: "Disciplines", poolLabel: "Blood Pool", morality: "Road",      virtueNames: ["Conscience", "Self-Control", "Courage"] },
  "vampire-masquerade": { powerLabel: "Disciplines", poolLabel: "Blood Pool", morality: "Humanity",  virtueNames: ["Conscience", "Self-Control", "Courage"] },
  "werewolf-apocalypse":{ powerLabel: "Gifts",       poolLabel: "Rage",       morality: "Renown",    virtueNames: ["Conscience", "Self-Control", "Courage"] },
  "mage-ascension":     { powerLabel: "Spheres",     poolLabel: "Quintessence",morality: "Arete",    virtueNames: ["Conscience", "Self-Control", "Courage"] },
  "generic-wod":        { powerLabel: "Powers",      poolLabel: "Pool",       morality: "Morality",  virtueNames: ["Virtue I",   "Virtue II",   "Courage"] }
};

function normalizeWoDRated(input: unknown): WoDRated[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const rec = item as Record<string, unknown>;
    if (typeof rec.name === "string") {
      const descriptions = Array.isArray(rec.descriptions) ? rec.descriptions.map(String).filter(Boolean) : undefined;
      return [{ name: rec.name, score: Number(rec.score ?? 0) || 0, notes: rec.notes ? String(rec.notes) : undefined, descriptions }];
    }
    // compact: { "Alertness": 2 }
    return Object.entries(rec)
      .filter(([k]) => !["notes", "descriptions"].includes(k))
      .map(([name, val]) => ({ name, score: Number(val) || 0, notes: undefined, descriptions: undefined }));
  }).filter((r) => r.name);
}

function normalizeWoDNamed(input: unknown): { name: string; notes?: string }[] {
  if (Array.isArray(input)) {
    return input.flatMap((item: unknown) => {
      if (typeof item === "string") return item.trim() ? [{ name: item.trim() }] : [];
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const rec = item as Record<string, unknown>;
      const name = String(rec.name || rec.title || "").trim();
      if (!name) return [];
      return [{ name, notes: rec.notes ? String(rec.notes) : rec.detail ? String(rec.detail) : undefined }];
    });
  }
  return compactRecords(input, (name, parts) => ({ name, notes: parts.join(" - ") || undefined }));
}

function normalizeWoDSheet(input: unknown) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const systemRaw = String(raw.system || "");
  const SYSTEMS: WoDSystem[] = ["vampire-masquerade", "dark-ages-vampire", "werewolf-apocalypse", "mage-ascension", "generic-wod"];
  const system: WoDSystem = SYSTEMS.includes(systemRaw as WoDSystem) ? (systemRaw as WoDSystem) : "generic-wod";
  const attrs = raw.attributes && typeof raw.attributes === "object" && !Array.isArray(raw.attributes)
    ? raw.attributes as Record<string, unknown> : {};
  const virt = raw.virtues && typeof raw.virtues === "object" && !Array.isArray(raw.virtues)
    ? raw.virtues as Record<string, unknown> : {};
  const health = raw.health && typeof raw.health === "object" && !Array.isArray(raw.health)
    ? raw.health as Record<string, unknown> : {};
  const weapons = asRecordArray(raw.weapons).map((w) => ({
    name: String(w.name || ""),
    damage: w.damage ? String(w.damage) : undefined,
    notes: w.notes ? String(w.notes) : undefined
  })).filter((w) => w.name);
  const equipment = [
    ...asRecordArray(raw.equipment).map((e) => ({ name: String(e.name || ""), notes: e.notes ? String(e.notes) : undefined })),
    ...compactRecords(raw.equipment, (name, parts) => ({ name, notes: parts.join(" - ") || undefined }))
  ].filter((e) => e.name);
  return {
    system,
    name: raw.name ? String(raw.name) : undefined,
    player: raw.player ? String(raw.player) : undefined,
    clan: (raw.clan || raw.tribe || raw.tradition || raw.group) ? String(raw.clan || raw.tribe || raw.tradition || raw.group) : undefined,
    tradition: raw.tradition ? String(raw.tradition) : undefined,
    affiliation: raw.affiliation ? String(raw.affiliation) : undefined,
    chronicle: raw.chronicle ? String(raw.chronicle) : undefined,
    generation: raw.generation != null ? Number(raw.generation) || undefined : undefined,
    sire: raw.sire ? String(raw.sire) : undefined,
    nature: raw.nature ? String(raw.nature) : undefined,
    demeanor: raw.demeanor ? String(raw.demeanor) : undefined,
    essence: raw.essence ? String(raw.essence) : undefined,
    concept: raw.concept ? String(raw.concept) : undefined,
    sect: (raw.sect || raw.affiliation) ? String(raw.sect || raw.affiliation) : undefined,
    real_age: raw.real_age ? String(raw.real_age) : undefined,
    apparent_age: raw.apparent_age ? String(raw.apparent_age) : undefined,
    road: raw.road ? String(raw.road) : undefined,
    portrait: (raw.portrait || raw.image) ? String(raw.portrait || raw.image) : undefined,
    attributes: {
      strength: asOptionalNumber(attrs.strength), dexterity: asOptionalNumber(attrs.dexterity), stamina: asOptionalNumber(attrs.stamina),
      charisma: asOptionalNumber(attrs.charisma), manipulation: asOptionalNumber(attrs.manipulation), appearance: asOptionalNumber(attrs.appearance),
      perception: asOptionalNumber(attrs.perception), intelligence: asOptionalNumber(attrs.intelligence), wits: asOptionalNumber(attrs.wits)
    },
    abilities: normalizeWoDRated(raw.abilities),
    powers: normalizeWoDRated(raw.powers ?? raw.disciplines ?? raw.gifts ?? raw.spheres),
    backgrounds: normalizeWoDRated(raw.backgrounds),
    merits: normalizeWoDRated(raw.merits),
    flaws: normalizeWoDRated(raw.flaws),
    resonance: normalizeWoDRated(raw.resonance),
    virtues: {
      first: asOptionalNumber(virt.first ?? virt.conscience ?? virt.conviction),
      second: asOptionalNumber(virt.second ?? virt.self_control ?? virt.instinct),
      third: asOptionalNumber(virt.third ?? virt.courage)
    },
    willpower: asOptionalNumber(raw.willpower),
    willpower_current: asOptionalNumber(raw.willpower_current),
    // Each line names its main pool differently; they all drive the same track.
    blood: asOptionalNumber(raw.blood ?? raw.blood_pool ?? raw.rage ?? raw.quintessence),
    blood_current: asOptionalNumber(raw.blood_current ?? raw.blood_pool_current ?? raw.rage_current ?? raw.quintessence_current),
    gnosis: asOptionalNumber(raw.gnosis),
    gnosis_current: asOptionalNumber(raw.gnosis_current),
    quintessence: asOptionalNumber(raw.quintessence),
    quintessence_current: asOptionalNumber(raw.quintessence_current),
    paradox: asOptionalNumber(raw.paradox),
    // ...and its own name for the morality trait.
    humanity: asOptionalNumber(raw.humanity ?? raw.road_rating ?? raw.renown ?? raw.arete),
    health: {
      bruised: Boolean(health.bruised), hurt: Boolean(health.hurt), injured: Boolean(health.injured),
      wounded: Boolean(health.wounded), mauled: Boolean(health.mauled), crippled: Boolean(health.crippled),
      incapacitated: Boolean(health.incapacitated)
    },
    weapons, equipment,
    focus: normalizeWoDNamed(raw.focus),
    rotes: normalizeWoDNamed(raw.rotes),
    wonders: normalizeWoDNamed(raw.wonders),
    history: asStringArray(raw.history),
    description: asStringArray(raw.description),
    notes: raw.notes ? String(raw.notes) : undefined
  };
}

function renderWoDSheetHtml(rawInput: string) {
  let parsed: unknown;
  try {
    parsed = yaml.parse(rawInput) || {};
  } catch (error) {
    return `<div style="border:1px solid rgba(160,170,180,.28);padding:16px;color:#d8d1c4;font-family:Georgia,serif;"><strong style="color:#ff3834;">Sheet error:</strong> ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</div>`;
  }
  const sheet = normalizeWoDSheet(parsed);
  const info = WOD_SYSTEM_INFO[sheet.system];
  const isVampire = sheet.system === "vampire-masquerade" || sheet.system === "dark-ages-vampire";
  const isMage = sheet.system === "mage-ascension";

  const sS = "border:1px solid rgba(160,170,180,.28);background:linear-gradient(145deg,rgba(8,10,12,.94),rgba(14,18,20,.88));padding:16px 18px;";
  const hS = "margin:0 0 12px;color:#ff3834;font-size:13px;letter-spacing:.18em;text-transform:uppercase;border-bottom:1px solid rgba(160,170,180,.22);padding-bottom:8px;";
  const shS = "color:#8794a5;border-bottom:1px solid rgba(90,112,135,.45);font-size:10px;text-transform:uppercase;letter-spacing:.14em;padding-bottom:5px;margin:0 0 8px;";

  const dF = `<span style="display:inline-block;width:10px;height:10px;border:1px solid #ff3b38;background:#b92424;transform:rotate(45deg);"></span>`;
  const dE = `<span style="display:inline-block;width:10px;height:10px;border:1px solid #24445d;background:transparent;transform:rotate(45deg);"></span>`;
  const bF = `<span style="display:inline-block;width:8px;height:8px;border:1px solid #ff3b38;background:#b92424;"></span>`;
  const bE = `<span style="display:inline-block;width:8px;height:8px;border:1px solid #24445d;background:transparent;"></span>`;

  const diamonds = (score: number | undefined, max = 5) => {
    const n = Math.min(Math.max(0, score ?? 0), max);
    return `<span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;justify-content:flex-end;min-width:${Math.max(80, max * 15)}px">${Array.from({ length: max }, (_, i) => i < n ? dF : dE).join("")}</span>`;
  };
  const boxRow = (current: number | undefined, max: number) => {
    const n = Math.min(Math.max(0, current ?? 0), max);
    return `<span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;justify-content:flex-end;min-width:${Math.max(80, max * 13)}px">${Array.from({ length: max }, (_, i) => i < n ? bF : bE).join("")}</span>`;
  };
  const attrRow = (label: string, score: number | undefined, note?: string) =>
    `<div style="display:grid;grid-template-columns:minmax(96px,1fr) auto;gap:12px;align-items:center;margin:10px 0;"><div><span style="color:#c6c1b5;text-transform:uppercase;letter-spacing:.04em;font-size:12px;">${escapeHtml(label)}</span>${note ? `<span style="color:#607083;font-size:9px;margin-left:8px;text-transform:uppercase;">${escapeHtml(note)}</span>` : ""}</div>${diamonds(score)}</div>`;

  const a = sheet.attributes ?? {};
  const v = sheet.virtues ?? {};
  const wp = sheet.willpower ?? 10;
  const wpc = sheet.willpower_current ?? wp;
  const bp = sheet.blood ?? 0;
  const bpc = sheet.blood_current ?? bp;
  const gn = sheet.gnosis ?? 0;
  const gnc = sheet.gnosis_current ?? gn;
  const hum = sheet.humanity ?? 0;
  const morality = sheet.road || info.morality;

  // Categorise abilities into VtM columns
  const VTM_TALENTS = new Set(["Alertness","Athletics","Awareness","Brawl","Dodge","Empathy","Expression","Intimidation","Leadership","Primal-Urge","Streetwise","Subterfuge"]);
  const VTM_SKILLS  = new Set(["Animal Ken","Crafts","Drive","Etiquette","Firearms","Larceny","Meditation","Melee","Performance","Ride","Security","Stealth","Survival","Technology"]);
  const talents: WoDRated[] = [], skills: WoDRated[] = [], knowledges: WoDRated[] = [];
  for (const ab of sheet.abilities ?? []) {
    if (VTM_TALENTS.has(ab.name)) talents.push(ab);
    else if (VTM_SKILLS.has(ab.name)) skills.push(ab);
    else knowledges.push(ab);
  }
  const [colA, labelA, colB, labelB, colC, labelC] = isVampire
    ? [talents, "Talents", skills, "Skills", knowledges, "Knowledges"]
    : [(sheet.abilities ?? []).slice(0, 10), "Abilities I",
       (sheet.abilities ?? []).slice(10, 20), "Abilities II",
       (sheet.abilities ?? []).slice(20), "Abilities III"];

  const abilRows = (items: WoDRated[]) => items.map(ab => attrRow(ab.name, ab.score, ab.notes)).join("");

  // Portrait
  const portrait = sheet.portrait
    ? `<img src="${escapeHtml(mediaPath(sheet.portrait))}" alt="${escapeHtml(sheet.name || "portrait")}" style="width:70px;height:70px;object-fit:cover;border:1px solid rgba(255,60,60,.45);filter:saturate(.92) contrast(1.08);" />`
    : `<div style="width:70px;height:70px;border:1px solid rgba(255,60,60,.45);display:flex;align-items:center;justify-content:center;font-size:24px;color:#ff3834;">${escapeHtml((sheet.name || " ").charAt(0).toUpperCase())}</div>`;

  // Header info grid
  const hFields = [
    { label: "Chronicle",            value: sheet.chronicle },
    { label: "Generation",           value: sheet.generation ? `${sheet.generation}th` : undefined },
    { label: "Sire",                 value: sheet.sire },
    { label: "Nature",               value: sheet.nature },
    { label: "Demeanor",             value: sheet.demeanor },
    { label: "Real Age / Date of Birth", value: sheet.real_age },
    { label: "Apparent Age",         value: sheet.apparent_age },
    { label: "Sect",                 value: sheet.sect },
  ].filter(f => f.value != null && f.value !== "");
  if (!hFields.length && sheet.concept) hFields.push({ label: "Concept", value: sheet.concept });
  if (!hFields.length) hFields.push({ label: "Name", value: sheet.name });
  const hFieldsHtml = hFields.map(f =>
    `<div style="border-bottom:1px solid rgba(90,112,135,.45);padding:8px 4px;"><div style="color:#66707e;font-size:9px;text-transform:uppercase;letter-spacing:.16em;">${escapeHtml(f.label)}</div><div style="color:#f1eadb;font-family:Consolas,monospace;font-size:12px;margin-top:6px;">${escapeHtml(String(f.value ?? "-"))}</div></div>`
  ).join("");

  // Disciplines/Powers
  const dotPfx = ["•","••","•••","••••","•••••"];
  const powersHtml = (sheet.powers ?? []).map(p => {
    const descs = p.descriptions ?? [];
    const descHtml = descs.length ? `<ul style="margin:8px 0 0 16px;padding:0;color:#cfc7b8;line-height:1.55;font-family:Consolas,monospace;font-size:12px;">${descs.map((d, i) => `<li>${dotPfx[i] ?? "•"} ${escapeHtml(d)}</li>`).join("")}</ul>` : "";
    return `<div style="border-bottom:1px solid rgba(90,112,135,.35);padding:8px 0;"><div style="display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center;"><strong style="color:#e8dfcf;text-transform:uppercase;letter-spacing:.06em;font-size:12px;">${escapeHtml(p.name)}</strong>${diamonds(p.score)}</div>${descHtml}</div>`;
  }).join("");

  // Merits / Flaws / Backgrounds
  const ratedList = (items: WoDRated[], label: string) => items.length
    ? `<div><h4 style="${shS}">${escapeHtml(label)}</h4><ul style="margin:0;padding-left:16px;color:#cfc7b8;line-height:1.65;">${items.map(m => `<li>${escapeHtml(m.name)} ${diamonds(m.score)}</li>`).join("")}</ul></div>`
    : "";
  const bgHtml = (sheet.backgrounds ?? []).length
    ? `<h4 style="${shS}">Backgrounds</h4><ul style="margin:0;padding-left:16px;color:#cfc7b8;line-height:1.65;">${(sheet.backgrounds ?? []).map(b => `<li>${escapeHtml(b.name)} ${diamonds(b.score)}</li>`).join("")}</ul>`
    : "";

  // Equipment
  const gearItems = [...(sheet.weapons ?? []), ...(sheet.equipment ?? [])].filter(i => i.name);
  const gearHtml = gearItems.length
    ? `<div style="margin-top:18px;border:1px solid rgba(160,170,180,.28);padding:14px 18px;background:rgba(0,0,0,.3);"><h3 style="${hS}">Equipment</h3><ul style="margin:0;padding-left:16px;color:#cfc7b8;line-height:1.65;">${gearItems.map(i => { const detail = [("damage" in i ? i.damage : undefined), i.notes].filter(Boolean).join(" · "); return `<li>${escapeHtml(i.name)}${detail ? ` <span style="color:#607083;font-size:11px;">(${escapeHtml(detail)})</span>` : ""}</li>`; }).join("")}</ul></div>`
    : "";

  const notesHtml = sheet.notes
    ? `<div style="margin-top:18px;border:1px solid rgba(160,170,180,.28);padding:14px 18px;background:rgba(0,0,0,.3);"><h3 style="${hS}">Notes</h3><p style="color:#cfc7b8;line-height:1.6;white-space:pre-wrap;margin:0;">${escapeHtml(sheet.notes)}</p></div>`
    : "";

  if (isMage) {
    const MAGE_TALENTS = new Set(["Alertness","Athletics","Awareness","Brawl","Dodge","Empathy","Expression","Intimidation","Leadership","Streetwise","Subterfuge"]);
    const MAGE_SKILLS = new Set(["Animal Ken","Crafts","Drive","Etiquette","Firearms","Meditation","Melee","Performance","Stealth","Survival","Technology"]);
    const mageTalents: WoDRated[] = [], mageSkills: WoDRated[] = [], mageKnowledges: WoDRated[] = [];
    for (const ab of sheet.abilities ?? []) {
      if (MAGE_TALENTS.has(ab.name)) mageTalents.push(ab);
      else if (MAGE_SKILLS.has(ab.name)) mageSkills.push(ab);
      else mageKnowledges.push(ab);
    }
    const mageSpheres = (() => {
      const defaults = ["Correspondence","Entropy","Forces","Life","Matter","Mind","Prime","Spirit","Time"];
      const existing = new Map((sheet.powers ?? []).map((p) => [p.name.toLowerCase(), p]));
      return defaults.map((name) => existing.get(name.toLowerCase()) || { name, score: 0 });
    })();
    const mageList = (items: WoDRated[]) =>
      `<ul class="mage-rated">${items.map((item) => `<li><span>${escapeHtml(item.name)}${item.notes ? `<em>${escapeHtml(item.notes)}</em>` : ""}</span>${diamonds(item.score)}</li>`).join("")}</ul>`;
    const mageTextList = (items: { name: string; notes?: string }[], empty: string) =>
      items.length ? `<ul class="mage-lines">${items.map((item) => `<li><b>${escapeHtml(item.name)}</b>${item.notes ? `<span>${escapeHtml(item.notes)}</span>` : ""}</li>`).join("")}</ul>` : `<p class="mage-empty">${escapeHtml(empty)}</p>`;
    const textBlock = (title: string, lines?: string[]) =>
      `<section class="mage-panel"><h4>${escapeHtml(title)}</h4>${lines?.length ? `<ul class="mage-lines">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : `<p class="mage-empty">-</p>`}</section>`;
    const mageHeaderFacts = [
      ["Player", sheet.player],
      ["Chronicle", sheet.chronicle],
      ["Nature", sheet.nature],
      ["Demeanor", sheet.demeanor],
      ["Essence", sheet.essence],
      ["Tradition", sheet.tradition || sheet.clan],
      ["Affiliation", sheet.affiliation || sheet.sect],
      ["Concept", sheet.concept]
    ].map(([label, value]) => `<div><span>${escapeHtml(String(label))}</span><b>${escapeHtml(String(value || "-"))}</b></div>`).join("");
    const poolPanel = (label: string, current: number | undefined, max: number | undefined, fallbackMax = 10) => {
      const cap = Math.max(1, max ?? current ?? fallbackMax);
      return `<div class="mage-pool"><span>${escapeHtml(label)}</span>${boxRow(current, cap)}<b>${escapeHtml(String(current ?? 0))}${max != null ? ` / ${max}` : ""}</b></div>`;
    };
    const gear = [...(sheet.weapons ?? []), ...(sheet.equipment ?? [])];

    return `
<section class="mage-sheet">
  <header class="mage-header">
    <div class="mage-sigil">${portrait}</div>
    <div>
      <span class="mage-kicker">Mage: The Ascension</span>
      <h3>${escapeHtml(sheet.name || "Unnamed Mage")}</h3>
      <p>${escapeHtml([sheet.tradition || sheet.clan, sheet.essence, sheet.concept].filter(Boolean).join(" - ") || "Awakened character")}</p>
    </div>
    <div class="mage-header-facts">${mageHeaderFacts}</div>
  </header>

  <div class="mage-grid mage-attrs">
    <section class="mage-panel"><h4>Physical</h4>${attrRow("Strength", a.strength)}${attrRow("Dexterity", a.dexterity)}${attrRow("Stamina", a.stamina)}</section>
    <section class="mage-panel"><h4>Social</h4>${attrRow("Charisma", a.charisma)}${attrRow("Manipulation", a.manipulation)}${attrRow("Appearance", a.appearance)}</section>
    <section class="mage-panel"><h4>Mental</h4>${attrRow("Perception", a.perception)}${attrRow("Intelligence", a.intelligence)}${attrRow("Wits", a.wits)}</section>
  </div>

  <div class="mage-grid mage-abilities">
    <section class="mage-panel"><h4>Talents</h4>${mageList(mageTalents)}</section>
    <section class="mage-panel"><h4>Skills</h4>${mageList(mageSkills)}</section>
    <section class="mage-panel"><h4>Knowledges</h4>${mageList(mageKnowledges)}</section>
  </div>

  <div class="mage-main">
    <section class="mage-panel mage-spheres"><h4>Spheres</h4>${mageList(mageSpheres)}</section>
    <section class="mage-panel"><h4>Backgrounds</h4>${mageList(sheet.backgrounds ?? [])}</section>
    <section class="mage-panel"><h4>Resonance</h4>${mageList(sheet.resonance ?? [])}</section>
    <section class="mage-panel"><h4>Focus</h4>${mageTextList(sheet.focus ?? [], "No focus tools recorded.")}</section>
  </div>

  <div class="mage-pools">
    ${poolPanel("Arete", sheet.humanity, 10)}
    ${poolPanel("Willpower", wpc, wp)}
    ${poolPanel("Quintessence", sheet.quintessence_current ?? bpc, sheet.quintessence ?? bp)}
    ${poolPanel("Paradox", sheet.paradox, 10)}
  </div>

  <div class="mage-bottom">
    <section class="mage-panel"><h4>Rotes</h4>${mageTextList(sheet.rotes ?? [], "No rotes recorded.")}</section>
    <section class="mage-panel"><h4>Wonders</h4>${mageTextList(sheet.wonders ?? [], "No wonders recorded.")}</section>
    <section class="mage-panel"><h4>Merits &amp; Flaws</h4>${mageList([...(sheet.merits ?? []), ...(sheet.flaws ?? []).map((f) => ({ ...f, name: `Flaw: ${f.name}` }))])}</section>
    <section class="mage-panel"><h4>Gear &amp; Combat</h4>${gear.length ? mageTextList(gear.map((item) => ({ name: item.name, notes: [("damage" in item ? item.damage : undefined), item.notes].filter(Boolean).join(" - ") || undefined })), "No gear recorded.") : `<p class="mage-empty">No gear recorded.</p>`}</section>
  </div>

  <div class="mage-bottom">
    ${textBlock("History", sheet.history)}
    ${textBlock("Description", sheet.description)}
    ${sheet.notes ? `<section class="mage-panel"><h4>Notes</h4><p>${escapeHtml(sheet.notes)}</p></section>` : ""}
  </div>
</section>`;
  }

  return `
<div style="background:#080b0d;color:#d8d1c4;border:1px solid rgba(160,170,180,.24);padding:18px;margin:20px 0;font-family:Georgia,'Times New Roman',serif;box-shadow:0 0 28px rgba(0,0,0,.42) inset;">
  <section style="border:1px solid rgba(160,170,180,.28);background:linear-gradient(135deg,rgba(8,10,12,.98),rgba(18,22,25,.9));padding:18px;margin-bottom:18px;">
    <div style="display:grid;grid-template-columns:220px 1fr;gap:22px;align-items:center;">
      <div>
        <h3 style="margin:0 0 14px;color:#ff3834;font-size:13px;letter-spacing:.18em;text-transform:uppercase;">Visage</h3>
        <div style="display:grid;grid-template-columns:74px 1fr;gap:14px;align-items:center;">
          ${portrait}
          <div>
            <div style="color:#6f7782;font-size:9px;text-transform:uppercase;letter-spacing:.14em;">${sheet.clan ? "Clan" : "Type"}</div>
            <div style="color:#f1eadb;font-size:18px;font-variant:small-caps;">${escapeHtml(sheet.clan || sheet.concept || info.powerLabel)}</div>
            <div style="color:#6f7782;font-size:9px;text-transform:uppercase;letter-spacing:.14em;margin-top:8px;">Archetype / Concept</div>
            <div style="color:#cfc7b8;font-size:12px;text-transform:uppercase;letter-spacing:.08em;">${escapeHtml([sheet.nature, sheet.concept].filter(Boolean).join("/") || "-")}</div>
          </div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,minmax(120px,1fr));gap:16px;text-align:center;">${hFieldsHtml}</div>
    </div>
  </section>

  <div style="display:grid;grid-template-columns:repeat(3,minmax(220px,1fr));gap:18px;margin-bottom:18px;">
    <section style="${sS}"><h3 style="${hS}">Physical Attributes</h3>${attrRow("Strength", a.strength)}${attrRow("Dexterity", a.dexterity)}${attrRow("Stamina", a.stamina)}</section>
    <section style="${sS}"><h3 style="${hS}">Social Attributes</h3>${attrRow("Charisma", a.charisma)}${attrRow("Manipulation", a.manipulation)}${attrRow("Appearance", a.appearance)}</section>
    <section style="${sS}"><h3 style="${hS}">Mental Attributes</h3>${attrRow("Perception", a.perception)}${attrRow("Intelligence", a.intelligence)}${attrRow("Wits", a.wits)}</section>
  </div>

  <div style="display:grid;grid-template-columns:repeat(3,minmax(220px,1fr));gap:18px;margin-bottom:18px;">
    <section style="${sS}min-height:300px;"><h3 style="${hS}">${escapeHtml(labelA)}</h3>${abilRows(colA as WoDRated[])}</section>
    <section style="${sS}min-height:300px;"><h3 style="${hS}">${escapeHtml(labelB)}</h3>${abilRows(colB as WoDRated[])}</section>
    <section style="${sS}min-height:300px;"><h3 style="${hS}">${escapeHtml(labelC)}</h3>${abilRows(colC as WoDRated[])}</section>
  </div>

  <div style="display:grid;grid-template-columns:minmax(280px,1fr) minmax(280px,1fr);gap:18px;margin-bottom:18px;">
    <section style="${sS}">
      <h3 style="${hS}">${escapeHtml(info.powerLabel)}</h3>
      ${powersHtml || `<div style="color:#4a5562;font-size:11px;padding:8px 0;">No ${escapeHtml(info.powerLabel.toLowerCase())} recorded.</div>`}
    </section>
    <section style="${sS}">
      <h3 style="${hS}">Merits &amp; Flaws</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:16px;">${ratedList(sheet.merits ?? [], "Merits")}${ratedList(sheet.flaws ?? [], "Flaws")}</div>
      ${bgHtml}
    </section>
  </div>

  <div style="display:grid;grid-template-columns:repeat(5,minmax(150px,1fr));gap:18px;">
    <section style="${sS}">
      <h3 style="${hS}">Health</h3>
      <div style="text-align:center;">${boxRow(0, 7)}<div style="color:#7e8793;font-family:Consolas,monospace;font-size:10px;margin-top:10px;">Tracked in play</div></div>
    </section>
    <section style="${sS}">
      <h3 style="${hS}">Willpower</h3>
      <div style="text-align:center;">${boxRow(wpc, wp)}<div style="color:#ff3834;font-size:22px;margin-top:10px;">${wpc}</div></div>
    </section>
    ${bp > 0 ? `<section style="${sS}"><h3 style="${hS}">${escapeHtml(info.poolLabel)}</h3><div style="text-align:center;">${boxRow(bpc, bp)}<div style="color:#ff3834;font-family:Consolas,monospace;font-size:12px;margin-top:10px;">${bpc} / ${bp}</div></div></section>` : `<section style="${sS}"><h3 style="${hS}">${escapeHtml(info.poolLabel)}</h3><div style="text-align:center;color:#4a5562;font-size:11px;">Track in play</div></section>`}
    ${gn > 0 ? `<section style="${sS}"><h3 style="${hS}">Gnosis</h3><div style="text-align:center;">${boxRow(gnc, gn)}<div style="color:#ff3834;font-family:Consolas,monospace;font-size:12px;margin-top:10px;">${gnc} / ${gn}</div></div></section>` : ""}
    <section style="${sS}">
      <h3 style="${hS}">${escapeHtml(morality)}</h3>
      <div style="text-align:center;">${hum > 0 ? `<div style="color:#ff3834;font-size:28px;">${hum}</div>${diamonds(hum, 10)}` : `<div style="color:#4a5562;font-size:11px;">Set value</div>`}</div>
    </section>
    <section style="${sS}">
      <h3 style="${hS}">Virtues</h3>
      <div style="display:grid;gap:8px;color:#cfc7b8;font-size:11px;"><div>${escapeHtml(info.virtueNames[0])} ${diamonds(v.first)}</div><div>${escapeHtml(info.virtueNames[1])} ${diamonds(v.second)}</div><div>${escapeHtml(info.virtueNames[2])} ${diamonds(v.third)}</div></div>
    </section>
  </div>
  ${gearHtml}${notesHtml}
</div>`;
}

/**
 * Sheet templates are written multi-line and indented for readability, but
 * Markdown reads a 4-space-indented line as a code block and a blank line as the
 * end of a raw-HTML block. Either one shreds the sheet into escaped source text
 * (it only bites when optional sections render empty). Collapsing the whitespace
 * between tags leaves one HTML block that `marked` passes through untouched.
 */
function compactSheetHtml(html: string) {
  return html.replace(/>\s+</g, "><").trim();
}

/** Expand fenced `traveller-sheet` and `traveller-ship` YAML blocks into the designed sheets. */
function expandTravellerSheets(content: string) {
  content = content.replace(/```traveller-ship\s*\n([\s\S]*?)```/g, (_match, inner) => `\n\n${compactSheetHtml(renderTravellerShipHtml(String(inner)))}\n\n`);
  return content.replace(/```traveller-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderTravellerSheetHtml(String(inner)))}\n\n`;
  });
}

function ykList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/\n|,/).map((item) => item.trim()).filter(Boolean);
  if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([name, note]) => note ? `${name} - ${String(note)}` : name);
  return [];
}

function ykRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function renderYellowKingParisSheetHtml(rawInput: string) {
  let raw: Record<string, unknown>;
  try {
    raw = yaml.parse(rawInput) || {};
  } catch (error) {
    return `<section class="yksheet yksheet-error"><p>Yellow King sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }

  const abilities = ykRecord(raw.generalAbilities || raw.general || raw.abilities);
  const investigative = ykList(raw.investigativeAbilities || raw.investigative);
  const pushes = asNumber(raw.pushes, 2);
  const generalNames = [
    "Athletics (Physical)", "Composure (Presence)", "Fighting (Physical)", "First Aid (Focus)", "Health (Physical)",
    "Mechanics (Focus)", "Preparedness (Presence)", "Riding (Physical)", "Sense Trouble (Presence)", "Sneaking (Focus)"
  ];
  const ratingFor = (label: string) => {
    const simple = label.replace(/\s*\([^)]+\)\s*$/, "");
    const value = abilities[label] ?? abilities[simple] ?? abilities[simple.toLowerCase()] ?? abilities[label.toLowerCase()];
    return value == null || value === "" ? "" : String(value);
  };
  const linedRows = (items: string[], count: number) => Array.from({ length: Math.max(count, items.length) }, (_, index) =>
    `<li>${escapeHtml(items[index] || "")}</li>`
  ).join("");
  const pushesHtml = Array.from({ length: Math.max(0, pushes) }, () => `<span></span>`).join("");

  return `<section class="yksheet" data-yk-sheet="${escapeHtml(JSON.stringify([raw.name || "", raw.player || ""]))}">
  <header class="yksheet-head">
    <h3>Paris</h3>
    <div></div>
    <h4>Character Sheet</h4>
  </header>
  <div class="yksheet-fields">
    <div><b>Name</b><span>${escapeHtml(String(raw.name || ""))}</span></div>
    <div><b>Player</b><span>${escapeHtml(String(raw.player || ""))}</span></div>
    <div><b>Field</b><span>${escapeHtml(String(raw.field || ""))}</span></div>
    <div><b>Drive</b><span>${escapeHtml(String(raw.drive || ""))}</span></div>
  </div>
  <div class="yksheet-grid">
    <section class="yksheet-panel">
      <h5>Investigative Abilities</h5>
      <ul class="yksheet-lines">${linedRows(investigative, 5)}</ul>
      <div class="yksheet-pushes"><strong>Pushes (${pushes}):</strong>${pushesHtml}</div>
      <h5>General Abilities</h5>
      <div class="yksheet-abilities">
        ${generalNames.map((label) => `<div class="yksheet-ability"><span class="yksheet-ability-name">${escapeHtml(label)}</span><span class="yksheet-ability-pool" role="group" aria-label="${escapeHtml(label)} spent points">${Array.from({ length: 7 }, (_, index) => `<input class="yksheet-spend-dot" type="checkbox" data-yk-dot="${escapeHtml(label)}:${index}" aria-label="${escapeHtml(label)} point ${index + 1} spent" />`).join("")}</span><b>${escapeHtml(ratingFor(label))}</b></div>`).join("")}
      </div>
    </section>
    <section class="yksheet-panel">
      <div class="yksheet-anchor"><em>I Rely On</em><p>${escapeHtml(String(raw.relyOn || raw.rely_on || ""))}</p></div>
      <div class="yksheet-anchor"><em>I Seek To Protect</em><p>${escapeHtml(String(raw.seekToProtect || raw.protect || raw.seek_to_protect || ""))}</p></div>
      <div class="yksheet-business"><em>That Deuced Peculiar Business</em><p>${escapeHtml(String(raw.peculiarBusiness || raw.business || raw.thatDeucedPeculiarBusiness || ""))}</p></div>
    </section>
  </div>
  <div class="yksheet-anchor yksheet-notes"><em>Player Notes</em><p>${escapeHtml(String(raw.playerNotes ?? raw.player_notes ?? "")).replace(/\r?\n/g, "&#10;")}</p></div>
</section>`;
}

function expandYellowKingParisSheets(content: string) {
  return content.replace(/```yellow-king-paris-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderYellowKingParisSheetHtml(String(inner)))}\n\n`;
  });
}

/** Expand fenced `wod-sheet` YAML blocks into the WoD character sheet. */
function expandWoDSheets(content: string) {
  return content.replace(/```wod-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderWoDSheetHtml(String(inner)))}\n\n`;
  });
}

// ---- D&D 5e / Pathfinder 2e character sheet ----

const DND_ABILITIES: { key: string; label: string; short: string }[] = [
  { key: "str", label: "Strength",     short: "STR" },
  { key: "dex", label: "Dexterity",    short: "DEX" },
  { key: "con", label: "Constitution", short: "CON" },
  { key: "int", label: "Intelligence", short: "INT" },
  { key: "wis", label: "Wisdom",       short: "WIS" },
  { key: "cha", label: "Charisma",     short: "CHA" }
];

const DND_SKILLS: { name: string; ability: string }[] = [
  { name: "Acrobatics",      ability: "dex" }, { name: "Animal Handling", ability: "wis" },
  { name: "Arcana",          ability: "int" }, { name: "Athletics",       ability: "str" },
  { name: "Deception",       ability: "cha" }, { name: "History",         ability: "int" },
  { name: "Insight",         ability: "wis" }, { name: "Intimidation",    ability: "cha" },
  { name: "Investigation",   ability: "int" }, { name: "Medicine",        ability: "wis" },
  { name: "Nature",          ability: "int" }, { name: "Perception",      ability: "wis" },
  { name: "Performance",     ability: "cha" }, { name: "Persuasion",      ability: "cha" },
  { name: "Religion",        ability: "int" }, { name: "Sleight of Hand", ability: "dex" },
  { name: "Stealth",         ability: "dex" }, { name: "Survival",        ability: "wis" }
];

const PF2_SKILLS: { key: string; name: string; ability: string }[] = [
  { key: "acrobatics",   name: "Acrobatics",   ability: "dex" },
  { key: "arcana",       name: "Arcana",       ability: "int" },
  { key: "athletics",    name: "Athletics",    ability: "str" },
  { key: "crafting",     name: "Crafting",     ability: "int" },
  { key: "deception",    name: "Deception",    ability: "cha" },
  { key: "diplomacy",    name: "Diplomacy",    ability: "cha" },
  { key: "intimidation", name: "Intimidation", ability: "cha" },
  { key: "lore",         name: "Lore",         ability: "int" },
  { key: "medicine",     name: "Medicine",     ability: "wis" },
  { key: "nature",       name: "Nature",       ability: "wis" },
  { key: "occultism",    name: "Occultism",    ability: "int" },
  { key: "performance",  name: "Performance",  ability: "cha" },
  { key: "religion",     name: "Religion",     ability: "wis" },
  { key: "society",      name: "Society",      ability: "int" },
  { key: "stealth",      name: "Stealth",      ability: "dex" },
  { key: "survival",     name: "Survival",     ability: "wis" },
  { key: "thievery",     name: "Thievery",     ability: "dex" }
];

const PF2_RANK_BONUS: Record<string, number> = { U: 0, T: 2, E: 4, M: 6, L: 8 };
const PF2_RANK_LABEL: Record<string, string> = { U: "Untrained", T: "Trained", E: "Expert", M: "Master", L: "Legendary" };

const SAVE_ABBREV: Record<string, string> = {
  strength: "str", dexterity: "dex", constitution: "con",
  intelligence: "int", wisdom: "wis", charisma: "cha"
};

function dndAbilMod(score: number) { return Math.floor((score - 10) / 2); }
function dndProfBonus(level: number) { return Math.ceil(level / 4) + 1; }
function dndFmt(n: number) { return n >= 0 ? `+${n}` : String(n); }
function pf2Rank(value: unknown, fallback = "U") {
  const raw = String(value ?? fallback).trim().toUpperCase();
  if (raw === "UNTRAINED") return "U";
  if (raw === "TRAINED") return "T";
  if (raw === "EXPERT") return "E";
  if (raw === "MASTER") return "M";
  if (raw === "LEGENDARY") return "L";
  return PF2_RANK_BONUS[raw] != null ? raw : fallback;
}

function normalizeDnDSheet(input: unknown) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const system = String(raw.system || "") === "pathfinder2" ? "pathfinder2" as const : "dnd5e" as const;
  const abilRaw = raw.ability_scores && typeof raw.ability_scores === "object" && !Array.isArray(raw.ability_scores)
    ? raw.ability_scores as Record<string, unknown> : {};
  const spellRaw = raw.spellcasting && typeof raw.spellcasting === "object" && !Array.isArray(raw.spellcasting)
    ? raw.spellcasting as Record<string, unknown> : null;
  const deathRaw = raw.death_saves && typeof raw.death_saves === "object" && !Array.isArray(raw.death_saves)
    ? raw.death_saves as Record<string, unknown> : {};
  const coinsRaw = raw.coins && typeof raw.coins === "object" && !Array.isArray(raw.coins)
    ? raw.coins as Record<string, unknown> : {};
  const skillRankRaw = raw.skill_ranks && typeof raw.skill_ranks === "object" && !Array.isArray(raw.skill_ranks)
    ? raw.skill_ranks as Record<string, unknown> : {};
  const saveRankRaw = raw.save_ranks && typeof raw.save_ranks === "object" && !Array.isArray(raw.save_ranks)
    ? raw.save_ranks as Record<string, unknown> : {};
  const rankMap = (value: Record<string, unknown>) => Object.fromEntries(
    Object.entries(value).map(([key, rank]) => [key.trim().toLowerCase().replace(/\s+/g, "_"), pf2Rank(rank)])
  );
  const level = Math.max(1, asNumber(raw.level, 1));
  const profBonus = raw.proficiency_bonus != null ? asNumber(raw.proficiency_bonus) : dndProfBonus(level);
  const savesRaw = asStringArray(raw.saving_throw_proficiencies).map((s) => {
    const low = s.toLowerCase();
    return SAVE_ABBREV[low] ?? low;
  });
  const attacks = asRecordArray(raw.attacks).map((a) => ({
    name: String(a.name || ""), bonus: a.bonus ? String(a.bonus) : undefined,
    damage: a.damage ? String(a.damage) : undefined, notes: a.notes ? String(a.notes) : undefined
  })).filter((a) => a.name);
  const spells = spellRaw && Array.isArray(spellRaw.spells)
    ? spellRaw.spells.flatMap((s: unknown) => {
        if (!s || typeof s !== "object" || Array.isArray(s)) return [];
        const sr = s as Record<string, unknown>;
        return [{ level: Number(sr.level ?? 0), slots: asOptionalNumber(sr.slots), used: asOptionalNumber(sr.used), list: asStringArray(sr.list) }];
      })
    : [];
  const equipment = [
    ...asRecordArray(raw.equipment).map((e) => ({ name: String(e.name || e.item || ""), quantity: asOptionalNumber(e.quantity), notes: e.notes ? String(e.notes) : undefined })),
    ...compactRecords(raw.equipment, (name, parts) => ({ name, quantity: parts[0] && Number.isFinite(+parts[0]) ? +parts[0] : undefined, notes: (parts[0] && Number.isFinite(+parts[0]) ? parts.slice(1) : parts).join(", ") || undefined }))
  ].filter((e) => e.name);
  const actions = [
    ...asRecordArray(raw.actions).map((a) => ({
      name: String(a.name || ""),
      action: a.action ? String(a.action) : undefined,
      traits: asStringArray(a.traits),
      notes: a.notes ? String(a.notes) : undefined
    })),
    ...compactRecords(raw.actions, (name, parts) => ({ name, action: parts[0], traits: [], notes: parts.slice(1).join(", ") || undefined }))
  ].filter((a) => a.name);
  const feats = [
    ...asRecordArray(raw.feats).map((f) => ({
      name: String(f.name || ""),
      type: f.type ? String(f.type) : undefined,
      level: asOptionalNumber(f.level),
      notes: f.notes ? String(f.notes) : undefined
    })),
    ...compactRecords(raw.feats, (name, parts) => ({ name, type: parts[0], level: parts[1] && Number.isFinite(+parts[1]) ? +parts[1] : undefined, notes: parts.slice(parts[1] && Number.isFinite(+parts[1]) ? 2 : 1).join(", ") || undefined }))
  ].filter((f) => f.name);
  const scores: Record<string, number> = {};
  for (const { key } of DND_ABILITIES) scores[key] = asNumber(abilRaw[key], 10);
  return {
    system, name: raw.name ? String(raw.name) : undefined,
    class: raw.class ? String(raw.class) : undefined, subclass: raw.subclass ? String(raw.subclass) : undefined,
    level, race: raw.race ? String(raw.race) : undefined,
    ancestry: raw.ancestry ? String(raw.ancestry) : (raw.race ? String(raw.race) : undefined),
    heritage: raw.heritage ? String(raw.heritage) : undefined,
    background: raw.background ? String(raw.background) : undefined, alignment: raw.alignment ? String(raw.alignment) : undefined,
    deity: raw.deity ? String(raw.deity) : undefined,
    size: raw.size ? String(raw.size) : undefined,
    keyAbility: raw.key_ability ? String(raw.key_ability) : undefined,
    xp: asOptionalNumber(raw.xp), player: raw.player ? String(raw.player) : undefined,
    portrait: raw.portrait ? String(raw.portrait) : undefined,
    inspiration: Boolean(raw.inspiration),
    personalityTraits: raw.personality_traits ? String(raw.personality_traits) : undefined,
    ideals: raw.ideals ? String(raw.ideals) : undefined,
    bonds: raw.bonds ? String(raw.bonds) : undefined,
    flaws: raw.flaws ? String(raw.flaws) : undefined,
    appearance: {
      age: raw.age ? String(raw.age) : undefined,
      height: raw.height ? String(raw.height) : undefined,
      weight: raw.weight ? String(raw.weight) : undefined,
      eyes: raw.eyes ? String(raw.eyes) : undefined,
      skin: raw.skin ? String(raw.skin) : undefined,
      hair: raw.hair ? String(raw.hair) : undefined
    },
    scores, profBonus, saveProfSet: new Set(savesRaw),
    skillProfs: new Set(asStringArray(raw.skill_proficiencies).map((s) => s.toLowerCase())),
    skillExpert: new Set(asStringArray(raw.skill_expertise).map((s) => s.toLowerCase())),
    saveRanks: rankMap(saveRankRaw),
    skillRanks: rankMap(skillRankRaw),
    perceptionRank: pf2Rank(raw.perception_rank),
    ac: asOptionalNumber(raw.ac), classDc: asOptionalNumber(raw.class_dc), initiative: asOptionalNumber(raw.initiative), speed: asOptionalNumber(raw.speed),
    hpMax: asOptionalNumber(raw.hp_max), hpCurrent: asOptionalNumber(raw.hp_current ?? raw.hp_max), hpTemp: asOptionalNumber(raw.hp_temp),
    heroPoints: asOptionalNumber(raw.hero_points),
    armor: raw.armor ? String(raw.armor) : undefined,
    shield: raw.shield ? String(raw.shield) : undefined,
    conditions: asStringArray(raw.conditions),
    hitDice: raw.hit_dice ? String(raw.hit_dice) : undefined,
    deathSuccesses: asNumber(deathRaw.successes, 0), deathFailures: asNumber(deathRaw.failures, 0),
    passivePerception: asOptionalNumber(raw.passive_perception),
    attacks, actions,
    spellcasting: spellRaw ? {
      ability: spellRaw.ability ? String(spellRaw.ability).toLowerCase() : undefined,
      saveDC: asOptionalNumber(spellRaw.spell_save_dc),
      attack: spellRaw.spell_attack ? String(spellRaw.spell_attack) : undefined,
      focusPoints: spellRaw.focus_points && typeof spellRaw.focus_points === "object" && !Array.isArray(spellRaw.focus_points)
        ? { current: asOptionalNumber((spellRaw.focus_points as Record<string, unknown>).current), max: asOptionalNumber((spellRaw.focus_points as Record<string, unknown>).max) }
        : null,
      spells
    } : null,
    feats,
    features: asStringArray(raw.features), languages: asStringArray(raw.languages),
    proficiencies: asStringArray(raw.proficiencies), equipment,
    coins: {
      cp: asOptionalNumber(coinsRaw.cp),
      sp: asOptionalNumber(coinsRaw.sp),
      ep: asOptionalNumber(coinsRaw.ep),
      gp: asOptionalNumber(coinsRaw.gp),
      pp: asOptionalNumber(coinsRaw.pp)
    },
    backstory: raw.backstory ? String(raw.backstory) : undefined,
    allies: raw.allies ? String(raw.allies) : undefined,
    treasure: raw.treasure ? String(raw.treasure) : undefined,
    notes: raw.notes ? String(raw.notes) : undefined
  };
}

function renderDnDSheetHtml(rawInput: string) {
  let parsed: unknown;
  try { parsed = yaml.parse(rawInput) || {}; }
  catch (error) {
    return `<section class="dnd-sheet dnd-sheet-error"><p>D&amp;D sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const s = normalizeDnDSheet(parsed);
  const abilMod = (key: string) => dndAbilMod(s.scores[key] ?? 10);
  const profIcon = (prof: boolean, expert = false) =>
    expert ? `<span class="dnd-prof-icon expert" title="Expertise">★</span>`
    : prof  ? `<span class="dnd-prof-icon proficient" title="Proficient">●</span>`
    :          `<span class="dnd-prof-icon" title="Not proficient">○</span>`;
  const classSub = [s.class, s.subclass].filter(Boolean).join(" / ");
  const byline = [classSub ? `${classSub} ${s.level}` : null, s.race, s.background].filter((p): p is string => !!p).map(escapeHtml).join(" · ");
  const portrait = s.portrait
    ? `<img src="${escapeHtml(mediaPath(s.portrait))}" alt="${escapeHtml(s.name || "portrait")}" loading="lazy" />`
    : `<div class="dnd-portrait-placeholder"><span>${escapeHtml((s.name || " ").charAt(0).toUpperCase())}</span></div>`;
  const deathBox = (filled: boolean) => `<span class="dnd-death-box${filled ? " filled" : ""}"></span>`;
  const deathRow = (count: number, sym: string) => `<span>${sym}</span>${Array.from({ length: 3 }, (_, i) => deathBox(i < count)).join("")}`;
  const hpMax = s.hpMax ?? 0;
  const hpCur = s.hpCurrent ?? hpMax;
  const hpPct = hpMax > 0 ? Math.min(100, Math.round((hpCur / hpMax) * 100)) : 0;

  const abilitiesHtml = DND_ABILITIES.map(({ key, label, short }) => {
    const score = s.scores[key] ?? 10;
    const mod = dndAbilMod(score);
    const saveProf = s.saveProfSet.has(key) || s.saveProfSet.has(short.toLowerCase());
    const saveBonus = mod + (saveProf ? s.profBonus : 0);
    return `<div class="dnd-ability-card" data-roll="1d20" data-mod="${mod}" data-label="${escapeHtml(label)} check">
  <span class="dnd-ability-short">${short}</span>
  <span class="dnd-ability-score">${score}</span>
  <span class="dnd-ability-mod">${dndFmt(mod)}</span>
  <span class="dnd-ability-label">${escapeHtml(label)}</span>
  <span class="dnd-save-row">${profIcon(saveProf)}Save ${dndFmt(saveBonus)}</span>
</div>`;
  }).join("");

  const skillsHtml = DND_SKILLS.map(({ name, ability }) => {
    const expert = s.skillExpert.has(name.toLowerCase());
    const prof   = s.skillProfs.has(name.toLowerCase()) || expert;
    const bonus  = abilMod(ability) + (expert ? s.profBonus * 2 : prof ? s.profBonus : 0);
    return `<li data-roll="1d20" data-mod="${bonus}" data-label="${escapeHtml(name)}">${profIcon(prof, expert)}<span>${escapeHtml(name)}</span><span class="dnd-skill-abrev">${ability.toUpperCase()}</span><span class="dnd-skill-bonus">${dndFmt(bonus)}</span></li>`;
  }).join("");

  const savesHtml = DND_ABILITIES.map(({ key, label, short }) => {
    const saveProf = s.saveProfSet.has(key) || s.saveProfSet.has(short.toLowerCase());
    const saveBonus = abilMod(key) + (saveProf ? s.profBonus : 0);
    return `<li data-roll="1d20" data-mod="${saveBonus}" data-label="${escapeHtml(label)} save">${profIcon(saveProf)}<span>${escapeHtml(label)}</span><span class="dnd-skill-bonus">${dndFmt(saveBonus)}</span></li>`;
  }).join("");

  const sheetTextBox = (label: string, value?: string) =>
    `<div class="dnd-textbox"><p>${value ? escapeHtml(value) : "&nbsp;"}</p><span>${escapeHtml(label)}</span></div>`;

  const appearance = Object.entries(s.appearance)
    .filter(([, value]) => value)
    .map(([key, value]) => `<div><b>${escapeHtml(key)}</b><span>${escapeHtml(String(value))}</span></div>`)
    .join("");

  const coinsHtml = ["cp", "sp", "ep", "gp", "pp"].map((coin) =>
    `<div><span>${coin.toUpperCase()}</span><b>${escapeHtml(String((s.coins as Record<string, number | undefined>)[coin] ?? ""))}</b></div>`
  ).join("");

  const attacksHtml = s.attacks.length ? `
<div class="dnd-section">
  <h4>Attacks</h4>
  <table class="dnd-attacks-table">
    <thead><tr><th>Name</th><th>Attack</th><th>Damage / Type</th></tr></thead>
    <tbody>${s.attacks.map((a) => `<tr><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.bonus || "—")}</td><td>${escapeHtml([a.damage, a.notes].filter(Boolean).join(" · ") || "—")}</td></tr>`).join("")}</tbody>
  </table>
</div>` : "";

  let spellsHtml = "";
  if (s.spellcasting) {
    const sc = s.spellcasting;
    const scLine = [sc.ability?.toUpperCase(), sc.saveDC ? `DC ${sc.saveDC}` : null, sc.attack ? `${sc.attack} atk` : null].filter(Boolean).join(" · ");
    const spellGroupsHtml = sc.spells.map((sl) => {
      const label = sl.level === 0 ? "Cantrips" : `Level ${sl.level}${sl.slots ? ` (${sl.slots - (sl.used ?? 0)}/${sl.slots} slots)` : ""}`;
      return `<div class="dnd-spell-group"><span class="dnd-spell-level-label">${escapeHtml(label)}</span><span class="dnd-spell-list">${escapeHtml(sl.list.join(", ") || "—")}</span></div>`;
    }).join("");
    spellsHtml = `
<div class="dnd-section">
  <h4>Spellcasting <span>${escapeHtml(scLine)}</span></h4>
  <div class="dnd-spells">${spellGroupsHtml}</div>
</div>`;
  }

  const featuresHtml = s.features.length ? `
<div class="dnd-section">
  <h4>Features &amp; Traits</h4>
  <ul class="dnd-feature-list">${s.features.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>
</div>` : "";

  const equipHtml = s.equipment.length ? `
<div class="dnd-section">
  <h4>Equipment</h4>
  <p class="dnd-equip-list">${s.equipment.map((e) => {
    const qty = e.quantity && e.quantity > 1 ? ` ×${e.quantity}` : "";
    return `<span>${escapeHtml(e.name + qty + (e.notes ? ` (${e.notes})` : ""))}</span>`;
  }).join(" · ")}</p>
</div>` : "";

  const miscRows = [
    s.languages.length && `<div class="dnd-misc-row"><b>Languages</b> ${escapeHtml(s.languages.join(", "))}</div>`,
    s.proficiencies.length && `<div class="dnd-misc-row"><b>Proficiencies</b> ${escapeHtml(s.proficiencies.join(", "))}</div>`,
    appearance && `<div class="dnd-misc-row dnd-appearance-row"><b>Appearance</b><div class="dnd-appearance-grid">${appearance}</div></div>`,
    s.backstory && `<div class="dnd-misc-row"><b>Backstory</b> ${escapeHtml(s.backstory)}</div>`,
    s.allies && `<div class="dnd-misc-row"><b>Allies</b> ${escapeHtml(s.allies)}</div>`,
    s.treasure && `<div class="dnd-misc-row"><b>Treasure</b> ${escapeHtml(s.treasure)}</div>`,
    s.notes && `<div class="dnd-misc-row"><b>Notes</b> ${escapeHtml(s.notes)}</div>`
  ].filter(Boolean).join("");

  if (s.system === "pathfinder2") {
    const rankBonus = (rank: string) => rank === "U" ? 0 : s.level + (PF2_RANK_BONUS[rank] ?? 0);
    const rankFor = (map: Record<string, string>, key: string, legacySet?: Set<string>) => {
      const normalized = key.trim().toLowerCase().replace(/\s+/g, "_");
      if (map[normalized]) return map[normalized];
      if (legacySet?.has(key.toLowerCase())) return "T";
      return "U";
    };
    const pf2Total = (ability: string, rank: string) => abilMod(ability) + rankBonus(rank);
    const pf2Identity = [
      [classSub || s.class || "-", "Class"],
      [s.ancestry || "-", "Ancestry"],
      [s.heritage || "-", "Heritage"],
      [s.background || "-", "Background"],
      [s.player || "-", "Player"],
      [s.deity || "-", "Deity"],
      [s.size || "Medium", "Size"],
      [s.keyAbility || "-", "Key Ability"]
    ].map(([value, label]) => `<div><b>${escapeHtml(String(value))}</b><span>${escapeHtml(String(label))}</span></div>`).join("");

    const pf2Abilities = DND_ABILITIES.map(({ key, label, short }) => {
      const score = s.scores[key] ?? 10;
      return `<div class="pf2-ability" data-roll="1d20" data-mod="${abilMod(key)}" data-label="${escapeHtml(label)} check">
  <span>${short}</span><strong>${score}</strong><b>${dndFmt(abilMod(key))}</b><small>${escapeHtml(label)}</small>
</div>`;
    }).join("");

    const pf2SaveRows = [
      { key: "fortitude", label: "Fortitude", ability: "con" },
      { key: "reflex", label: "Reflex", ability: "dex" },
      { key: "will", label: "Will", ability: "wis" }
    ].map(({ key, label, ability }) => {
      const rank = rankFor(s.saveRanks, key, s.saveProfSet);
      const bonus = pf2Total(ability, rank);
      return `<li data-roll="1d20" data-mod="${bonus}" data-label="${escapeHtml(label)} save"><span class="pf2-rank pf2-rank-${rank.toLowerCase()}" title="${escapeHtml(PF2_RANK_LABEL[rank] || rank)}">${rank}</span><span>${escapeHtml(label)}</span><small>${ability.toUpperCase()}</small><b>${dndFmt(bonus)}</b></li>`;
    }).join("");

    const perceptionRank = rankFor({ perception: s.perceptionRank }, "perception");
    const perceptionBonus = pf2Total("wis", perceptionRank);
    const pf2SkillRows = PF2_SKILLS.map(({ key, name, ability }) => {
      const rank = rankFor(s.skillRanks, key, s.skillProfs);
      const bonus = pf2Total(ability, rank);
      return `<li data-roll="1d20" data-mod="${bonus}" data-label="${escapeHtml(name)}"><span class="pf2-rank pf2-rank-${rank.toLowerCase()}" title="${escapeHtml(PF2_RANK_LABEL[rank] || rank)}">${rank}</span><span>${escapeHtml(name)}</span><small>${ability.toUpperCase()}</small><b>${dndFmt(bonus)}</b></li>`;
    }).join("");

    const pf2AttackRows = s.attacks.length
      ? s.attacks.map((a) => `<tr><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.bonus || "-")}</td><td>${escapeHtml(a.damage || "-")}</td><td>${escapeHtml(a.notes || "")}</td></tr>`).join("")
      : `<tr><td colspan="4">No attacks recorded.</td></tr>`;

    const pf2ActionRows = s.actions.length
      ? s.actions.map((a) => `<li><b>${escapeHtml(a.name)}</b><span>${escapeHtml([a.action, ...(a.traits || [])].filter(Boolean).join(" - "))}</span>${a.notes ? `<p>${escapeHtml(a.notes)}</p>` : ""}</li>`).join("")
      : `<li><b>Action</b><span>Add actions in the sheet YAML.</span></li>`;

    const pf2FeatRows = [...s.feats.map((f) => `<li><b>${escapeHtml(f.name)}</b><span>${escapeHtml([f.type, f.level != null ? `Level ${f.level}` : null].filter(Boolean).join(" - "))}</span>${f.notes ? `<p>${escapeHtml(f.notes)}</p>` : ""}</li>`),
      ...s.features.map((f) => `<li><b>${escapeHtml(f)}</b><span>Feature</span></li>`)].join("");

    const pf2EquipmentRows = s.equipment.length
      ? s.equipment.map((e) => `<li><span>${escapeHtml(e.name)}</span><b>${escapeHtml(e.quantity != null ? String(e.quantity) : "")}</b><small>${escapeHtml(e.notes || "")}</small></li>`).join("")
      : `<li><span>No equipment recorded.</span><b></b><small></small></li>`;

    const focus = s.spellcasting?.focusPoints;
    const pf2SpellGroups = s.spellcasting?.spells.length
      ? s.spellcasting.spells.map((sl) => `<div class="pf2-spell-row"><b>${sl.level === 0 ? "Cantrips" : `Rank ${sl.level}`}</b><span>${escapeHtml(sl.list.join(", ") || "-")}</span><small>${sl.slots ? `${sl.slots - (sl.used ?? 0)}/${sl.slots}` : ""}</small></div>`).join("")
      : `<div class="pf2-spell-row"><b>Spells</b><span>No spells recorded.</span><small></small></div>`;

    return `
<section class="dnd-sheet pf2-sheet">
  <header class="pf2-header">
    ${portrait}
    <div class="pf2-title">
      <span>Pathfinder Second Edition</span>
      <strong>${escapeHtml(s.name || "Unnamed Character")}</strong>
      <small>Level ${s.level}${classSub ? ` - ${escapeHtml(classSub)}` : ""}</small>
    </div>
    <div class="pf2-hero"><b>${s.heroPoints ?? 1}</b><span>Hero Points</span></div>
  </header>

  <div class="pf2-identity">${pf2Identity}</div>
  <div class="pf2-body">
    <aside class="pf2-left">
      <div class="pf2-abilities">${pf2Abilities}</div>
      <section class="pf2-panel"><h4>Perception</h4><div class="pf2-perception" data-roll="1d20" data-mod="${perceptionBonus}" data-label="Perception"><span class="pf2-rank pf2-rank-${perceptionRank.toLowerCase()}" title="${escapeHtml(PF2_RANK_LABEL[perceptionRank] || perceptionRank)}">${perceptionRank}</span><b>${dndFmt(perceptionBonus)}</b><small>WIS</small></div></section>
      <section class="pf2-panel"><h4>Saving Throws</h4><ul class="pf2-list">${pf2SaveRows}</ul></section>
      <section class="pf2-panel pf2-skills-panel"><h4>Skills</h4><ul class="pf2-list">${pf2SkillRows}</ul></section>
    </aside>

    <main class="pf2-main">
      <div class="pf2-stat-row">
        <div><b>${s.ac ?? 10}</b><span>Armor Class</span></div>
        <div><b>${s.classDc ?? "-"}</b><span>Class DC</span></div>
        <div><b>${s.speed ?? 25} ft</b><span>Speed</span></div>
        <div><b>${dndFmt(s.initiative ?? perceptionBonus)}</b><span>Initiative</span></div>
      </div>
      <section class="pf2-hp">
        <h4>Hit Points</h4>
        <strong>${hpCur || 0} / ${hpMax || 0}</strong>
        <div class="pf2-hp-bar"><span style="width:${hpPct}%"></span></div>
        <p>${escapeHtml([s.armor && `Armor: ${s.armor}`, s.shield && `Shield: ${s.shield}`, s.hpTemp ? `Temp HP: ${s.hpTemp}` : null].filter(Boolean).join(" - ") || "No armor or shield notes.")}</p>
      </section>
      <section class="pf2-panel"><h4>Strikes &amp; Attacks</h4><table class="pf2-table"><thead><tr><th>Name</th><th>Attack</th><th>Damage</th><th>Traits / Notes</th></tr></thead><tbody>${pf2AttackRows}</tbody></table></section>
      <section class="pf2-panel"><h4>Actions &amp; Activities</h4><ul class="pf2-card-list">${pf2ActionRows}</ul></section>
      <section class="pf2-panel"><h4>Spellcasting${s.spellcasting?.ability ? ` <span>${escapeHtml(s.spellcasting.ability.toUpperCase())}</span>` : ""}</h4>
        <div class="pf2-spell-meta"><span>DC ${s.spellcasting?.saveDC ?? "-"}</span><span>Attack ${escapeHtml(s.spellcasting?.attack || "-")}</span><span>Focus ${focus?.current ?? "-"} / ${focus?.max ?? "-"}</span></div>
        ${pf2SpellGroups}
      </section>
    </main>

    <aside class="pf2-right">
      <section class="pf2-panel"><h4>Feats &amp; Features</h4><ul class="pf2-card-list">${pf2FeatRows || `<li><b>No feats recorded.</b><span>Add feats in the sheet YAML.</span></li>`}</ul></section>
      <section class="pf2-panel"><h4>Equipment</h4><ul class="pf2-equipment">${pf2EquipmentRows}</ul><div class="pf2-coins">${coinsHtml}</div></section>
      <section class="pf2-panel"><h4>Conditions</h4><p>${escapeHtml(s.conditions.join(", ") || "No active conditions.")}</p></section>
      <section class="pf2-panel"><h4>Notes</h4><p>${escapeHtml([s.backstory, s.notes].filter(Boolean).join("\n\n") || "-")}</p></section>
    </aside>
  </div>
</section>`;
  }

  return `
<section class="dnd-sheet dnd-sheet-5e">
  <div class="dnd-header">
    ${portrait}
    <div class="dnd-header-text">
      <strong class="dnd-name">${escapeHtml(s.name || "Unnamed Character")}</strong>
      ${byline ? `<span class="dnd-byline">${byline}</span>` : ""}
    </div>
    <div class="dnd-header-grid">
      <div><b>${escapeHtml(classSub || "-")}</b><span>Class &amp; Level</span></div>
      <div><b>${escapeHtml(s.background || "-")}</b><span>Background</span></div>
      <div><b>${escapeHtml(s.player || "-")}</b><span>Player Name</span></div>
      <div><b>${escapeHtml(s.race || "-")}</b><span>Race</span></div>
      <div><b>${escapeHtml(s.alignment || "-")}</b><span>Alignment</span></div>
      <div><b>${s.xp != null ? s.xp.toLocaleString() : "-"}</b><span>Experience Points</span></div>
    </div>
  </div>

  <div class="dnd-body">
    <aside class="dnd-left-rail">
      <div class="dnd-inspiration-row"><div class="dnd-inspiration-box">${s.inspiration ? "X" : ""}</div><span>Inspiration</span></div>
      <div class="dnd-prof-badge"><span class="dnd-prof-val">${dndFmt(s.profBonus)}</span><span class="dnd-prof-label">Proficiency Bonus</span></div>
      <div class="dnd-abilities">${abilitiesHtml}</div>
      <div class="dnd-list-panel"><h4>Saving Throws</h4><ul class="dnd-skills">${savesHtml}</ul></div>
      <div class="dnd-list-panel"><h4>Skills</h4><ul class="dnd-skills">${skillsHtml}</ul></div>
      <div class="dnd-passive">${s.passivePerception ?? 10 + abilMod("wis")} Passive Wisdom (Perception)</div>
      <div class="dnd-section dnd-proficiency-box"><h4>Other Proficiencies &amp; Languages</h4><p>${escapeHtml([...s.proficiencies, ...s.languages].join(", ") || "-")}</p></div>
    </aside>

    <main class="dnd-center-col">
      <div class="dnd-combat-stats">
        <div class="dnd-combat-block dnd-shield"><span class="dnd-combat-val">${s.ac ?? "-"}</span><span class="dnd-combat-label">Armor Class</span></div>
        <div class="dnd-combat-block"><span class="dnd-combat-val">${dndFmt(s.initiative ?? abilMod("dex"))}</span><span class="dnd-combat-label">Initiative</span></div>
        <div class="dnd-combat-block"><span class="dnd-combat-val">${s.speed ?? 30}ft</span><span class="dnd-combat-label">Speed</span></div>
      </div>
      <div class="dnd-hp-block">
        <span class="dnd-hp-label">Hit Point Maximum ${hpMax || ""}</span>
        <div class="dnd-hp-numbers"><span class="dnd-hp-current">${hpCur || ""}</span>${s.hpTemp ? `<span class="dnd-hp-temp"> +${s.hpTemp} temp</span>` : ""}</div>
        <div class="dnd-hp-bar"><div class="dnd-hp-fill" style="width:${hpPct}%"></div></div>
        <span class="dnd-hp-label">Current Hit Points</span>
      </div>
      <div class="dnd-small-pair">
        <div class="dnd-section"><h4>Hit Dice</h4><p>${escapeHtml(s.hitDice || "-")}</p></div>
        <div class="dnd-death-saves"><span class="dnd-death-label">Death Saves</span><div class="dnd-death-row">${deathRow(s.deathSuccesses, "Successes")}</div><div class="dnd-death-row">${deathRow(s.deathFailures, "Failures")}</div></div>
      </div>
      ${attacksHtml}
      ${equipHtml}
      <div class="dnd-section dnd-coins"><h4>Coins</h4>${coinsHtml}</div>
    </main>

    <aside class="dnd-right-rail">
      ${sheetTextBox("Personality Traits", s.personalityTraits)}
      ${sheetTextBox("Ideals", s.ideals)}
      ${sheetTextBox("Bonds", s.bonds)}
      ${sheetTextBox("Flaws", s.flaws)}
      ${featuresHtml || `<div class="dnd-section"><h4>Features &amp; Traits</h4><p>-</p></div>`}
      ${spellsHtml}
      ${miscRows ? `<div class="dnd-section">${miscRows}</div>` : ""}
    </aside>
  </div>
</section>`;

}

/** Expand fenced `dnd-sheet` YAML blocks into the D&D 5e character sheet. */
function expandDnDSheets(content: string) {
  return content.replace(/```dnd-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderDnDSheetHtml(String(inner)))}\n\n`;
  });
}

// ══ Sword Chronicle sheet (Green Ronin Chronicle System) ══════════════════════

/** Sheet order, matching the printed GRR2750e sheet. */
const swordChronicleAbilities = [
  "Agility", "Animal Handling", "Athletics", "Awareness", "Cunning", "Deception",
  "Endurance", "Fighting", "Healing", "Knowledge", "Language", "Marksmanship",
  "Persuasion", "Status", "Stealth", "Survival", "Thievery", "Warfare", "Will"
];

/** Every Chronicle ability starts at rank 2 unless the sheet says otherwise. */
const swordChronicleDefaultRating = 2;

function normalizeSwordSpecialties(value: unknown): SwordChronicleSpecialty[] {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list
    .map((entry): SwordChronicleSpecialty | null => {
      if (typeof entry === "string") {
        // "Long Blades 3" / "Long Blades" — a trailing integer is the bonus-dice rank.
        const match = /^(.*?)[\s:]+(\d+)$/.exec(entry.trim());
        if (match) return { name: match[1].trim(), rank: Number(match[2]) };
        return { name: entry.trim(), rank: 1 };
      }
      if (entry && typeof entry === "object") {
        const raw = entry as Record<string, unknown>;
        const name = String(raw.name ?? "").trim();
        if (!name) return null;
        const rank = raw.rank ?? raw.rating ?? raw.level ?? raw.bonus;
        return { name, rank: rank == null ? 1 : Number(rank) };
      }
      return null;
    })
    .filter((entry): entry is SwordChronicleSpecialty => Boolean(entry?.name));
}

function normalizeSwordAbilities(value: unknown): SwordChronicleAbility[] {
  const found = new Map<string, SwordChronicleAbility>();
  const put = (name: string, rating: unknown, specialties: unknown) => {
    const clean = String(name).trim();
    if (!clean) return;
    const numeric = rating == null || rating === "" ? undefined : Number(rating);
    found.set(clean.toLowerCase(), {
      name: clean,
      rating: Number.isFinite(numeric) ? numeric : undefined,
      specialties: normalizeSwordSpecialties(specialties)
    });
  };

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const raw = entry as Record<string, unknown>;
      put(String(raw.name ?? ""), raw.rating ?? raw.rank ?? raw.value, raw.specialties ?? raw.specialities);
    }
  } else if (value && typeof value === "object") {
    for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const raw = entry as Record<string, unknown>;
        put(name, raw.rating ?? raw.rank ?? raw.value, raw.specialties ?? raw.specialities);
      } else if (Array.isArray(entry)) {
        put(name, undefined, entry);
      } else {
        put(name, entry, undefined);
      }
    }
  }

  // A sheet with no abilities is a blank one: show the full printed list. When
  // abilities *are* given, show exactly those — settings vary the list (Kingdom
  // Divided swaps Warfare for Warcraft and adds Admiralty/Nautical), so padding
  // to the stock list would invent ranks the character does not have.
  if (found.size === 0) {
    return swordChronicleAbilities.map((name) => ({ name, rating: swordChronicleDefaultRating, specialties: [] }));
  }
  return [...found.values()]
    .map((ability) => ({ ...ability, rating: ability.rating ?? swordChronicleDefaultRating }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function normalizeSwordChronicleSheet(input: unknown): SwordChronicleSheet {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const strList = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((entry) => String(entry)).filter(Boolean) : value ? [String(value)] : [];
  const num = (value: unknown) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const armorRaw = (raw.armor || raw.armour) as Record<string, unknown> | undefined;
  const appearanceRaw = (raw.appearance || {}) as Record<string, unknown>;

  return {
    system: "sword-chronicle",
    name: raw.name ? String(raw.name) : undefined,
    age: raw.age as number | string | undefined,
    gender: raw.gender ? String(raw.gender) : undefined,
    house: raw.house ? String(raw.house) : undefined,
    portrait: raw.portrait ? String(raw.portrait) : undefined,
    heraldry: raw.heraldry ? String(raw.heraldry) : undefined,
    motto: raw.motto ? String(raw.motto) : undefined,
    abilities: normalizeSwordAbilities(raw.abilities),
    defensiveBonus: num(raw.defensiveBonus) ?? 0,
    destiny: num(raw.destiny) ?? 0,
    destinySpent: num(raw.destinySpent) ?? 0,
    qualities: strList(raw.qualities),
    benefits: strList(raw.benefits),
    drawbacks: strList(raw.drawbacks),
    armor: armorRaw && typeof armorRaw === "object"
      ? { name: armorRaw.name ? String(armorRaw.name) : undefined, rating: num(armorRaw.rating), penalty: num(armorRaw.penalty) }
      : undefined,
    attacks: Array.isArray(raw.attacks)
      ? (raw.attacks as Record<string, unknown>[])
          .filter((entry) => entry && typeof entry === "object")
          .map((entry) => ({
            name: String(entry.name ?? ""),
            test: entry.test ? String(entry.test) : undefined,
            dice: entry.dice ? String(entry.dice) : undefined,
            damage: entry.damage ? String(entry.damage) : undefined,
            qualities: entry.qualities ? String(entry.qualities) : undefined
          }))
          .filter((entry) => entry.name)
      : [],
    damage: num(raw.damage) ?? 0,
    injuries: num(raw.injuries) ?? 0,
    wounds: num(raw.wounds) ?? 0,
    equipment: strList(raw.equipment),
    retainers: Array.isArray(raw.retainers)
      ? (raw.retainers as unknown[])
          .map((entry) =>
            typeof entry === "string"
              ? { name: entry }
              : entry && typeof entry === "object"
                ? { name: String((entry as any).name ?? ""), notes: (entry as any).notes ? String((entry as any).notes) : undefined }
                : null
          )
          .filter((entry): entry is { name: string; notes?: string } => Boolean(entry?.name))
      : [],
    allies: strList(raw.allies),
    enemies: strList(raw.enemies),
    oaths: strList(raw.oaths),
    appearance: {
      height: appearanceRaw.height ? String(appearanceRaw.height) : undefined,
      weight: appearanceRaw.weight ? String(appearanceRaw.weight) : undefined,
      eyes: appearanceRaw.eyes ? String(appearanceRaw.eyes) : undefined,
      hair: appearanceRaw.hair ? String(appearanceRaw.hair) : undefined,
      mannerisms: appearanceRaw.mannerisms ? String(appearanceRaw.mannerisms) : undefined,
      features: appearanceRaw.features ? String(appearanceRaw.features) : undefined
    },
    history: raw.history ? String(raw.history) : undefined,
    notes: raw.notes ? String(raw.notes) : undefined
  };
}

function swordTrack(filled: number, total: number, className: string) {
  return `<span class="scsheet-track ${className}">${Array.from({ length: total }, (_, index) =>
    `<i class="${index < filled ? "on" : ""}"></i>`
  ).join("")}</span>`;
}

function renderSwordChronicleSheetHtml(rawInput: string) {
  let parsed: unknown;
  try {
    parsed = yaml.parse(rawInput) || {};
  } catch (error) {
    return `<section class="scsheet scsheet-error"><p>Sword Chronicle sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const sheet = normalizeSwordChronicleSheet(parsed);
  const rate = (name: string) =>
    sheet.abilities.find((ability) => ability.name.toLowerCase() === name.toLowerCase())?.rating ?? swordChronicleDefaultRating;

  const armorPenalty = sheet.armor?.penalty ?? 0;
  const intrigueDefense = rate("Awareness") + rate("Cunning") + rate("Status");
  const combatDefense = rate("Agility") + rate("Athletics") + rate("Awareness") + (sheet.defensiveBonus ?? 0) - armorPenalty;
  const composure = rate("Will") * 3;
  const health = rate("Endurance") * 3;

  const destinyTotal = Math.max(sheet.destiny ?? 0, 9);
  const destinyUsed = sheet.destinySpent ?? 0;
  const destinyDots = Array.from({ length: destinyTotal }, (_, index) => {
    const available = index < (sheet.destiny ?? 0);
    const spent = index < destinyUsed;
    return `<i class="${spent ? "spent" : available ? "on" : ""}"></i>`;
  }).join("");

  const abilityColumns = splitColumns(sheet.abilities, 2);
  const abilityRow = (ability: SwordChronicleAbility) => {
    const rating = ability.rating ?? swordChronicleDefaultRating;
    const specialties = (ability.specialties || [])
      .map((specialty) => {
        const bonus = specialty.rank ?? 1;
        return `<span class="scsheet-spec">${escapeHtml(specialty.name)} <b>${bonus}B</b></span>`;
      })
      .join("");
    return `<li class="scsheet-ability">
      <span class="scsheet-ability-main">
        <span class="scsheet-rating">${rating}</span>
        <span class="scsheet-ability-name">${escapeHtml(ability.name)}</span>
      </span>
      <span class="scsheet-specs">${specialties || `<span class="scsheet-empty-inline">—</span>`}</span>
    </li>`;
  };

  const portrait = sheet.portrait
    ? `<img src="${escapeHtml(mediaPath(sheet.portrait))}" alt="${escapeHtml(sheet.name || "Portrait")}" loading="lazy" />`
    : `<span>Portrait</span>`;

  const listOr = (items: string[], empty: string) =>
    items.length ? `<ul class="scsheet-list">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : `<p class="scsheet-empty">${empty}</p>`;

  const attacksHtml = sheet.attacks?.length
    ? `<table class="scsheet-attacks"><thead><tr><th>Attack Test</th><th>Dice</th><th>Weapon</th><th>Damage &amp; Special Qualities</th></tr></thead><tbody>${sheet.attacks
        .map(
          (attack) => `<tr><td>${escapeHtml(attack.test || "-")}</td><td>${escapeHtml(attack.dice || "-")}</td><td>${escapeHtml(attack.name)}</td><td>${escapeHtml(detail([attack.damage, attack.qualities]) || "-")}</td></tr>`
        )
        .join("")}</tbody></table>`
    : `<p class="scsheet-empty">No attacks recorded.</p>`;

  const appearance = sheet.appearance || {};
  const appearanceRows = [
    ["Height", appearance.height],
    ["Weight", appearance.weight],
    ["Eye Colour", appearance.eyes],
    ["Hair Colour", appearance.hair],
    ["Mannerisms", appearance.mannerisms],
    ["Distinguishing Features", appearance.features]
  ].filter(([, value]) => Boolean(value));

  return `
<section class="scsheet">
  <header class="scsheet-head">
    <div class="scsheet-portrait">${portrait}</div>
    <div class="scsheet-ident">
      <strong class="scsheet-name">${escapeHtml(sheet.name || "Unnamed Character")}</strong>
      <div class="scsheet-facts">
        <span><b>Age</b>${escapeHtml(String(sheet.age ?? "-"))}</span>
        <span><b>Gender</b>${escapeHtml(sheet.gender || "-")}</span>
        <span><b>House</b>${escapeHtml(sheet.house || "-")}</span>
      </div>
      ${sheet.motto ? `<em class="scsheet-motto">“${escapeHtml(sheet.motto)}”</em>` : ""}
      ${sheet.heraldry ? `<span class="scsheet-heraldry"><b>Heraldry</b> ${escapeHtml(sheet.heraldry)}</span>` : ""}
    </div>
  </header>

  <div class="scsheet-derived">
    <div class="scsheet-stat"><span class="scsheet-stat-val">${intrigueDefense}</span><span class="scsheet-stat-key">Intrigue Defense</span><span class="scsheet-stat-formula">Awareness + Cunning + Status</span></div>
    <div class="scsheet-stat"><span class="scsheet-stat-val">${combatDefense}</span><span class="scsheet-stat-key">Combat Defense</span><span class="scsheet-stat-formula">Agility + Athletics + Awareness${sheet.defensiveBonus ? " + Bonus" : ""}${armorPenalty ? " − Armor Penalty" : ""}</span></div>
    <div class="scsheet-stat"><span class="scsheet-stat-val">${composure}</span><span class="scsheet-stat-key">Composure</span><span class="scsheet-stat-formula">Will ranks × 3</span></div>
    <div class="scsheet-stat"><span class="scsheet-stat-val">${health}</span><span class="scsheet-stat-key">Health</span><span class="scsheet-stat-formula">Endurance ranks × 3</span></div>
  </div>

  <section class="scsheet-panel">
    <h4>Destiny Points <span>${sheet.destiny ?? 0} earned · ${destinyUsed} spent</span></h4>
    <span class="scsheet-track scsheet-destiny">${destinyDots}</span>
  </section>

  <section class="scsheet-panel">
    <h4>Abilities <span>Rating is the test dice pool · Specialties add bonus dice</span></h4>
    <div class="scsheet-ability-cols">${abilityColumns
      .map((column) => `<ul class="scsheet-abilities">${column.map(abilityRow).join("")}</ul>`)
      .join("")}</div>
  </section>

  <section class="scsheet-panel">
    <h4>Combat <span>${sheet.armor?.name ? `${escapeHtml(sheet.armor.name)} · AR ${sheet.armor.rating ?? "-"} · Penalty ${armorPenalty}` : "No armor worn"}</span></h4>
    ${attacksHtml}
    <div class="scsheet-tracks">
      <div><b>Damage</b>${swordTrack(sheet.damage ?? 0, Math.max(health, 1), "scsheet-damage")}<span class="scsheet-track-count">${sheet.damage ?? 0} / ${health}</span></div>
      <div><b>Injuries</b>${swordTrack(sheet.injuries ?? 0, 7, "scsheet-injuries")}<span class="scsheet-track-count">${sheet.injuries ?? 0} / 7</span></div>
      <div><b>Wounds</b>${swordTrack(sheet.wounds ?? 0, 7, "scsheet-wounds")}<span class="scsheet-track-count">${sheet.wounds ?? 0} / 7</span></div>
    </div>
  </section>

  <section class="scsheet-panel">
    <div class="scsheet-cols">
      <div>
        <h4>Ancestry &amp; Other Qualities</h4>
        ${listOr([...(sheet.qualities || []), ...(sheet.benefits || []), ...(sheet.drawbacks || [])], "No qualities recorded.")}
        <h4>Equipment</h4>
        ${listOr(sheet.equipment || [], "No equipment recorded.")}
        <h4>Retainers</h4>
        ${sheet.retainers?.length
          ? `<ul class="scsheet-list">${sheet.retainers.map((retainer) => `<li><span>${escapeHtml(retainer.name)}</span><span>${escapeHtml(retainer.notes || "")}</span></li>`).join("")}</ul>`
          : `<p class="scsheet-empty">No retainers recorded.</p>`}
      </div>
      <div>
        <h4>Allies</h4>${listOr(sheet.allies || [], "None recorded.")}
        <h4>Enemies</h4>${listOr(sheet.enemies || [], "None recorded.")}
        <h4>Oaths</h4>${listOr(sheet.oaths || [], "None sworn.")}
      </div>
    </div>
  </section>

  ${appearanceRows.length || sheet.history || sheet.notes
    ? `<section class="scsheet-panel">
        ${appearanceRows.length ? `<h4>Appearance</h4><div class="scsheet-appearance">${appearanceRows.map(([label, value]) => `<span><b>${escapeHtml(String(label))}</b>${escapeHtml(String(value))}</span>`).join("")}</div>` : ""}
        ${sheet.history ? `<h4>Personal History</h4><p class="scsheet-prose">${escapeHtml(sheet.history)}</p>` : ""}
        ${sheet.notes ? `<h4>Notes</h4><p class="scsheet-prose">${escapeHtml(sheet.notes)}</p>` : ""}
      </section>`
    : ""}
</section>`;
}

/** Expand fenced `sword-chronicle-sheet` YAML blocks into the Sword Chronicle sheet. */
function expandSwordChronicleSheets(content: string) {
  return content.replace(/```sword-chronicle-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderSwordChronicleSheetHtml(String(inner)))}\n\n`;
  });
}

// ---- ALIEN RPG (Year Zero) character sheet ----

/**
 * Four attributes, each parenting three skills, exactly as the printed sheet
 * groups them. Display-only, like every other sheet renderer here.
 */
const ALIEN_ATTRS: { key: string; label: string; skills: { key: string; label: string }[] }[] = [
  { key: "strength", label: "Strength", skills: [
    { key: "close_combat", label: "Close Combat" },
    { key: "heavy_machinery", label: "Heavy Machinery" },
    { key: "stamina", label: "Stamina" }] },
  { key: "agility", label: "Agility", skills: [
    { key: "ranged_combat", label: "Ranged Combat" },
    { key: "mobility", label: "Mobility" },
    { key: "piloting", label: "Piloting" }] },
  { key: "wits", label: "Wits", skills: [
    { key: "observation", label: "Observation" },
    { key: "survival", label: "Survival" },
    { key: "comtech", label: "Comtech" }] },
  { key: "empathy", label: "Empathy", skills: [
    { key: "command", label: "Command" },
    { key: "manipulation", label: "Manipulation" },
    { key: "medical_aid", label: "Medical Aid" }] }
];

const ALIEN_CONDITIONS = ["starving", "dehydrated", "exhausted", "freezing"];
const ALIEN_CONSUMABLES = ["air", "food", "power", "water"];

function alienNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function renderAlienSheetHtml(rawInput: string): string {
  let sheet: Record<string, any>;
  try {
    sheet = (yaml.parse(rawInput.trim()) || {}) as Record<string, any>;
  } catch (error) {
    return `<section class="alien-sheet alien-sheet-error"><p>ALIEN sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }

  const attrs = sheet.attributes || {};
  const skills = sheet.skills || {};
  const esc = (v: unknown) => escapeHtml(String(v ?? ""));

  const pips = (filled: number, total: number, cls: string) =>
    Array.from({ length: total }, (_, i) =>
      `<span class="alien-pip${i < filled ? ` alien-pip-on ${cls}` : ""}"></span>`).join("");

  const attrBlocks = ALIEN_ATTRS.map((group) => {
    const rows = group.skills.map((s) =>
      `<div class="alien-skill"><span>${esc(s.label)}</span><b>${alienNum(skills[s.key])}</b></div>`).join("");
    return `<div class="alien-attr">
      <div class="alien-attr-head"><span>${esc(group.label)}</span><b>${alienNum(attrs[group.key])}</b></div>
      ${rows}
    </div>`;
  }).join("");

  const list = (items: unknown, empty: string) => {
    const arr = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!arr.length) return `<p class="alien-empty">${esc(empty)}</p>`;
    return `<ul class="alien-list">${arr.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
  };

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${esc(w?.name)}</td><td>${esc(w?.bonus ?? "")}</td><td>${esc(w?.damage ?? "")}</td><td>${esc(w?.range ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="4" class="alien-empty">No weapons carried.</td></tr>`;

  const conditions = ALIEN_CONDITIONS.map((c) => {
    const on = Boolean(sheet.conditions && sheet.conditions[c]);
    return `<span class="alien-cond${on ? " alien-cond-on" : ""}">${esc(c)}</span>`;
  }).join("");

  const consumables = ALIEN_CONSUMABLES.map((c) => {
    const v = sheet.consumables ? sheet.consumables[c] : undefined;
    return `<div class="alien-consumable"><span>${esc(c)}</span><b>${v == null ? "—" : esc(v)}</b></div>`;
  }).join("");

  // An unspecified current value means unhurt, not dead.
  const healthMax = alienNum(sheet.health_max) || Math.max(alienNum(sheet.health), alienNum(attrs.strength) || 3);
  const health = sheet.health != null ? alienNum(sheet.health) : healthMax;
  const stress = alienNum(sheet.stress);
  const radiation = alienNum(sheet.radiation);

  return `<section class="alien-sheet">
  <header class="alien-head">
    <div>
      <h3>${esc(sheet.name || "Unnamed Crew")}</h3>
      <p class="alien-career">${esc(sheet.career || "")}${sheet.appearance ? ` · ${esc(sheet.appearance)}` : ""}</p>
    </div>
    <div class="alien-points">
      <span>XP <b>${alienNum(sheet.experience)}</b></span>
      <span>Story <b>${alienNum(sheet.story_points)}</b></span>
    </div>
  </header>

  <div class="alien-tracks">
    <div class="alien-track"><span>Health</span><div class="alien-pips">${pips(health, healthMax, "alien-pip-health")}</div><b>${health}/${healthMax}</b></div>
    <div class="alien-track"><span>Stress</span><div class="alien-pips">${pips(stress, 10, "alien-pip-stress")}</div><b>${stress}</b></div>
    <div class="alien-track"><span>Radiation</span><div class="alien-pips">${pips(radiation, 10, "alien-pip-rad")}</div><b>${radiation}</b></div>
  </div>

  <div class="alien-grid">${attrBlocks}</div>

  <div class="alien-cols">
    <div class="alien-panel"><h4>Talents</h4>${list(sheet.talents, "No talents yet.")}</div>
    <div class="alien-panel"><h4>Personal Agenda</h4><p>${esc(sheet.agenda || "Undeclared.")}</p></div>
    <div class="alien-panel"><h4>Relationships</h4>
      <div class="alien-rel"><span>Buddy</span><b>${esc(sheet.buddy || "—")}</b></div>
      <div class="alien-rel"><span>Rival</span><b>${esc(sheet.rival || "—")}</b></div>
    </div>
  </div>

  <div class="alien-panel">
    <h4>Weapons</h4>
    <table class="alien-table"><thead><tr><th>Weapon</th><th>Bonus</th><th>Damage</th><th>Range</th></tr></thead><tbody>${weaponRows}</tbody></table>
    <div class="alien-armor"><span>Armor</span><b>${esc(sheet.armor || "None")}</b><span>Rating</span><b>${alienNum(sheet.armor_rating)}</b></div>
  </div>

  <div class="alien-cols">
    <div class="alien-panel"><h4>Conditions</h4><div class="alien-conds">${conditions}</div></div>
    <div class="alien-panel"><h4>Consumables</h4><div class="alien-consumables">${consumables}</div></div>
  </div>

  <div class="alien-cols">
    <div class="alien-panel"><h4>Gear</h4>${list(sheet.gear, "Nothing but the jumpsuit.")}</div>
    <div class="alien-panel"><h4>Signature Item</h4><p>${esc(sheet.signature_item || "—")}</p>
      ${sheet.critical_injuries ? `<h4>Critical Injuries</h4>${list(sheet.critical_injuries, "None.")}` : ""}
    </div>
  </div>
  ${sheet.notes ? `<p class="alien-notes">${esc(sheet.notes)}</p>` : ""}
</section>`;
}

/** Expand fenced `alien-sheet` YAML blocks into the ALIEN RPG character sheet. */
function expandAlienSheets(content: string) {
  return content.replace(/```alien-sheet\s*\n([\s\S]*?)```/g, (_match, inner) => {
    return `\n\n${compactSheetHtml(renderAlienSheetHtml(String(inner)))}\n\n`;
  });
}

// ---- Dragonbane character sheet ----

/** Each attribute owns a condition on the printed sheet; keep them paired. */
const DB_ATTRS: { key: string; label: string; condition: string }[] = [
  { key: "str", label: "STR", condition: "exhausted" },
  { key: "con", label: "CON", condition: "sickly" },
  { key: "agl", label: "AGL", condition: "dazed" },
  { key: "int", label: "INT", condition: "angry" },
  { key: "wil", label: "WIL", condition: "scared" },
  { key: "cha", label: "CHA", condition: "disheartened" }
];

const DB_SKILLS: [string, string][] = [
  ["acrobatics", "AGL"], ["awareness", "INT"], ["bartering", "CHA"], ["beast_lore", "INT"],
  ["bluffing", "CHA"], ["bushcraft", "INT"], ["crafting", "STR"], ["evade", "AGL"],
  ["healing", "INT"], ["hunting_fishing", "AGL"], ["languages", "INT"], ["myths_legends", "INT"],
  ["performance", "CHA"], ["persuasion", "CHA"], ["riding", "AGL"], ["seamanship", "INT"],
  ["sleight_of_hand", "AGL"], ["sneaking", "AGL"], ["spot_hidden", "INT"], ["swimming", "AGL"]
];

const DB_WEAPON_SKILLS: [string, string][] = [
  ["axes", "STR"], ["bows", "AGL"], ["brawling", "STR"], ["crossbows", "AGL"], ["hammers", "STR"],
  ["knives", "AGL"], ["slings", "AGL"], ["spears", "STR"], ["staves", "AGL"], ["swords", "STR"]
];

const titleize = (key: string) =>
  key.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").replace("Hunting Fishing", "Hunting & Fishing").replace("Myths Legends", "Myths & Legends");

function renderDragonbaneSheetHtml(rawInput: string): string {
  let sheet: Record<string, any>;
  try {
    sheet = (yaml.parse(rawInput.trim()) || {}) as Record<string, any>;
  } catch (error) {
    return `<section class="db-sheet db-sheet-error"><p>Dragonbane sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const esc = (v: unknown) => escapeHtml(String(v ?? ""));
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const attrs = sheet.attributes || {};
  const conds = sheet.conditions || {};
  const skills = sheet.skills || {};

  const attrCells = DB_ATTRS.map((a) => {
    const on = Boolean(conds[a.condition]);
    return `<div class="db-attr">
      <span class="db-attr-label">${esc(a.label)}</span>
      <b>${num(attrs[a.key])}</b>
      <span class="db-cond${on ? " db-cond-on" : ""}">${esc(a.condition)}</span>
    </div>`;
  }).join("");

  const skillRows = (defs: [string, string][]) => defs.map(([key, attr]) =>
    `<div class="db-skill"><span>${esc(titleize(key))} <i>(${esc(attr)})</i></span><b>${num(skills[key])}</b></div>`).join("");

  const secondary = Array.isArray(sheet.secondary_skills) ? sheet.secondary_skills : [];
  const secondaryRows = secondary.length
    ? secondary.map((s: any) => `<div class="db-skill"><span>${esc(s?.name ?? s)}</span><b>${num(s?.value)}</b></div>`).join("")
    : `<p class="db-empty">None trained.</p>`;

  const listOf = (items: unknown, empty: string) => {
    const arr = Array.isArray(items) ? items.filter(Boolean) : [];
    return arr.length ? `<ul class="db-list">${arr.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="db-empty">${esc(empty)}</p>`;
  };

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${esc(w?.name)}</td><td>${esc(w?.grip ?? "")}</td><td>${esc(w?.range ?? "")}</td><td>${esc(w?.damage ?? "")}</td><td>${esc(w?.durability ?? "")}</td><td>${esc(w?.features ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="6" class="db-empty">Unarmed.</td></tr>`;

  // An unspecified current value means undamaged, not dead.
  const hpMax = num(sheet.hp_max) || num(attrs.con);
  const hp = sheet.hp != null ? num(sheet.hp) : hpMax;
  const wpMax = num(sheet.wp_max) || num(attrs.wil);
  const wp = sheet.wp != null ? num(sheet.wp) : wpMax;

  return `<section class="db-sheet">
  <header class="db-head">
    <div>
      <h3>${esc(sheet.name || "Unnamed Adventurer")}</h3>
      <p class="db-sub">${esc(sheet.kin || "")}${sheet.profession ? ` · ${esc(sheet.profession)}` : ""}${sheet.age ? ` · ${esc(sheet.age)}` : ""}</p>
    </div>
    <div class="db-purse">
      <span>Gold <b>${num(sheet.gold)}</b></span>
      <span>Silver <b>${num(sheet.silver)}</b></span>
      <span>Copper <b>${num(sheet.copper)}</b></span>
    </div>
  </header>
  ${sheet.weakness ? `<p class="db-weakness"><strong>Weakness:</strong> ${esc(sheet.weakness)}</p>` : ""}

  <div class="db-attrs">${attrCells}</div>

  <div class="db-derived">
    <span>Damage Bonus STR <b>${esc(sheet.damage_bonus_str || "—")}</b></span>
    <span>Damage Bonus AGL <b>${esc(sheet.damage_bonus_agl || "—")}</b></span>
    <span>Movement <b>${num(sheet.movement)}</b></span>
    <span>Encumbrance <b>${num(sheet.encumbrance_limit)}</b></span>
  </div>

  <div class="db-tracks">
    <div class="db-track"><span>Hit Points</span><b>${hp}/${hpMax}</b></div>
    <div class="db-track"><span>Willpower</span><b>${wp}/${wpMax}</b></div>
    <div class="db-track"><span>Death Rolls</span><b>${num(sheet.death_successes)} success · ${num(sheet.death_failures)} fail</b></div>
  </div>

  <div class="db-cols">
    <div class="db-panel"><h4>Skills</h4><div class="db-skills">${skillRows(DB_SKILLS)}</div></div>
    <div class="db-panel"><h4>Weapon Skills</h4><div class="db-skills">${skillRows(DB_WEAPON_SKILLS)}</div>
      <h4>Secondary Skills</h4><div class="db-skills">${secondaryRows}</div></div>
    <div class="db-panel"><h4>Abilities &amp; Spells</h4>${listOf(sheet.abilities, "None yet.")}</div>
  </div>

  <div class="db-panel">
    <h4>Weapons</h4>
    <table class="db-table"><thead><tr><th>Weapon</th><th>Grip</th><th>Range</th><th>Damage</th><th>Dur.</th><th>Features</th></tr></thead><tbody>${weaponRows}</tbody></table>
    <div class="db-armor"><span>Armor</span><b>${esc(sheet.armor || "None")}</b><span>Rating</span><b>${num(sheet.armor_rating)}</b><span>Helmet</span><b>${esc(sheet.helmet || "None")}</b></div>
  </div>

  <div class="db-cols">
    <div class="db-panel"><h4>Inventory</h4>${listOf(sheet.inventory, "Empty pack.")}</div>
    <div class="db-panel"><h4>Memento</h4><p>${esc(sheet.memento || "—")}</p>
      ${sheet.appearance ? `<h4>Appearance</h4><p>${esc(sheet.appearance)}</p>` : ""}</div>
  </div>
</section>`;
}

function expandDragonbaneSheets(content: string) {
  return content.replace(/```dragonbane-sheet\s*\n([\s\S]*?)```/g, (_match, inner) =>
    `\n\n${compactSheetHtml(renderDragonbaneSheetHtml(String(inner)))}\n\n`);
}

// ---- Call of Cthulhu 7e investigator sheet ----

const COC_CHARS: { key: string; label: string; note?: string }[] = [
  { key: "str", label: "STR" }, { key: "con", label: "CON" }, { key: "siz", label: "SIZ" },
  { key: "dex", label: "DEX" }, { key: "app", label: "APP" }, { key: "int", label: "INT", note: "Idea" },
  { key: "pow", label: "POW" }, { key: "edu", label: "EDU", note: "Know" }
];

function renderCoCSheetHtml(rawInput: string): string {
  let sheet: Record<string, any>;
  try {
    sheet = (yaml.parse(rawInput.trim()) || {}) as Record<string, any>;
  } catch (error) {
    return `<section class="coc-sheet coc-sheet-error"><p>Call of Cthulhu sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const esc = (v: unknown) => escapeHtml(String(v ?? ""));
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const chars = sheet.characteristics || {};

  // The printed sheet always shows Regular / Half / Fifth; compute them.
  const charRows = COC_CHARS.map((c) => {
    const v = num(chars[c.key]);
    return `<div class="coc-char"><span>${esc(c.label)}${c.note ? `<i>${esc(c.note)}</i>` : ""}</span><b>${v}</b><em>${Math.floor(v / 2)}</em><em>${Math.floor(v / 5)}</em></div>`;
  }).join("");

  const skills = sheet.skills || {};
  const skillRows = Object.keys(skills).length
    ? Object.entries(skills).map(([name, value]) => {
        const v = num(value);
        return `<div class="coc-skill"><span>${esc(titleize(name))}</span><b>${v}%</b><em>${Math.floor(v / 2)}</em><em>${Math.floor(v / 5)}</em></div>`;
      }).join("")
    : `<p class="coc-empty">No skills recorded.</p>`;

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${esc(w?.name)}</td><td>${esc(w?.skill ?? "")}</td><td>${esc(w?.damage ?? "")}</td><td>${esc(w?.range ?? "—")}</td><td>${esc(w?.ammo ?? "—")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="coc-empty">Brawl only.</td></tr>`;

  const flags = ["temporary_insanity", "indefinite_insanity", "major_wound", "unconscious", "dying"]
    .map((f) => `<span class="coc-flag${sheet[f] ? " coc-flag-on" : ""}">${esc(titleize(f))}</span>`).join("");

  const backstory = ["personal_description", "ideology", "significant_people", "meaningful_locations",
    "treasured_possessions", "traits", "injuries_scars", "phobias_manias", "arcane_tomes", "encounters"]
    .filter((k) => sheet[k])
    .map((k) => `<div class="coc-back"><span>${esc(titleize(k))}</span><p>${esc(sheet[k])}</p></div>`).join("");

  return `<section class="coc-sheet">
  <header class="coc-head">
    <div>
      <h3>${esc(sheet.name || "Unnamed Investigator")}</h3>
      <p class="coc-sub">${esc(sheet.occupation || "")}${sheet.age ? ` · Age ${esc(sheet.age)}` : ""}${sheet.residence ? ` · ${esc(sheet.residence)}` : ""}</p>
    </div>
    <div class="coc-era">${esc(sheet.era || "1920s Era Investigator")}</div>
  </header>

  <div class="coc-chars"><div class="coc-char coc-char-head"><span></span><b>Reg</b><em>Half</em><em>Fifth</em></div>${charRows}</div>

  <div class="coc-tracks">
    <div class="coc-track"><span>Hit Points</span><b>${sheet.hp != null ? num(sheet.hp) : num(sheet.hp_max)}/${num(sheet.hp_max)}</b></div>
    <div class="coc-track"><span>Magic Points</span><b>${sheet.mp != null ? num(sheet.mp) : num(sheet.mp_max)}/${num(sheet.mp_max)}</b></div>
    <div class="coc-track"><span>Sanity</span><b>${num(sheet.sanity)}/${num(sheet.sanity_max) || 99}</b></div>
    <div class="coc-track"><span>Luck</span><b>${num(sheet.luck)}</b></div>
    <div class="coc-track"><span>Move</span><b>${num(sheet.move)}</b></div>
    <div class="coc-track"><span>Build / DB</span><b>${esc(sheet.build ?? 0)} · ${esc(sheet.damage_bonus || "0")}</b></div>
  </div>

  <div class="coc-flags">${flags}</div>

  <div class="coc-panel"><h4>Skills</h4><div class="coc-skills"><div class="coc-skill coc-skill-head"><span></span><b>Reg</b><em>Half</em><em>Fifth</em></div>${skillRows}</div></div>

  <div class="coc-panel">
    <h4>Combat</h4>
    <table class="coc-table"><thead><tr><th>Weapon</th><th>Skill</th><th>Damage</th><th>Range</th><th>Ammo</th></tr></thead><tbody>${weaponRows}</tbody></table>
  </div>

  ${backstory ? `<div class="coc-panel"><h4>Backstory</h4>${backstory}</div>` : ""}
  ${sheet.gear ? `<div class="coc-panel"><h4>Gear &amp; Possessions</h4><p>${esc(sheet.gear)}</p></div>` : ""}
</section>`;
}

function expandCoCSheets(content: string) {
  return content.replace(/```coc-sheet\s*\n([\s\S]*?)```/g, (_match, inner) =>
    `\n\n${compactSheetHtml(renderCoCSheetHtml(String(inner)))}\n\n`);
}

// ---- Pendragon knight sheet ----

/** The thirteen opposed trait pairs; each pair totals 20. */
const PENDRAGON_TRAITS: [string, string][] = [
  ["chaste", "lustful"], ["energetic", "lazy"], ["forgiving", "vengeful"], ["generous", "selfish"],
  ["honest", "deceitful"], ["just", "arbitrary"], ["merciful", "cruel"], ["modest", "proud"],
  ["prudent", "reckless"], ["spiritual", "worldly"], ["temperate", "indulgent"],
  ["trusting", "suspicious"], ["valorous", "cowardly"]
];

function renderPendragonSheetHtml(rawInput: string): string {
  let sheet: Record<string, any>;
  try {
    sheet = (yaml.parse(rawInput.trim()) || {}) as Record<string, any>;
  } catch (error) {
    return `<section class="pen-sheet pen-sheet-error"><p>Pendragon sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>`;
  }
  const esc = (v: unknown) => escapeHtml(String(v ?? ""));
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const chars = sheet.characteristics || {};
  const traits = sheet.traits || {};

  const charRow = ["siz", "dex", "str", "con", "app"].map((k) =>
    `<div class="pen-char"><span>${esc(k.toUpperCase())}</span><b>${num(chars[k])}</b></div>`).join("");

  // A trait pair sums to 20; showing both halves makes the tension legible.
  const traitRows = PENDRAGON_TRAITS.map(([good, bad]) => {
    const g = num(traits[good] ?? 10);
    const b = traits[bad] != null ? num(traits[bad]) : 20 - g;
    return `<div class="pen-trait"><span>${esc(titleize(good))}</span><b>${g}</b><i>/</i><b>${b}</b><span class="pen-trait-r">${esc(titleize(bad))}</span></div>`;
  }).join("");

  const passions = Array.isArray(sheet.passions) ? sheet.passions : [];
  const passionRows = passions.length
    ? passions.map((p: any) => `<div class="pen-passion"><span>${esc(p?.name ?? p)}</span><b>${num(p?.value)}</b></div>`).join("")
    : `<p class="pen-empty">No passions sworn.</p>`;

  const skillGroup = (obj: unknown, empty: string) => {
    const entries = obj && typeof obj === "object" ? Object.entries(obj as Record<string, unknown>) : [];
    return entries.length
      ? entries.map(([k, v]) => `<div class="pen-skill"><span>${esc(titleize(k))}</span><b>${num(v)}</b></div>`).join("")
      : `<p class="pen-empty">${esc(empty)}</p>`;
  };

  const attacks = Array.isArray(sheet.attacks) ? sheet.attacks : [];
  const attackRows = attacks.length
    ? attacks.map((a: any) => `<tr><td>${esc(a?.name)}</td><td>${esc(a?.value ?? "")}</td><td>${esc(a?.damage ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="3" class="pen-empty">Unarmed.</td></tr>`;

  // An unspecified current value means undamaged, not dead.
  const hpMax = num(sheet.hp_max) || (num(chars.con) + num(chars.siz));
  const hp = sheet.hp != null ? num(sheet.hp) : hpMax;

  return `<section class="pen-sheet">
  <header class="pen-head">
    <div>
      <h3>${esc(sheet.name || "Unnamed Knight")}</h3>
      <p class="pen-sub">${esc(sheet.homeland || "")}${sheet.lord ? ` · Sworn to ${esc(sheet.lord)}` : ""}${sheet.culture ? ` · ${esc(sheet.culture)}` : ""}</p>
    </div>
    <div class="pen-glory"><span>Glory</span><b>${num(sheet.glory)}</b>${sheet.honor != null ? `<span>Honor</span><b>${num(sheet.honor)}</b>` : ""}</div>
  </header>

  <div class="pen-chars">${charRow}</div>
  <div class="pen-derived">
    <span>Hit Points <b>${hp}/${hpMax}</b></span>
    <span>Major Wound <b>${num(sheet.major_wound) || num(chars.con)}</b></span>
    <span>Healing <b>${num(sheet.healing_rate) || Math.floor(num(chars.con) / 5)}</b></span>
    <span>Move <b>${num(sheet.movement) || Math.floor((num(chars.str) + num(chars.dex)) / 2) + 5}</b></span>
    <span>Armor <b>${num(sheet.armor_total)}</b></span>
  </div>

  <div class="pen-cols">
    <div class="pen-panel"><h4>Traits</h4><div class="pen-traits">${traitRows}</div></div>
    <div class="pen-panel"><h4>Passions</h4>${passionRows}
      <h4>Combat Skills</h4><div class="pen-skills">${skillGroup(sheet.combat_skills, "Untrained.")}</div></div>
    <div class="pen-panel"><h4>Skills</h4><div class="pen-skills">${skillGroup(sheet.skills, "Untrained.")}</div></div>
  </div>

  <div class="pen-panel">
    <h4>Attacks</h4>
    <table class="pen-table"><thead><tr><th>Weapon</th><th>Value</th><th>Damage</th></tr></thead><tbody>${attackRows}</tbody></table>
  </div>
  ${sheet.notes ? `<p class="pen-notes">${esc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandPendragonSheets(content: string) {
  return content.replace(/```pendragon-sheet\s*\n([\s\S]*?)```/g, (_match, inner) =>
    `\n\n${compactSheetHtml(renderPendragonSheetHtml(String(inner)))}\n\n`);
}

// ---- Shared helpers for the remaining system sheets ----

function sheetYaml(raw: string, cls: string, label: string): { sheet?: Record<string, any>; error?: string } {
  try {
    return { sheet: (yaml.parse(raw.trim()) || {}) as Record<string, any> };
  } catch (error) {
    return { error: `<section class="${cls} ${cls}-error"><p>${escapeHtml(label)} sheet data could not be parsed: ${escapeHtml(error instanceof Error ? error.message : "invalid YAML")}</p></section>` };
  }
}

const shNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const shEsc = (v: unknown) => escapeHtml(String(v ?? ""));
/** Current value defaults to its maximum: unspecified means unhurt, not dead. */
const shCurrent = (cur: unknown, max: number) => (cur != null ? shNum(cur) : max);

function shList(items: unknown, empty: string, cls: string) {
  const arr = Array.isArray(items) ? items.filter(Boolean) : [];
  return arr.length
    ? `<ul class="${cls}-list">${arr.map((i) => `<li>${shEsc(i)}</li>`).join("")}</ul>`
    : `<p class="${cls}-empty">${shEsc(empty)}</p>`;
}

// ---- Fate Core character sheet ----

const FATE_LADDER: [number, string][] = [
  [5, "Superb"], [4, "Great"], [3, "Good"], [2, "Fair"], [1, "Average"]
];

function renderFateSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "fate-sheet", "Fate Core");
  if (error || !sheet) return error!;

  // Skills are grouped by rung so the ladder reads the way the sheet prints it.
  const skills = sheet.skills || {};
  const byRank = new Map<number, string[]>();
  for (const [name, value] of Object.entries(skills)) {
    const r = shNum(value);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r)!.push(titleize(name));
  }
  const ladder = FATE_LADDER.map(([rank, label]) => {
    const names = (byRank.get(rank) || []).sort();
    return `<div class="fate-rung"><span>${shEsc(label)} (+${rank})</span><b>${names.length ? shEsc(names.join(", ")) : "—"}</b></div>`;
  }).join("");

  const consequences = ["mild", "moderate", "severe"].map((slot) => {
    const v = sheet.consequences ? sheet.consequences[slot] : undefined;
    const cost = slot === "mild" ? 2 : slot === "moderate" ? 4 : 6;
    return `<div class="fate-consequence"><span>${shEsc(titleize(slot))} (${cost})</span><b>${v ? shEsc(v) : "—"}</b></div>`;
  }).join("");

  const boxes = (used: number, total: number) =>
    Array.from({ length: total }, (_, i) =>
      `<span class="fate-box${i < used ? " fate-box-on" : ""}">${i + 1}</span>`).join("");

  const other = Array.isArray(sheet.aspects?.other) ? sheet.aspects.other : [];

  return `<section class="fate-sheet">
  <header class="fate-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Character")}</h3>
      ${sheet.description ? `<p class="fate-sub">${shEsc(sheet.description)}</p>` : ""}
    </div>
    <div class="fate-points"><span>Fate</span><b>${shNum(sheet.fate_points)}</b><span>Refresh</span><b>${shNum(sheet.refresh) || 3}</b></div>
  </header>

  <div class="fate-panel">
    <h4>Aspects</h4>
    <div class="fate-aspect"><span>High Concept</span><b>${shEsc(sheet.aspects?.high_concept || "—")}</b></div>
    <div class="fate-aspect"><span>Trouble</span><b>${shEsc(sheet.aspects?.trouble || "—")}</b></div>
    ${other.map((a: unknown) => `<div class="fate-aspect"><span>Aspect</span><b>${shEsc(a)}</b></div>`).join("")}
  </div>

  <div class="fate-panel"><h4>Skills</h4><div class="fate-ladder">${ladder}</div></div>

  <div class="fate-cols">
    <div class="fate-panel"><h4>Stress</h4>
      <div class="fate-stress"><span>Physical</span><div class="fate-boxes">${boxes(shNum(sheet.stress?.physical_used), shNum(sheet.stress?.physical) || 4)}</div></div>
      <div class="fate-stress"><span>Mental</span><div class="fate-boxes">${boxes(shNum(sheet.stress?.mental_used), shNum(sheet.stress?.mental) || 4)}</div></div>
      <h4>Consequences</h4>${consequences}
    </div>
    <div class="fate-panel"><h4>Stunts &amp; Extras</h4>${shList(sheet.stunts, "No stunts yet.", "fate")}</div>
  </div>
</section>`;
}

function expandFateSheets(content: string) {
  return content.replace(/```fate-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderFateSheetHtml(String(inner)))}\n\n`);
}

// ---- Mothership character sheet ----

function renderMothershipSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "msp-sheet", "Mothership");
  if (error || !sheet) return error!;
  const stats = sheet.stats || {};
  const saves = sheet.saves || {};

  const statRow = ["strength", "speed", "intellect", "combat"].map((k) =>
    `<div class="msp-stat"><span>${shEsc(k)}</span><b>${shNum(stats[k])}</b></div>`).join("");
  const saveRow = ["sanity", "fear", "body"].map((k) =>
    `<div class="msp-stat msp-save"><span>${shEsc(k)}</span><b>${shNum(saves[k])}</b></div>`).join("");

  const tier = (items: unknown, label: string, bonus: string) => {
    const arr = Array.isArray(items) ? items.filter(Boolean) : [];
    return `<div class="msp-tier"><h5>${shEsc(label)} <i>${shEsc(bonus)}</i></h5>${
      arr.length ? `<ul class="msp-list">${arr.map((s) => `<li>${shEsc(s)}</li>`).join("")}</ul>` : `<p class="msp-empty">None.</p>`}</div>`;
  };

  const healthMax = shNum(sheet.health_max);
  const woundsMax = shNum(sheet.wounds_max) || 2;

  return `<section class="msp-sheet">
  <header class="msp-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Crew")}</h3>
      <p class="msp-sub">${shEsc(sheet.class || "")}${sheet.pronouns ? ` · ${shEsc(sheet.pronouns)}` : ""}</p>
    </div>
    <div class="msp-credits"><span>Credits</span><b>${shNum(sheet.credits)}</b><span>Armor</span><b>${shNum(sheet.armor_points)}</b></div>
  </header>

  <div class="msp-stats">${statRow}${saveRow}</div>

  <div class="msp-tracks">
    <div class="msp-track"><span>Health</span><b>${shCurrent(sheet.health, healthMax)}/${healthMax}</b></div>
    <div class="msp-track"><span>Wounds</span><b>${shNum(sheet.wounds)}/${woundsMax}</b></div>
    <div class="msp-track msp-stress"><span>Stress</span><b>${shNum(sheet.stress) || 2}</b></div>
  </div>

  <div class="msp-panel"><h4>Skills</h4>
    ${tier(sheet.trained, "Trained", "+10")}
    ${tier(sheet.expert, "Expert", "+15")}
    ${tier(sheet.master, "Master", "+20")}
  </div>

  ${sheet.trauma_response ? `<div class="msp-panel"><h4>Trauma Response</h4><p>${shEsc(sheet.trauma_response)}</p></div>` : ""}
  <div class="msp-cols">
    <div class="msp-panel"><h4>Loadout</h4>${shList(sheet.loadout, "Nothing issued.", "msp")}</div>
    <div class="msp-panel"><h4>Conditions</h4>${shList(sheet.conditions, "None.", "msp")}
      ${sheet.trinket || sheet.patch ? `<h4>Trinket &amp; Patch</h4><p>${shEsc(sheet.trinket || "—")}${sheet.patch ? ` · ${shEsc(sheet.patch)}` : ""}</p>` : ""}</div>
  </div>
  ${sheet.notes ? `<p class="msp-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandMothershipSheets(content: string) {
  return content.replace(/```mothership-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderMothershipSheetHtml(String(inner)))}\n\n`);
}

// ---- Delta Green agent sheet ----

const DG_STATS: [string, string][] = [
  ["str", "Strength"], ["con", "Constitution"], ["dex", "Dexterity"],
  ["int", "Intelligence"], ["pow", "Power"], ["cha", "Charisma"]
];

function renderDeltaGreenSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "dg-sheet", "Delta Green");
  if (error || !sheet) return error!;
  const stats = sheet.statistics || {};

  // The printed form carries a ×5 column beside every statistic.
  const statRows = DG_STATS.map(([k, label]) => {
    const v = shNum(stats[k]);
    return `<div class="dg-stat"><span>${shEsc(label)}</span><b>${v}</b><em>${v * 5}%</em></div>`;
  }).join("");

  const skills = sheet.skills || {};
  const skillRows = Object.keys(skills).length
    ? Object.entries(skills).sort(([a], [b]) => a.localeCompare(b))
        .map(([n, v]) => `<div class="dg-skill"><span>${shEsc(titleize(n))}</span><b>${shNum(v)}%</b></div>`).join("")
    : `<p class="dg-empty">No skills recorded.</p>`;

  const bonds = Array.isArray(sheet.bonds) ? sheet.bonds : [];
  const bondRows = bonds.length
    ? bonds.map((b: any) => `<div class="dg-bond"><span>${shEsc(b?.name ?? b)}</span><b>${shNum(b?.score)}</b></div>`).join("")
    : `<p class="dg-empty">No bonds — which is its own kind of problem.</p>`;

  // Violence and Helplessness each have three incident boxes, then adaptation.
  const adaptation = ["violence", "helplessness"].map((k) => {
    const n = shNum(sheet.adaptation?.[k]);
    const adapted = n >= 3 || Boolean(sheet.adaptation?.[`${k}_adapted`]);
    const boxes = Array.from({ length: 3 }, (_, i) => `<span class="dg-box${i < n ? " dg-box-on" : ""}"></span>`).join("");
    return `<div class="dg-adapt"><span>${shEsc(titleize(k))}</span><div class="dg-boxes">${boxes}</div>${adapted ? `<em>adapted</em>` : ""}</div>`;
  }).join("");

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.skill ?? "")}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.lethality ?? "—")}</td><td>${shEsc(w?.ammo ?? "—")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="dg-empty">Unarmed.</td></tr>`;

  const track = (label: string, cur: unknown, max: unknown) => {
    const m = shNum(max);
    return `<div class="dg-track"><span>${shEsc(label)}</span><b>${shCurrent(cur, m)}/${m}</b></div>`;
  };

  return `<section class="dg-sheet">
  <header class="dg-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Agent")}</h3>
      <p class="dg-sub">${shEsc(sheet.profession || "")}${sheet.employer ? ` · ${shEsc(sheet.employer)}` : ""}${sheet.nationality ? ` · ${shEsc(sheet.nationality)}` : ""}</p>
    </div>
    <div class="dg-class">Agent Documentation</div>
  </header>

  <div class="dg-stats"><div class="dg-stat dg-stat-head"><span></span><b>Score</b><em>×5</em></div>${statRows}</div>

  <div class="dg-tracks">
    ${track("Hit Points", sheet.hp, sheet.hp_max)}
    ${track("Willpower", sheet.wp, sheet.wp_max)}
    ${track("Sanity", sheet.san, sheet.san_max)}
    <div class="dg-track"><span>Breaking Point</span><b>${shNum(sheet.breaking_point)}</b></div>
  </div>

  <div class="dg-cols">
    <div class="dg-panel"><h4>Bonds</h4>${bondRows}
      <h4>Adaptation</h4>${adaptation}</div>
    <div class="dg-panel"><h4>Motivations &amp; Disorders</h4>${shList(sheet.motivations, "None recorded.", "dg")}</div>
  </div>

  <div class="dg-panel"><h4>Skills</h4><div class="dg-skills">${skillRows}</div></div>

  <div class="dg-panel"><h4>Weapons</h4>
    <table class="dg-table"><thead><tr><th>Weapon</th><th>Skill</th><th>Damage</th><th>Lethality</th><th>Ammo</th></tr></thead><tbody>${weaponRows}</tbody></table>
    ${sheet.armor ? `<p class="dg-armor">Armor: ${shEsc(sheet.armor)}</p>` : ""}
  </div>
  ${sheet.notes ? `<p class="dg-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandDeltaGreenSheets(content: string) {
  return content.replace(/```delta-green-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderDeltaGreenSheetHtml(String(inner)))}\n\n`);
}

// ---- Cyberpunk RED character sheet ----

const CPR_STATS = ["int", "ref", "dex", "tech", "cool", "will", "luck", "move", "body", "emp"];

/** The printed sheet groups skills into these categories, each keyed to a stat. */
const CPR_SKILL_GROUPS: { label: string; skills: [string, string][] }[] = [
  { label: "Awareness", skills: [["concentration", "WILL"], ["conceal_reveal_object", "INT"], ["lip_reading", "INT"], ["perception", "INT"], ["tracking", "INT"]] },
  { label: "Body", skills: [["athletics", "DEX"], ["contortionist", "DEX"], ["dance", "DEX"], ["endurance", "WILL"], ["resist_torture_drugs", "WILL"], ["stealth", "DEX"]] },
  { label: "Control", skills: [["drive_land_vehicles", "REF"], ["pilot_air_vehicles", "REF"], ["pilot_sea_vehicles", "REF"], ["riding", "REF"]] },
  { label: "Education", skills: [["accounting", "INT"], ["business", "INT"], ["criminology", "INT"], ["cryptography", "INT"], ["deduction", "INT"], ["education", "INT"], ["language", "INT"], ["local_expert", "INT"], ["streetslang", "INT"], ["tactics", "INT"], ["wilderness_survival", "INT"]] },
  { label: "Fighting", skills: [["brawling", "DEX"], ["evasion", "DEX"], ["martial_arts", "DEX"], ["melee_weapon", "DEX"]] },
  { label: "Performance", skills: [["acting", "COOL"], ["instrument", "TECH"]] },
  { label: "Ranged", skills: [["archery", "REF"], ["autofire", "REF"], ["handgun", "REF"], ["heavy_weapon", "REF"], ["shoulder_arm", "REF"]] },
  { label: "Social", skills: [["bribery", "COOL"], ["conversation", "EMP"], ["human_perception", "EMP"], ["interrogation", "COOL"], ["persuasion", "COOL"], ["personal_grooming", "COOL"], ["streetwise", "COOL"], ["trading", "COOL"], ["wardrobe_style", "COOL"]] },
  { label: "Technique", skills: [["basic_tech", "TECH"], ["cybertech", "TECH"], ["demolitions", "TECH"], ["electronics_sectech", "TECH"], ["first_aid", "TECH"], ["forgery", "TECH"], ["paramedic", "TECH"], ["pick_lock", "TECH"], ["weaponsmith", "TECH"]] }
];

function renderCyberpunkSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "cpr-sheet", "Cyberpunk RED");
  if (error || !sheet) return error!;
  const stats = sheet.stats || {};
  const skills = sheet.skills || {};

  const statRow = CPR_STATS.map((k) =>
    `<div class="cpr-stat"><span>${shEsc(k)}</span><b>${shNum(stats[k])}</b></div>`).join("");

  // Only show groups the character actually has levels in; BASE = STAT + LVL.
  const groups = CPR_SKILL_GROUPS.map((g) => {
    const rows = g.skills.filter(([key]) => skills[key] != null).map(([key, stat]) => {
      const lvl = shNum(skills[key]);
      const base = shNum(stats[stat.toLowerCase()]) + lvl;
      return `<div class="cpr-skill"><span>${shEsc(titleize(key))}</span><i>${shEsc(stat)}</i><b>${lvl}</b><em>${base}</em></div>`;
    }).join("");
    return rows ? `<div class="cpr-group"><h5>${shEsc(g.label)}</h5>
      <div class="cpr-skill cpr-skill-head"><span></span><i>Stat</i><b>Lvl</b><em>Base</em></div>${rows}</div>` : "";
  }).join("");

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.rof ?? "")}</td><td>${shEsc(w?.mag ?? "")}</td><td>${shEsc(w?.notes ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="cpr-empty">Unarmed.</td></tr>`;

  const cyber = Array.isArray(sheet.cyberware) ? sheet.cyberware : [];
  const cyberRows = cyber.length
    ? cyber.map((c: any) => `<div class="cpr-cyber"><span>${shEsc(c?.name ?? c)}</span><b>${c?.hl != null ? `${shNum(c.hl)} HL` : ""}</b></div>`).join("")
    : `<p class="cpr-empty">Still fully meat.</p>`;

  const hpMax = shNum(sheet.hp_max);
  const hp = shCurrent(sheet.hp, hpMax);
  const wound = hp <= 0 ? "Mortally Wounded" : hp < hpMax / 2 ? "Seriously Wounded" : hp < hpMax ? "Lightly Wounded" : "Unhurt";

  return `<section class="cpr-sheet">
  <header class="cpr-head">
    <div>
      <h3>${shEsc(sheet.handle || sheet.name || "Unnamed Edgerunner")}</h3>
      <p class="cpr-sub">${shEsc(sheet.role || "")}${sheet.role_ability ? ` · ${shEsc(sheet.role_ability)}` : ""}</p>
    </div>
    <div class="cpr-money"><span>Cash</span><b>${shNum(sheet.cash)}</b><span>Rep</span><b>${shNum(sheet.rep)}</b></div>
  </header>

  <div class="cpr-stats">${statRow}</div>

  <div class="cpr-tracks">
    <div class="cpr-track"><span>Hit Points</span><b>${hp}/${hpMax}</b></div>
    <div class="cpr-track"><span>Status</span><b>${shEsc(wound)}</b></div>
    <div class="cpr-track"><span>Humanity</span><b>${shNum(sheet.humanity)}/${shNum(sheet.humanity_max)}</b></div>
    <div class="cpr-track"><span>Armor SP</span><b>${shNum(sheet.armor_sp)}</b></div>
  </div>

  <div class="cpr-panel"><h4>Skills</h4><div class="cpr-groups">${groups || `<p class="cpr-empty">No skills recorded.</p>`}</div></div>

  <div class="cpr-panel"><h4>Weapons</h4>
    <table class="cpr-table"><thead><tr><th>Weapon</th><th>Dmg</th><th>ROF</th><th>Mag</th><th>Notes</th></tr></thead><tbody>${weaponRows}</tbody></table>
    ${sheet.armor ? `<p class="cpr-armor">Armor: ${shEsc(sheet.armor)}</p>` : ""}
  </div>

  <div class="cpr-cols">
    <div class="cpr-panel"><h4>Cyberware</h4>${cyberRows}</div>
    <div class="cpr-panel"><h4>Gear</h4>${shList(sheet.gear, "Nothing but the jacket.", "cpr")}
      ${sheet.lifestyle ? `<h4>Lifestyle</h4><p>${shEsc(sheet.lifestyle)}</p>` : ""}</div>
  </div>
  ${sheet.notes ? `<p class="cpr-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandCyberpunkSheets(content: string) {
  return content.replace(/```cyberpunk-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderCyberpunkSheetHtml(String(inner)))}\n\n`);
}

// ---- Blades in the Dark character sheet ----

/** Three attributes, four actions each — the Forged-in-the-Dark spine. */
const BITD_ATTRS: { key: string; label: string; actions: string[] }[] = [
  { key: "insight", label: "Insight", actions: ["hunt", "study", "survey", "tinker"] },
  { key: "prowess", label: "Prowess", actions: ["finesse", "prowl", "skirmish", "wreck"] },
  { key: "resolve", label: "Resolve", actions: ["attune", "command", "consort", "sway"] }
];

const BITD_TRAUMA = ["cold", "haunted", "obsessed", "paranoid", "reckless", "soft", "unstable", "vicious"];

function renderBladesSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "bitd-sheet", "Blades in the Dark");
  if (error || !sheet) return error!;
  const actions = sheet.actions || {};

  const dots = (n: number, max = 4) =>
    Array.from({ length: max }, (_, i) => `<span class="bitd-dot${i < n ? " bitd-dot-on" : ""}"></span>`).join("");

  const attrBlocks = BITD_ATTRS.map((a) => {
    // An attribute's rating is how many of its actions have at least one dot.
    const rating = a.actions.filter((act) => shNum(actions[act]) > 0).length;
    const rows = a.actions.map((act) =>
      `<div class="bitd-action"><span>${shEsc(titleize(act))}</span><div class="bitd-dots">${dots(shNum(actions[act]))}</div></div>`).join("");
    return `<div class="bitd-attr"><div class="bitd-attr-head"><span>${shEsc(a.label)}</span><b>${rating}</b></div>${rows}</div>`;
  }).join("");

  const stressUsed = shNum(sheet.stress);
  const stressBoxes = Array.from({ length: 9 }, (_, i) =>
    `<span class="bitd-box${i < stressUsed ? " bitd-box-on" : ""}"></span>`).join("");

  const takenTrauma: string[] = Array.isArray(sheet.trauma) ? sheet.trauma.map(String) : [];
  const trauma = BITD_TRAUMA.map((t) =>
    `<span class="bitd-trauma${takenTrauma.includes(t) ? " bitd-trauma-on" : ""}">${shEsc(t)}</span>`).join("");

  const harm = [3, 2, 1].map((lvl) => {
    const key = lvl === 3 ? "severe" : lvl === 2 ? "moderate" : "lesser";
    const entries = Array.isArray(sheet.harm?.[key]) ? sheet.harm[key] : (sheet.harm?.[key] ? [sheet.harm[key]] : []);
    return `<div class="bitd-harm"><span>${lvl}</span><b>${entries.length ? shEsc(entries.join(", ")) : "—"}</b></div>`;
  }).join("");

  const friends = Array.isArray(sheet.friends) ? sheet.friends : [];
  const friendRows = friends.length
    ? friends.map((f: any) => `<div class="bitd-friend"><span>${shEsc(f?.name ?? f)}</span><b>${shEsc(f?.standing ?? "")}</b></div>`).join("")
    : `<p class="bitd-empty">No one worth trusting yet.</p>`;

  return `<section class="bitd-sheet">
  <header class="bitd-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Scoundrel")}${sheet.alias ? ` <i>"${shEsc(sheet.alias)}"</i>` : ""}</h3>
      <p class="bitd-sub">${shEsc(sheet.playbook || "")}${sheet.heritage ? ` · ${shEsc(sheet.heritage)}` : ""}${sheet.background ? ` · ${shEsc(sheet.background)}` : ""}</p>
    </div>
    <div class="bitd-coin"><span>Coin</span><b>${shNum(sheet.coin)}</b><span>Stash</span><b>${shNum(sheet.stash)}</b></div>
  </header>

  <div class="bitd-grid">${attrBlocks}</div>

  <div class="bitd-panel">
    <h4>Stress &amp; Trauma</h4>
    <div class="bitd-stress"><span>Stress</span><div class="bitd-boxes">${stressBoxes}</div><b>${stressUsed}/9</b></div>
    <div class="bitd-traumas">${trauma}</div>
    <h4>Harm</h4>${harm}
    <div class="bitd-armor"><span>Armor</span><b>${shEsc(sheet.armor || "—")}</b><span>Healing</span><b>${shNum(sheet.healing)}/4</b></div>
  </div>

  <div class="bitd-cols">
    <div class="bitd-panel"><h4>Special Abilities</h4>${shList(sheet.abilities, "None yet.", "bitd")}</div>
    <div class="bitd-panel"><h4>Friends &amp; Rivals</h4>${friendRows}
      ${sheet.vice ? `<h4>Vice</h4><p>${shEsc(sheet.vice)}${sheet.purveyor ? ` — ${shEsc(sheet.purveyor)}` : ""}</p>` : ""}</div>
    <div class="bitd-panel"><h4>Load &amp; Items</h4>
      ${sheet.load ? `<p class="bitd-load">${shEsc(sheet.load)}</p>` : ""}
      ${shList(sheet.items, "Travelling light.", "bitd")}</div>
  </div>
  ${sheet.notes ? `<p class="bitd-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandBladesSheets(content: string) {
  return content.replace(/```blades-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderBladesSheetHtml(String(inner)))}\n\n`);
}

// ---- Coriolis character sheet ----

/** Year Zero attributes, as in ALIEN, but with Coriolis's own sixteen skills. */
const CORIOLIS_SKILLS: { attr: string; keys: string[] }[] = [
  { attr: "strength", keys: ["force", "melee"] },
  { attr: "agility", keys: ["dexterity", "infiltration", "range", "pilot"] },
  { attr: "wits", keys: ["observation", "survival", "data_djinn", "medicurgy", "technology", "science"] },
  { attr: "empathy", keys: ["manipulation", "command", "culture", "mystic"] }
];

function renderCoriolisSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "cor-sheet", "Coriolis");
  if (error || !sheet) return error!;
  const attrs = sheet.attributes || {};
  const skills = sheet.skills || {};

  const blocks = CORIOLIS_SKILLS.map((g) => {
    const rows = g.keys.map((k) =>
      `<div class="cor-skill"><span>${shEsc(titleize(k))}</span><b>${shNum(skills[k])}</b></div>`).join("");
    return `<div class="cor-attr">
      <div class="cor-attr-head"><span>${shEsc(titleize(g.attr))}</span><b>${shNum(attrs[g.attr])}</b></div>${rows}</div>`;
  }).join("");

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.bonus ?? "")}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.crit ?? "")}</td><td>${shEsc(w?.range ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="5" class="cor-empty">Unarmed.</td></tr>`;

  const hpMax = shNum(sheet.hp_max);
  const mpMax = shNum(sheet.mp_max);

  return `<section class="cor-sheet">
  <header class="cor-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Traveller")}</h3>
      <p class="cor-sub">${shEsc(sheet.concept || "")}${sheet.background ? ` · ${shEsc(sheet.background)}` : ""}${sheet.home_system ? ` · ${shEsc(sheet.home_system)}` : ""}</p>
    </div>
    <div class="cor-meta"><span>Icon</span><b>${shEsc(sheet.icon || "—")}</b><span>Rep</span><b>${shNum(sheet.reputation)}</b><span>Birr</span><b>${shNum(sheet.birr)}</b></div>
  </header>

  <div class="cor-tracks">
    <div class="cor-track"><span>Hit Points</span><b>${shCurrent(sheet.hp, hpMax)}/${hpMax}</b></div>
    <div class="cor-track"><span>Mind Points</span><b>${shCurrent(sheet.mp, mpMax)}/${mpMax}</b></div>
    <div class="cor-track"><span>Radiation</span><b>${shNum(sheet.radiation)}</b></div>
    <div class="cor-track"><span>XP</span><b>${shNum(sheet.experience)}</b></div>
  </div>

  <div class="cor-grid">${blocks}</div>

  <div class="cor-cols">
    <div class="cor-panel"><h4>Talents</h4>${shList(sheet.talents, "None yet.", "cor")}</div>
    <div class="cor-panel"><h4>Personal Problem</h4><p>${shEsc(sheet.personal_problem || "—")}</p>
      ${sheet.group_concept ? `<h4>Group</h4><p>${shEsc(sheet.group_concept)}${sheet.group_talent ? ` — ${shEsc(sheet.group_talent)}` : ""}</p>` : ""}</div>
    <div class="cor-panel"><h4>Critical Wounds</h4>${shList(sheet.critical_wounds, "None.", "cor")}</div>
  </div>

  <div class="cor-panel"><h4>Weapons</h4>
    <table class="cor-table"><thead><tr><th>Weapon</th><th>Bonus</th><th>Damage</th><th>Crit</th><th>Range</th></tr></thead><tbody>${weaponRows}</tbody></table>
    ${sheet.armor ? `<p class="cor-armor">Armor: ${shEsc(sheet.armor)}${sheet.armor_value != null ? ` (${shNum(sheet.armor_value)})` : ""}</p>` : ""}
  </div>

  <div class="cor-panel"><h4>Equipment</h4>${shList(sheet.equipment, "Nothing of note.", "cor")}</div>
  ${sheet.notes ? `<p class="cor-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandCoriolisSheets(content: string) {
  return content.replace(/```coriolis-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderCoriolisSheetHtml(String(inner)))}\n\n`);
}

// ---- OSR sheet (Mörk Borg, Old-School Essentials, Shadowdark) ----

/**
 * One renderer for the old-school family. The ability list is taken from the
 * data rather than hard-coded, because these systems disagree: Mörk Borg uses
 * four (Agility, Presence, Strength, Toughness) while OSE and Shadowdark use
 * the classic six. Each system's signature resource is shown when present —
 * Omens for Mörk Borg, Luck and torch timing for Shadowdark.
 */
function renderOsrSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "osr-sheet", "OSR");
  if (error || !sheet) return error!;
  const abilities = sheet.abilities || {};

  // Mörk Borg's abilities are modifiers (-3..+3) and read as "+2"; the classic
  // games use 3-18 ability *scores*, where "+16" would be nonsense. Sign only
  // when the system actually uses modifiers.
  const signed = String(sheet.ability_style || sheet.system || "").toLowerCase().includes("mork")
    || String(sheet.ability_style || "").toLowerCase() === "modifier";
  const abilityCells = Object.entries(abilities).map(([k, v]) => {
    const n = shNum(v);
    const shown = signed && n > 0 ? `+${n}` : String(n);
    return `<div class="osr-ability"><span>${shEsc(titleize(k))}</span><b>${shown}</b></div>`;
  }).join("") || `<p class="osr-empty">No abilities recorded.</p>`;

  const hpMax = shNum(sheet.hp_max);
  const tracks: string[] = [
    `<div class="osr-track"><span>Hit Points</span><b>${shCurrent(sheet.hp, hpMax)}/${hpMax}</b></div>`,
    `<div class="osr-track"><span>Armour</span><b>${shEsc(sheet.armor_class ?? sheet.armor ?? "—")}</b></div>`
  ];
  if (sheet.omens != null) tracks.push(`<div class="osr-track osr-omen"><span>Omens</span><b>${shNum(sheet.omens)}</b></div>`);
  if (sheet.luck != null) tracks.push(`<div class="osr-track"><span>Luck</span><b>${shNum(sheet.luck)}</b></div>`);
  if (sheet.torches != null) tracks.push(`<div class="osr-track"><span>Torches</span><b>${shNum(sheet.torches)}</b></div>`);
  if (sheet.silver != null) tracks.push(`<div class="osr-track"><span>Silver</span><b>${shNum(sheet.silver)}</b></div>`);
  if (sheet.gold != null) tracks.push(`<div class="osr-track"><span>Gold</span><b>${shNum(sheet.gold)}</b></div>`);

  const saves = sheet.saves || {};
  const saveRows = Object.keys(saves).length
    ? Object.entries(saves).map(([k, v]) => `<div class="osr-save"><span>${shEsc(titleize(k))}</span><b>${shNum(v)}</b></div>`).join("")
    : "";

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.notes ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="3" class="osr-empty">Unarmed.</td></tr>`;

  return `<section class="osr-sheet">
  <header class="osr-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Wretch")}</h3>
      <p class="osr-sub">${shEsc(sheet.class || "")}${sheet.ancestry ? ` · ${shEsc(sheet.ancestry)}` : ""}${sheet.level != null ? ` · Level ${shNum(sheet.level)}` : ""}</p>
    </div>
    ${sheet.xp != null ? `<div class="osr-xp"><span>XP</span><b>${shNum(sheet.xp)}</b></div>` : ""}
  </header>

  <div class="osr-abilities">${abilityCells}</div>
  <div class="osr-tracks">${tracks.join("")}</div>
  ${saveRows ? `<div class="osr-panel"><h4>Saves</h4><div class="osr-saves">${saveRows}</div></div>` : ""}

  <div class="osr-panel"><h4>Weapons</h4>
    <table class="osr-table"><thead><tr><th>Weapon</th><th>Damage</th><th>Notes</th></tr></thead><tbody>${weaponRows}</tbody></table>
  </div>

  <div class="osr-cols">
    <div class="osr-panel"><h4>Talents &amp; Powers</h4>${shList(sheet.talents, "None.", "osr")}</div>
    <div class="osr-panel"><h4>Gear</h4>${shList(sheet.gear, "Nothing but rags.", "osr")}</div>
  </div>
  ${sheet.notes ? `<p class="osr-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandOsrSheets(content: string) {
  return content.replace(/```osr-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderOsrSheetHtml(String(inner)))}\n\n`);
}

// ---- Warhammer d100 sheet (WFRP 4e and Warhammer 40,000 Roleplay) ----

const WFRP_CHARS: [string, string][] = [
  ["ws", "Weapon Skill"], ["bs", "Ballistic Skill"], ["s", "Strength"], ["t", "Toughness"],
  ["i", "Initiative"], ["ag", "Agility"], ["dex", "Dexterity"], ["int", "Intelligence"],
  ["wp", "Willpower"], ["fel", "Fellowship"]
];
const W40K_CHARS: [string, string][] = [
  ["ws", "Weapon Skill"], ["bs", "Ballistic Skill"], ["s", "Strength"], ["t", "Toughness"],
  ["ag", "Agility"], ["int", "Intelligence"], ["per", "Perception"], ["wp", "Willpower"],
  ["fel", "Fellowship"]
];

function renderWarhammerSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "whf-sheet", "Warhammer");
  if (error || !sheet) return error!;
  const is40k = String(sheet.system || "").includes("40k");
  const chars = sheet.characteristics || {};

  // d100 systems: the characteristic IS the target number, tens digit the bonus.
  const charRows = (is40k ? W40K_CHARS : WFRP_CHARS).map(([k, label]) => {
    const v = shNum(chars[k]);
    return `<div class="whf-char"><span>${shEsc(label)}</span><b>${v}</b><em>${Math.floor(v / 10)}</em></div>`;
  }).join("");

  const skills = sheet.skills || {};
  const skillRows = Object.keys(skills).length
    ? Object.entries(skills).sort(([a], [b]) => a.localeCompare(b))
        .map(([n, v]) => `<div class="whf-skill"><span>${shEsc(titleize(n))}</span><b>${shNum(v)}</b></div>`).join("")
    : `<p class="whf-empty">No advanced skills.</p>`;

  const woundsMax = shNum(sheet.wounds_max);
  const tracks: string[] = [
    `<div class="whf-track"><span>Wounds</span><b>${shCurrent(sheet.wounds, woundsMax)}/${woundsMax}</b></div>`,
    `<div class="whf-track"><span>Fate</span><b>${shNum(sheet.fate)}</b></div>`
  ];
  if (is40k) {
    tracks.push(`<div class="whf-track"><span>Corruption</span><b>${shNum(sheet.corruption)}</b></div>`);
    tracks.push(`<div class="whf-track"><span>Insanity</span><b>${shNum(sheet.insanity)}</b></div>`);
  } else {
    tracks.push(`<div class="whf-track"><span>Resilience</span><b>${shNum(sheet.resilience)}</b></div>`);
    tracks.push(`<div class="whf-track"><span>Advantage</span><b>${shNum(sheet.advantage)}</b></div>`);
  }

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.qualities ?? w?.notes ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="3" class="whf-empty">Unarmed.</td></tr>`;

  return `<section class="whf-sheet">
  <header class="whf-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed")}</h3>
      <p class="whf-sub">${shEsc(sheet.career || sheet.archetype || "")}${sheet.rank ? ` · ${shEsc(sheet.rank)}` : ""}${sheet.species ? ` · ${shEsc(sheet.species)}` : ""}</p>
    </div>
    <div class="whf-meta">${is40k ? "41st Millennium" : "The Old World"}</div>
  </header>

  <div class="whf-chars"><div class="whf-char whf-char-head"><span></span><b>Value</b><em>Bonus</em></div>${charRows}</div>
  <div class="whf-tracks">${tracks.join("")}</div>

  <div class="whf-cols">
    <div class="whf-panel"><h4>Skills</h4><div class="whf-skills">${skillRows}</div></div>
    <div class="whf-panel"><h4>Talents</h4>${shList(sheet.talents, "None.", "whf")}</div>
  </div>

  <div class="whf-panel"><h4>Weapons</h4>
    <table class="whf-table"><thead><tr><th>Weapon</th><th>Damage</th><th>Qualities</th></tr></thead><tbody>${weaponRows}</tbody></table>
    ${sheet.armor ? `<p class="whf-armor">Armour: ${shEsc(sheet.armor)}</p>` : ""}
  </div>

  <div class="whf-panel"><h4>Trappings</h4>${shList(sheet.trappings ?? sheet.gear, "Nothing of note.", "whf")}</div>
  ${sheet.notes ? `<p class="whf-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandWarhammerSheets(content: string) {
  return content.replace(/```warhammer-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderWarhammerSheetHtml(String(inner)))}\n\n`);
}

// ---- Savage Worlds sheet ----

const SW_ATTRS = ["agility", "smarts", "spirit", "strength", "vigor"];

/** Traits are die types, so values render as d4–d12 with an optional modifier. */
function swDie(value: unknown): string {
  if (value == null) return "—";
  const s = String(value).trim();
  return /^d/i.test(s) ? s.toLowerCase() : `d${s}`;
}

function renderSavageSheetHtml(rawInput: string): string {
  const { sheet, error } = sheetYaml(rawInput, "sw-sheet", "Savage Worlds");
  if (error || !sheet) return error!;
  const attrs = sheet.attributes || {};
  const skills = sheet.skills || {};

  const attrCells = SW_ATTRS.map((k) =>
    `<div class="sw-attr"><span>${shEsc(titleize(k))}</span><b>${shEsc(swDie(attrs[k]))}</b></div>`).join("");

  const skillRows = Object.keys(skills).length
    ? Object.entries(skills).sort(([a], [b]) => a.localeCompare(b))
        .map(([n, v]) => `<div class="sw-skill"><span>${shEsc(titleize(n))}</span><b>${shEsc(swDie(v))}</b></div>`).join("")
    : `<p class="sw-empty">No skills.</p>`;

  const wounds = shNum(sheet.wounds), fatigue = shNum(sheet.fatigue);
  const pips = (n: number, max: number, cls: string) =>
    Array.from({ length: max }, (_, i) => `<span class="sw-pip${i < n ? ` sw-pip-on ${cls}` : ""}"></span>`).join("");

  const weapons = Array.isArray(sheet.weapons) ? sheet.weapons : [];
  const weaponRows = weapons.length
    ? weapons.map((w: any) => `<tr><td>${shEsc(w?.name)}</td><td>${shEsc(w?.damage ?? "")}</td><td>${shEsc(w?.range ?? "—")}</td><td>${shEsc(w?.notes ?? "")}</td></tr>`).join("")
    : `<tr><td colspan="4" class="sw-empty">Unarmed.</td></tr>`;

  return `<section class="sw-sheet">
  <header class="sw-head">
    <div>
      <h3>${shEsc(sheet.name || "Unnamed Hero")}</h3>
      <p class="sw-sub">${shEsc(sheet.concept || "")}${sheet.rank ? ` · ${shEsc(sheet.rank)}` : ""}${sheet.ancestry ? ` · ${shEsc(sheet.ancestry)}` : ""}</p>
    </div>
    <div class="sw-bennies"><span>Bennies</span><b>${shNum(sheet.bennies)}</b></div>
  </header>

  <div class="sw-attrs">${attrCells}</div>

  <div class="sw-derived">
    <span>Pace <b>${shNum(sheet.pace) || 6}</b></span>
    <span>Parry <b>${shNum(sheet.parry)}</b></span>
    <span>Toughness <b>${shNum(sheet.toughness)}${sheet.armor_value ? ` (${shNum(sheet.armor_value)})` : ""}</b></span>
  </div>

  <div class="sw-status">
    <div class="sw-track"><span>Wounds</span><div class="sw-pips">${pips(wounds, 3, "sw-pip-wound")}</div></div>
    <div class="sw-track"><span>Fatigue</span><div class="sw-pips">${pips(fatigue, 2, "sw-pip-fatigue")}</div></div>
  </div>

  <div class="sw-panel"><h4>Skills</h4><div class="sw-skills">${skillRows}</div></div>

  <div class="sw-cols">
    <div class="sw-panel"><h4>Edges</h4>${shList(sheet.edges, "None.", "sw")}</div>
    <div class="sw-panel"><h4>Hindrances</h4>${shList(sheet.hindrances, "None.", "sw")}</div>
  </div>

  <div class="sw-panel"><h4>Weapons</h4>
    <table class="sw-table"><thead><tr><th>Weapon</th><th>Damage</th><th>Range</th><th>Notes</th></tr></thead><tbody>${weaponRows}</tbody></table>
    ${sheet.armor ? `<p class="sw-armor">Armour: ${shEsc(sheet.armor)}</p>` : ""}
  </div>

  ${sheet.powers ? `<div class="sw-panel"><h4>Powers</h4>${shList(sheet.powers, "None.", "sw")}
    <p class="sw-pp">Power Points: <b>${shNum(sheet.power_points)}</b></p></div>` : ""}
  <div class="sw-panel"><h4>Gear</h4>${shList(sheet.gear, "Nothing of note.", "sw")}</div>
  ${sheet.notes ? `<p class="sw-notes">${shEsc(sheet.notes)}</p>` : ""}
</section>`;
}

function expandSavageSheets(content: string) {
  return content.replace(/```savage-sheet\s*\n([\s\S]*?)```/g, (_m, inner) =>
    `\n\n${compactSheetHtml(renderSavageSheetHtml(String(inner)))}\n\n`);
}

// ══ Inventory block ═══════════════════════════════════════════════════════════

type InventoryItem = { name?: string; qty?: number | string; weight?: number | string; value?: string; notes?: string };

function renderInventoryHtml(inner: string): string {
  let data: Record<string, unknown>;
  try { data = yaml.parse(inner.trim()) || {}; } catch { return `<p class="sheet-error">inventory: invalid YAML</p>`; }
  const items: InventoryItem[] = Array.isArray(data.items) ? data.items as InventoryItem[] : [];
  const title = data.title ? escapeHtml(String(data.title)) : "Inventory";
  const hasCols = { qty: items.some(i => i.qty != null), weight: items.some(i => i.weight != null), value: items.some(i => i.value != null), notes: items.some(i => i.notes != null) };

  const rows = items.map(item => {
    const cells = [
      `<td>${escapeHtml(String(item.name || ""))}</td>`,
      hasCols.qty ? `<td class="inv-num">${escapeHtml(String(item.qty ?? ""))}</td>` : "",
      hasCols.weight ? `<td class="inv-num">${escapeHtml(String(item.weight ?? ""))}</td>` : "",
      hasCols.value ? `<td>${escapeHtml(String(item.value ?? ""))}</td>` : "",
      hasCols.notes ? `<td class="inv-notes">${escapeHtml(String(item.notes ?? ""))}</td>` : ""
    ].join("");
    return `<tr>${cells}</tr>`;
  }).join("");

  const headers = [
    `<th>Item</th>`,
    hasCols.qty ? `<th class="inv-num">Qty</th>` : "",
    hasCols.weight ? `<th class="inv-num">Weight</th>` : "",
    hasCols.value ? `<th>Value</th>` : "",
    hasCols.notes ? `<th>Notes</th>` : ""
  ].join("");

  return `<div class="inv-block"><h3>${title}</h3><table class="inv-table"><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function expandInventory(content: string) {
  return content.replace(/```inventory\s*\n([\s\S]*?)```/g, (_match, inner) => `\n\n${renderInventoryHtml(String(inner))}\n\n`);
}

// ══ Tracker block ═════════════════════════════════════════════════════════════

type TrackerResource = { name?: string; current?: number | string; max?: number | string; color?: string };

function renderTrackerHtml(inner: string): string {
  let data: Record<string, unknown>;
  try { data = yaml.parse(inner.trim()) || {}; } catch { return `<p class="sheet-error">tracker: invalid YAML</p>`; }
  const resources: TrackerResource[] = Array.isArray(data.resources) ? data.resources as TrackerResource[] : [];
  const title = data.title ? escapeHtml(String(data.title)) : "Resources";

  const rows = resources.map(r => {
    const cur = Number(r.current ?? 0);
    const max = Number(r.max ?? 1);
    const pct = Math.round(Math.max(0, Math.min(100, (cur / max) * 100)));
    const color = r.color ? escapeHtml(String(r.color)) : "var(--gold)";
    return `<div class="tracker-row"><span class="tracker-label">${escapeHtml(String(r.name || ""))}</span><div class="tracker-bar"><div class="tracker-fill" style="width:${pct}%;background:${color}"></div></div><span class="tracker-val">${cur}/${max}</span></div>`;
  }).join("");

  return `<div class="tracker-block"><h3>${title}</h3>${rows}</div>`;
}

function expandTrackers(content: string) {
  return content.replace(/```tracker\s*\n([\s\S]*?)```/g, (_match, inner) => `\n\n${renderTrackerHtml(String(inner))}\n\n`);
}

// ══ Traits block ══════════════════════════════════════════════════════════════

type TraitEntry = { name?: string; value?: string | number; description?: string; type?: string };

function renderTraitsHtml(inner: string): string {
  let data: Record<string, unknown>;
  try { data = yaml.parse(inner.trim()) || {}; } catch { return `<p class="sheet-error">traits: invalid YAML</p>`; }
  const items: TraitEntry[] = Array.isArray(data.traits) ? data.traits as TraitEntry[] : [];
  const title = data.title ? escapeHtml(String(data.title)) : "Traits & Abilities";

  const chips = items.map(t => {
    const name = escapeHtml(String(t.name || ""));
    const val = t.value != null ? `<span class="trait-val">${escapeHtml(String(t.value))}</span>` : "";
    const desc = t.description ? ` title="${escapeHtml(String(t.description))}"` : "";
    const cls = t.type ? ` trait-type-${escapeHtml(t.type)}` : "";
    return `<span class="trait-chip${cls}"${desc}>${name}${val}</span>`;
  }).join("");

  return `<div class="traits-block"><h3>${title}</h3><div class="traits-grid">${chips}</div></div>`;
}

function expandTraits(content: string) {
  return content.replace(/```traits\s*\n([\s\S]*?)```/g, (_match, inner) => `\n\n${renderTraitsHtml(String(inner))}\n\n`);
}

/** Expand `![[Page]]` or `:::include [[Page]]:::` embeds inline (one level). */
function expandIncludes(content: string, resolve?: IncludeResolver) {
  if (!resolve) return content;
  // Handle both ![[Page]] and :::include [[Page Name]]::: syntaxes.
  const expanded = content
    .replace(/!\[\[([^\]]+?)\]\]/g, (_match, inner) => {
      const target = String(inner).split("#")[0].split("|")[0].trim();
      const included = resolve(target);
      if (included == null) return `*(missing embed: ${target})*`;
      return `\n\n---\n\n${included}\n\n---\n\n`;
    })
    .replace(/:::include\s+\[\[([^\]]+?)\]\]\s*:::/g, (_match, inner) => {
      const target = String(inner).split("#")[0].split("|")[0].trim();
      const included = resolve(target);
      if (included == null) return `*(missing embed: ${target})*`;
      return `\n\n---\n\n${included}\n\n---\n\n`;
    });
  return expanded;
}

/**
 * Render campaign Markdown to sanitized HTML.
 * - `player`/`handout` modes strip `:::gm` secret blocks entirely.
 * - `gm` mode renders each secret block as a styled `.gm-block` section.
 * - `[[Wiki Links]]` become anchors via the optional resolver.
 * Output is always passed through DOMPurify, so untrusted page bodies cannot
 * inject script or event-handler attributes.
 */
export function renderMarkdown(
  content: string,
  mode: RenderMode,
  resolve?: WikiLinkResolver,
  resolveMedia?: MediaPathResolver,
  resolveInclude?: IncludeResolver,
  visibleGroups?: Set<string>
) {
  content = expandIncludes(content, resolveInclude);
  // Remove protected source before YAML/other transforms can introduce delimiters.
  if (mode !== "gm") content = stripGmBlocks(content, visibleGroups);
  content = expandGalleries(content, resolveMedia);
  content = expandTravellerSheets(content);
  content = expandYellowKingParisSheets(content);
  content = expandWoDSheets(content);
  content = expandDnDSheets(content);
  content = expandSwordChronicleSheets(content);
  content = expandAlienSheets(content);
  content = expandDragonbaneSheets(content);
  content = expandCoCSheets(content);
  content = expandPendragonSheets(content);
  content = expandFateSheets(content);
  content = expandMothershipSheets(content);
  content = expandDeltaGreenSheets(content);
  content = expandCyberpunkSheets(content);
  content = expandBladesSheets(content);
  content = expandCoriolisSheets(content);
  content = expandOsrSheets(content);
  content = expandWarhammerSheets(content);
  content = expandSavageSheets(content);
  content = expandInventory(content);
  content = expandTrackers(content);
  content = expandTraits(content);
  let html: string;
  if (mode !== "gm") {
    html = renderInline(stripGmBlocks(content, visibleGroups), resolve, resolveMedia);
  } else {
    // GM sees all :::gm blocks highlighted, and :::secret blocks with a group label
    let out = "";
    let last = 0;
    // Interleave :::gm and :::secret blocks
    const combined = [...content.matchAll(gmBlockSplitter), ...content.matchAll(secretBlockPattern)]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const match of combined) {
      const index = match.index ?? 0;
      out += renderInline(content.slice(last, index), resolve, resolveMedia);
      if (match[0].startsWith(":::gm")) {
        out += `<section class="gm-block"><strong>GM</strong>${renderInline(match[1], resolve, resolveMedia)}</section>`;
      } else {
        // :::secret group="..." — match[1] = group name, match[2] = content
        out += `<section class="secret-block"><strong class="secret-block-label">Secret: ${escapeHtml(match[1])}</strong>${renderInline(match[2], resolve, resolveMedia)}</section>`;
      }
      last = index + match[0].length;
    }
    out += renderInline(content.slice(last), resolve, resolveMedia);
    html = out;
  }
  return DOMPurify.sanitize(html, { ADD_ATTR: ["data-label", "data-missing", "data-target", "data-roll", "data-mod", "style", "target"] });
}
