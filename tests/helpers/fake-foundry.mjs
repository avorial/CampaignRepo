import { readFileSync } from "node:fs";

// Every skill and speciality in the real mgt2e system.
const systemSkills = JSON.parse(readFileSync(new URL("./mgt2e-skills.json", import.meta.url), "utf8"));

// A small in-memory stand-in for the parts of Foundry's document API the module uses.
const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

function assign(target, changes) {
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split("."), last = keys.pop();
    const parent = keys.reduce((o, k) => o[k] ??= {}, target);
    const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (plain(value) && plain(parent[last])) assign(parent[last], value); else parent[last] = clone(value);
  }
}

class Collection extends Map {
  [Symbol.iterator]() { return this.values(); }
}

const EMBEDDED = { JournalEntryPage: "pages", Note: "notes", TableResult: "results", Level: "levels", Token: "tokens" };
let counter = 0;
const newId = () => `auto${String(++counter).padStart(12, "0")}`;

function embed(data) {
  if (!/^[a-zA-Z0-9]{16}$/.test(data._id)) throw new Error(`Bad document id ${data._id}`);
  const doc = { ...clone(data), id: data._id };
  // Foundry rewrites HTML when it saves; imitate that so tests notice if we rely on our own copy.
  if (doc.text?.content) doc.text.content = doc.text.content.replaceAll("<br>", "<br />").replaceAll("<hr>", "<hr />");
  return doc;
}

export function installFakeFoundry({ systemId = "mgt2e", actorTypes, itemTypes, levels = true } = {}) {
  const world = {}, uploads = new Map(), writes = [];
  const documentClass = (type, collection) => {
    world[collection] = new Collection();
    return class {
      static TYPES = type === "Actor" ? actorTypes ?? ["base", "traveller", "npc", "creature", "spacecraft", "package", "vehicle", "world", "swarm", "robot"] : itemTypes ?? ["base", "item", "weapon", "armour"];
      static schema = { fields: type === "Scene" && levels ? { levels: {} } : {} };
      static async create(data, { keepId } = {}) {
        const id = keepId ? data._id : newId();
        if (!/^[a-zA-Z0-9]{16}$/.test(id)) throw new Error(`Bad document id ${id}`);
        if (world[collection].has(id)) throw new Error(`Duplicate id ${id}`);
        if (data.folder && !world.folders.has(data.folder)) throw new Error(`Missing folder ${data.folder}`);
        const doc = new this();
        Object.assign(doc, clone(data), { id, uuid: `${type}.${id}`, flags: clone(data.flags) ?? {}, ownership: clone(data.ownership) ?? { default: 0 } });
        for (const key of Object.values(EMBEDDED)) {
          if (!data[key] && !["pages", "notes", "results"].includes(key)) continue;
          doc[key] = new Collection((data[key] ?? []).map((d) => embed({ _id: newId(), ...d })).map((d) => [d.id, d]));
        }
        if (data.items) doc.items = data.items.map((item) => ({ id: newId(), ...clone(item) }));
        world[collection].set(id, doc);
        writes.push(["create", type, data.name]);
        return doc;
      }
      async update(changes) { assign(this, changes); writes.push(["update", type, this.name, Object.keys(changes)]); return this; }
      async updateEmbeddedDocuments(kind, list) {
        if (kind === "Item") { for (const { _id, ...rest } of list) { const item = this.items.find((i) => i.id === _id); if (!item) throw new Error("Missing item"); assign(item, rest); } return; }
        for (const change of list) { const { _id, ...rest } = change, doc = this[EMBEDDED[kind]].get(_id); if (!doc) throw new Error("Missing embedded"); assign(doc, rest); if (doc.text?.content) Object.assign(doc, embed(doc)); }
      }
      async createEmbeddedDocuments(kind, list) { if (kind === "Item") { this.items = [...(this.items ?? []), ...clone(list).map((item) => ({ id: newId(), ...item }))]; return; } for (const d of list) { const doc = embed({ _id: newId(), ...d }); this[EMBEDDED[kind]].set(doc.id, doc); } }
      async deleteEmbeddedDocuments(kind, ids) { if (kind === "Item") { this.items = this.items.filter((item) => !ids.includes(item.id)); return; } for (const id of ids) this[EMBEDDED[kind]].delete(id); }
      async createThumbnail() { return { thumb: "data:image/webp;base64,AA" }; }
    };
  };
  const documents = {};
  for (const [type, collection] of Object.entries({ Folder: "folders", JournalEntry: "journal", Actor: "actors", Item: "items", Scene: "scenes", RollTable: "tables" })) {
    documents[type] = { implementation: documentClass(type, collection) };
  }
  const settings = { media: {} }, dirs = new Set(["worlds"]);
  const FilePicker = { implementation: {
    createDirectory: async (_source, dir) => { if (dirs.has(dir)) throw new Error("EEXIST"); dirs.add(dir); },
    browse: async (_source, folder) => ({ dirs: [...dirs].filter((d) => d.split("/").slice(0, -1).join("/") === folder), files: [...uploads.keys()].filter((p) => p.startsWith(folder)).map(encodeURI) }),
    upload: async (_source, folder, file) => { uploads.set(`${folder}/${file.name}`, file); return { path: `${folder}/${file.name}` }; }
  } };
  Object.assign(globalThis, {
    foundry: { documents, applications: { apps: { FilePicker } }, utils: { getRoute: (p) => `/${p}` } },
    game: { ...world, system: { id: systemId },
      settings: { get: (_m, key) => clone(settings[key]), set: async (_m, key, value) => { settings[key] = clone(value); } } },
    CONST: { DOCUMENT_OWNERSHIP_LEVELS: { INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 }, JOURNAL_ENTRY_PAGE_FORMATS: { HTML: 1 }, GRID_TYPES: { GRIDLESS: 0 } },
    CONFIG: { MGT2: {
      CHARACTERISTICS: Object.fromEntries(["STR", "DEX", "END", "INT", "EDU", "SOC", "PSI"].map((k) => [k, { value: k === "PSI" ? 0 : 7, current: k === "PSI" ? 0 : 7, show: k !== "PSI", default: false }])),
      getDefaultSkills: () => Object.fromEntries(Object.entries(systemSkills).map(([id, specs]) => [id, { default: "INT", ...(specs.length ? { specialities: Object.fromEntries(specs.map((spec) => [spec, {}])) } : {}) }]))
    } },
    Image: class { naturalWidth = 1000; naturalHeight = 800; set src(_v) { queueMicrotask(() => this.onload()); } }
  });
  return { ...world, uploads, writes, settings };
}

/** A repository held in memory, shaped like RepoSnapshot. */
export function memoryRepo(files, { repo = "gm/test-campaign", token = "", added = new Map() } = {}) {
  const entries = new Map(Object.entries(files));
  return {
    repo, token, commit: "c0ffee", files: new Map([...entries].map(([p, v]) => [p, `sha-${String(v).length}-${String(v).slice(0, 24)}`])),
    recentlyAdded: async () => added,
    commitFiles: async (changes) => { for (const [path, text] of changes) files[path] = text; return "newcommit"; },
    rawUrl: (p) => `https://raw.example/${p}`, text: async (p) => String(entries.get(p)), blob: async (p) => new Blob([entries.get(p)]),
    list: (folder, ext) => [...entries.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith(ext) && !p.slice(folder.length + 1).includes("/"))
  };
}
