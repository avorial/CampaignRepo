import { MODULE_ID } from "./ids.mjs";
import { RepoSnapshot, parseRepo, pooled } from "./github.mjs";
import { buildCatalog } from "./catalog.mjs";
import { KINDS, compare, staleSceneTokens } from "./compare.mjs";
import { Importer } from "./apply.mjs";
import { ownPlans } from "./own.mjs";
import { markSent, sendRows, sendToWiki } from "./send.mjs";
import { isBlank } from "./traveller.mjs";

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);
const STATUS = {
  new: ["New", "Not in this world yet"],
  update: ["Update", "Changed in CampaignRepo since you imported it"],
  edited: ["Edited here", "Changed in CampaignRepo and by hand in Foundry. Importing replaces your Foundry edits."],
  link: ["Already here", "You have one with this name. Importing connects it to the wiki and changes nothing on it."],
  unclear: ["Similar name", "Something here has the same or a similar name. Importing adds a separate copy."],
  current: ["Up to date", "Nothing to import"]
};
const ORDER = ["new", "update", "edited", "link", "unclear", "current"];
const AGE = { today: 0, week: 1 };
const SORTS = {
  status: ["What needs doing", (row) => ORDER.indexOf(row.status)],
  newest: ["Newest in the wiki", (row) => AGE[row.entry.added] ?? 2],
  name: ["Name", () => 0],
  type: ["Type", (row) => row.entry.type ?? ""]
};
const FILTERS = {
  changes: ["New and changed", (row) => row.status !== "current"],
  new: ["New", (row) => ["new", "unclear"].includes(row.status)],
  changed: ["Changed", (row) => ["update", "edited"].includes(row.status)],
  week: ["Added to the wiki this week", (row) => Boolean(row.entry.added)],
  "": ["Everything", () => true]
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class BridgeApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: MODULE_ID,
    classes: [MODULE_ID],
    window: { title: "CampaignRepo", icon: "fa-solid fa-book-atlas", resizable: true },
    position: { width: 640, height: 680 },
    actions: {
      connect: BridgeApp.#connect, setup: BridgeApp.#setup, refresh: BridgeApp.#load, home: BridgeApp.#home,
      kind: BridgeApp.#kind, all: BridgeApp.#all, none: BridgeApp.#none, run: BridgeApp.#run,
      send: BridgeApp.#openSend, sendRun: BridgeApp.#send
    }
  };

  #view = "loading";
  #kindKey = null;
  #message = "";
  #picked = new Set();
  #withJournals = true;
  #replaceStats = false;
  #replaceOwn = false;
  #sceneTokens = false;
  #sort = "status";
  #filter = "changes";
  #search = "";
  #sent = null;
  #thumbs = new Map();

  static open() {
    if (!game.user.isGM) return;
    const app = foundry.applications.instances.get(MODULE_ID) ?? new BridgeApp();
    app.render({ force: true });
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    // Not awaited: Foundry finishes this render before it starts another, so waiting here would hang.
    if (game.settings.get(MODULE_ID, "repo")) void this.#fetchCatalog();
    else void this.#show("setup");
  }

  #show(view, message = "") {
    this.#view = view;
    this.#message = message;
    return this.render();
  }

  #progress(text) {
    this.#message = text;
    const line = this.element?.querySelector(".crb-progress");
    if (line) line.textContent = text;
  }

  async #fetchCatalog() {
    await this.#show("loading", "Reading the wiki from GitHub...");
    try {
      const wiki = await import("./vendor/renderer.mjs");
      this.snapshot = await RepoSnapshot.open({
        repo: game.settings.get(MODULE_ID, "repo"), branch: game.settings.get(MODULE_ID, "branch"), token: game.settings.get(MODULE_ID, "token")
      });
      this.catalog = await buildCatalog(this.snapshot, wiki, async (paths) => {
        let done = 0;
        const texts = await pooled(paths, 12, async (path) => {
          const text = await this.snapshot.text(path);
          this.#progress(`Reading page ${++done} of ${paths.length}`);
          return text;
        });
        return new Map(paths.map((path, i) => [path, texts[i]]));
      });
      this.#compareAll();
      await this.#show("home");
    } catch (error) {
      console.error(`${MODULE_ID} |`, error);
      await this.#show("setup", error.message);
    }
  }

  #compareAll() {
    this.rows = Object.fromEntries(Object.entries(KINDS).map(([kind, { collection }]) => [kind, compare(kind, this.catalog[kind], game[collection])]));
  }

  /* ---------- actions ---------- */

  static async #connect() {
    const field = (name) => this.element.querySelector(`[name="${name}"]`).value.trim();
    const parsed = parseRepo(field("repo"));
    if (!parsed) return this.#show("setup", "Enter a repository as owner/name, or paste its GitHub address.");
    await game.settings.set(MODULE_ID, "repo", parsed.repo);
    await game.settings.set(MODULE_ID, "branch", parsed.branch || field("branch"));
    await game.settings.set(MODULE_ID, "token", field("token"));
    await this.#fetchCatalog();
  }

  static #setup() { return this.#show("setup"); }
  static #load() { return this.#fetchCatalog(); }
  static #home() { this.#compareAll(); return this.#show("home"); }

  static #kind(_event, target) {
    this.#kindKey = target.dataset.kind;
    this.#picked.clear();
    // Overwriting is chosen each time, never left on from last time.
    Object.assign(this, { rowsToSend: null });
    this.#replaceStats = this.#replaceOwn = this.#sceneTokens = false;
    this.#filter = "changes";
    this.#search = "";
    return this.#show("list");
  }

  static #all() { this.#tick(true); }
  static #none() { this.#tick(false); }

  /** "Select all" covers only rows that are showing, and never ones that would replace edits or add a copy. */
  #tick(on) {
    for (const box of this.element.querySelectorAll(".crb-row:not([hidden]) input[type=checkbox]:not(:disabled)")) {
      if (on && ["edited", "unclear"].includes(box.dataset.status)) continue;
      box.checked = on;
      if (on) this.#picked.add(box.value); else this.#picked.delete(box.value);
    }
    this.#updateButton();
  }

  /** Actors this module made, whose stats the wiki could overwrite. */
  #canReplace(row) {
    return this.#kindKey === "actors" && Boolean(row.docs[0]?.flags?.[MODULE_ID]?.slug) && Boolean(row.entry.sheet || row.entry.ship) && row.status !== "unclear";
  }

  /** Actors made by hand that would change, with what would happen to each. */
  #own(row) { return this.#replaceOwn && this.#kindKey === "actors" ? ownPlans(row) : []; }

  #canRetoken(row) {
    return this.#kindKey === "actors" && row.docs.length === 1 && staleSceneTokens(game.scenes, row.docs[0], this.catalog.repo).length > 0;
  }

  #selectable(row) {
    return row.status !== "current" || (this.#replaceStats && this.#canReplace(row)) || this.#own(row).length > 0 || (this.#sceneTokens && this.#canRetoken(row));
  }

  static async #run() {
    const rows = this.rows[this.#kindKey].filter((row) => this.#picked.has(row.id) && this.#selectable(row));
    if (!rows.length) return;
    const losing = this.#replaceStats ? rows.filter((row) => this.#canReplace(row) && !isBlank(row.docs[0], CONFIG.MGT2?.CHARACTERISTICS ?? {})) : [];
    if (losing.length) {
      const sure = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Replace these stats?" }, rejectClose: false,
        content: `<p>These get the wiki's stats. Skill changes, damage and edits to wiki gear made in Foundry are lost. Items you added yourself stay.</p><ul>${losing.map((row) => `<li>${esc(row.docs[0].name)}</li>`).join("")}</ul>`
      });
      if (!sure) return;
    }
    const own = rows.flatMap((row) => this.#own(row));
    if (own.length) {
      const line = ({ doc, plan }) => `<li><strong>${esc(doc.name)}</strong>: ${esc(plan.changes.join("; "))}${plan.kept.length ? `<br><small>Not on the wiki, so kept: ${esc(plan.kept.join(", "))}</small>` : ""}</li>`;
      const sure = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Change actors you made?" }, rejectClose: false,
        content: `<p>You made these in Foundry. They will be changed to match the wiki, and this cannot be undone from here. Crew roles, assignments and pictures stay.</p><ul>${own.map(line).join("")}</ul>`
      });
      if (!sure) return;
    }
    const edited = rows.filter((row) => row.status === "edited");
    if (edited.length) {
      const sure = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Replace your edits?" }, rejectClose: false,
        content: `<p>These were changed by hand in Foundry. Importing replaces those changes:</p><ul>${edited.map((row) => `<li>${esc(row.name)}</li>`).join("")}</ul>`
      });
      if (!sure) return;
    }
    await this.#show("loading", "Starting...");
    const importer = new Importer(this.catalog, this.snapshot, { onProgress: (text) => this.#progress(text) });
    try { this.report = await importer.run(rows, { withJournals: this.#withJournals, journalRows: this.rows.journals, replaceStats: this.#replaceStats, replaceOwn: this.#replaceOwn, sceneTokens: this.#sceneTokens }); }
    catch (error) {
      console.error(`${MODULE_ID} |`, error);
      this.report = importer.report;
      this.report.problems.push(`The import stopped early: ${error.message}`);
    }
    this.#picked.clear();
    this.#compareAll();
    await this.#show("done");
  }

  static #openSend() {
    this.#picked.clear();
    this.#sent = null;
    this.rowsToSend = sendRows(game.actors, this.catalog);
    return this.#show("send");
  }

  static async #send() {
    const rows = this.rowsToSend.filter((row) => this.#picked.has(row.id));
    if (!rows.length) return;
    const line = (row) => `<li><strong>${esc(row.entry.name)}</strong>: ${esc(row.changes.join("; "))}${row.publicPage ? " <em>(players can see this page)</em>" : ""}</li>`;
    const sure = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Send to the wiki?" }, rejectClose: false,
      content: `<p>This saves to <strong>${esc(this.catalog.repo)}</strong> on GitHub. If that repository is public, anyone can read it there, including GM-only stats.</p><ul>${rows.map(line).join("")}</ul>`
    });
    if (!sure) return;
    await this.#show("loading", "Starting...");
    try {
      const wiki = await import("./vendor/renderer.mjs"), before = this.catalog;
      const { names } = await sendToWiki(rows, { snapshot: this.snapshot, wiki, branch: game.settings.get(MODULE_ID, "branch"), onProgress: (text) => this.#progress(text) });
      this.#sent = names;
      await this.#fetchCatalog();
      if (this.catalog !== before) { await markSent(rows, before, this.catalog); this.#compareAll(); }
      this.#picked.clear();
      // The send worked even if reading the wiki again did not.
      await this.#show("sent");
    } catch (error) {
      console.error(`${MODULE_ID} |`, error);
      await this.#show("send", error.message);
    }
  }

  /* ---------- drawing ---------- */

  async _renderHTML() {
    return { loading: () => this.#loadingHtml(), setup: () => this.#setupHtml(), home: () => this.#homeHtml(), list: () => this.#listHtml(), done: () => this.#doneHtml(), send: () => this.#sendHtml(), sent: () => this.#sentHtml() }[this.#view]();
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const search = content.querySelector(".crb-search"), filter = content.querySelector(".crb-filter"), list = content.querySelector(".crb-list");
    list?.addEventListener("change", ({ target }) => {
      if (target.checked) this.#picked.add(target.value); else this.#picked.delete(target.value);
      this.#updateButton();
    });
    if (search) {
      const rows = new Map(this.rows[this.#kindKey].map((row) => [row.id, row]));
      const narrow = () => {
        const words = search.value.toLowerCase().trim(), type = /^type:(.*)$/.exec(filter.value)?.[1];
        for (const line of content.querySelectorAll(".crb-row")) {
          const row = rows.get(line.dataset.id);
          line.hidden = !line.dataset.search.includes(words) || !(type !== undefined ? row.entry.type === type : (FILTERS[filter.value] ?? FILTERS[""])[1](row));
        }
        content.querySelector(".crb-empty").hidden = Boolean(content.querySelector(".crb-row:not([hidden])"));
      };
      search.addEventListener("input", () => { this.#search = search.value; narrow(); });
      filter.addEventListener("change", () => { this.#filter = filter.value; narrow(); });
      narrow();
      content.querySelector(".crb-sort").addEventListener("change", ({ target }) => { this.#sort = target.value; void this.#show("list"); });
      content.querySelector("[name=journals]")?.addEventListener("change", ({ target }) => { this.#withJournals = target.checked; });
      // These options also apply to actors that are otherwise up to date, so show those too.
      const option = (name, set) => content.querySelector(`[name=${name}]`)?.addEventListener("change", ({ target }) => {
        set(target.checked);
        if (target.checked && this.#filter === "changes") this.#filter = "";
        void this.#show("list");
      });
      option("replace", (on) => { this.#replaceStats = on; });
      option("own", (on) => { this.#replaceOwn = on; });
      option("tokens", (on) => { this.#sceneTokens = on; });
      this.#loadThumbs(content);
    }
    if (list) this.#updateButton();
  }

  #updateButton() {
    const button = this.element.querySelector("[data-action=run], [data-action=sendRun]"), sending = button.dataset.action === "sendRun";
    const count = sending ? this.#picked.size : this.rows[this.#kindKey].filter((row) => this.#picked.has(row.id) && this.#selectable(row)).length;
    const word = sending ? "Send" : "Import";
    button.disabled = !count;
    button.textContent = count ? `${word} ${count} selected` : `${word} selected`;
  }

  /** Pictures load as they scroll into view. Private ones have to be fetched with the token. */
  #loadThumbs(content) {
    const load = async (img) => {
      const path = img.dataset.path;
      img.addEventListener("error", () => { img.style.visibility = "hidden"; }, { once: true });
      if (!this.snapshot.token) { img.src = this.snapshot.rawUrl(path); return; }
      if (!this.#thumbs.has(path)) this.#thumbs.set(path, this.snapshot.blob(path).then((blob) => URL.createObjectURL(blob)));
      try { img.src = await this.#thumbs.get(path); } catch { this.#thumbs.delete(path); img.style.visibility = "hidden"; }
    };
    const watcher = new IntersectionObserver((seen) => {
      for (const { isIntersecting, target } of seen) if (isIntersecting) { watcher.unobserve(target); void load(target); }
    }, { root: content.querySelector(".crb-list"), rootMargin: "200px" });
    for (const img of content.querySelectorAll("img[data-path]")) watcher.observe(img);
  }

  #loadingHtml() {
    return `<div class="crb-center"><i class="fa-solid fa-spinner fa-spin"></i><p class="crb-progress">${esc(this.#message)}</p></div>`;
  }

  #setupHtml() {
    const value = (key) => esc(game.settings.get(MODULE_ID, key));
    return `<div class="crb-body">
      <h2>Which campaign is this world for?</h2>
      ${this.#message ? `<p class="crb-error" role="alert">${esc(this.#message)}</p>` : ""}
      <label>GitHub repository<input type="text" name="repo" value="${value("repo")}" placeholder="owner/campaign-name"></label>
      <label>Branch <small>Leave empty for the default</small><input type="text" name="branch" value="${value("branch")}"></label>
      <label>Access token <small>Needed for a private repository, or to send stats to the wiki. Kept in this browser, never shared with players.</small>
        <input type="password" name="token" value="${value("token")}" autocomplete="off"></label>
      <button type="button" class="crb-primary" data-action="connect">Connect</button></div>`;
  }

  #homeHtml() {
    const cards = Object.entries(KINDS).map(([kind, { label, icon, blurb }]) => {
      const count = (status) => this.rows[kind].filter((row) => row.status === status).length;
      const bits = [[count("new"), "new"], [count("update") + count("edited"), "changed"], [count("link"), "already here"]].filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
      const total = this.rows[kind].length;
      return `<button type="button" class="crb-card" data-action="kind" data-kind="${kind}" ${total ? "" : "disabled"}>
        <i class="fa-solid ${icon}"></i><span><strong>${label}</strong><small>${blurb}</small></span>
        <em>${total ? bits.join(", ") || "Up to date" : "None in the wiki"}</em></button>`;
    }).join("");
    const { warnings } = this.catalog;
    return `<div class="crb-body">
      <h2>What would you like to import or update?</h2>
      <p class="crb-source">From <strong>${esc(this.catalog.name)}</strong> (${esc(this.catalog.repo)})
        <button type="button" class="crb-link" data-action="refresh">Check again</button>
        <button type="button" class="crb-link" data-action="setup">Change campaign</button></p>
      <div class="crb-cards">${cards}</div>
      ${game.system.id === "mgt2e" ? `<h2>Or send something back?</h2><div class="crb-cards"><button type="button" class="crb-card" data-action="send">
        <i class="fa-solid fa-cloud-arrow-up"></i><span><strong>Send stats to the wiki</strong><small>Characters, NPCs and ships, as they are in Foundry now</small></span><em></em></button></div>` : ""}
      ${warnings.length ? `<details class="crb-notes"><summary>${warnings.length} thing${warnings.length === 1 ? "" : "s"} to check in the wiki</summary><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>` : ""}</div>`;
  }

  #listHtml() {
    const kind = this.#kindKey, order = SORTS[this.#sort][1];
    const rows = [...this.rows[kind]].sort((a, b) => { const [x, y] = [order(a), order(b)]; return (x < y ? -1 : x > y ? 1 : 0) || a.name.localeCompare(b.name); });
    const types = [...new Set(rows.map((row) => row.entry.type).filter(Boolean))].sort();
    const detail = (row) => {
      const since = { today: "added to the wiki today", week: "added to the wiki this week" }[row.entry.added], what = row.changes?.join(", ");
      if (kind === "scenes") return [what, plural(row.entry.pins.length, "pin"), since].filter(Boolean).join(" · ");
      if (kind === "tables") return [`${row.entry.formula}, ${plural(row.entry.results.length, "result")}`, since].filter(Boolean).join(" · ");
      const bits = [what, since, row.entry.type, row.entry.visible ? null : "GM only", row.entry.approved ? null : "not approved", row.entry.muted ? "muted in the wiki" : null];
      if (kind === "actors" && ["character", "npc"].includes(row.entry.type)) bits.push(row.entry.sheet ? "has stats" : "no stats in the wiki");
      if (kind === "actors" && row.entry.ship) bits.push("has ship stats");
      if (["link", "unclear"].includes(row.status)) bits.push(`matches ${row.docs.map((d) => d.name).join(", ")}`);
      return bits.filter(Boolean).join(" · ");
    };
    const short = (changes) => changes.length > 4 ? `${changes.slice(0, 4).join("; ")} and ${changes.length - 4} more` : changes.join("; ");
    const options = (all, chosen) => all.map(([value, label]) => `<option value="${esc(value)}" ${value === chosen ? "selected" : ""}>${esc(label)}</option>`).join("");
    const filters = [...Object.entries(FILTERS).map(([key, [label]]) => [key, label]), ...(types.length > 1 ? types.map((t) => [`type:${t}`, `Only: ${t}`]) : [])];
    const sorts = Object.entries(SORTS).filter(([key]) => key !== "type" || types.length > 1).map(([key, [label]]) => [key, `Sort: ${label}`]);
    const pictures = ["actors", "items"].includes(kind);
    const check = (name, on, label, hint = "") => `<label data-tooltip="${esc(hint)}"><input type="checkbox" name="${name}" ${on ? "checked" : ""}> ${label}</label>`;
    return `<div class="crb-body crb-picker">
      <header><button type="button" class="crb-link" data-action="home"><i class="fa-solid fa-arrow-left"></i> Back</button><h2>${KINDS[kind].label}</h2></header>
      <div class="crb-tools"><input type="search" class="crb-search" placeholder="Search" aria-label="Search" value="${esc(this.#search)}">
        <select class="crb-filter" aria-label="Show">${options(filters, this.#filter)}</select>
        <select class="crb-sort" aria-label="Sort">${options(sorts, this.#sort)}</select>
        <button type="button" data-action="all">Select all</button><button type="button" data-action="none">Clear</button></div>
      <div class="crb-list">${rows.map((row) => {
        const own = this.#own(row).flatMap(({ plan }) => plan.changes);
        const [label, hint] = own.length ? ["Stats differ", "Yours will be changed to match the wiki. You are shown every change first."] : STATUS[row.status];
        return `<label class="crb-row${pictures ? " crb-pictured" : ""}" data-id="${row.id}" data-search="${esc(`${row.name} ${(row.entry.aliases ?? []).join(" ")}`.toLowerCase())}">
          <input type="checkbox" value="${row.id}" data-status="${row.status}" ${this.#selectable(row) ? "" : "disabled"} ${this.#picked.has(row.id) ? "checked" : ""}>
          ${!pictures ? "" : row.entry.portrait ? `<img class="crb-thumb" alt="" data-path="${esc(row.entry.portrait)}">` : `<span class="crb-thumb"></span>`}
          <span><strong>${esc(row.name)}</strong><small>${esc(own.length ? `Would change: ${short(own)}` : detail(row))}</small></span><em class="crb-${own.length ? "update" : row.status}" data-tooltip="${esc(hint)}">${label}</em></label>`;
      }).join("")}<p class="crb-empty" hidden>Nothing to show here. Choose "Everything" to see items that are up to date.</p></div>
      <footer><div class="crb-options">${["scenes", "actors", "items"].includes(kind) ? check("journals", this.#withJournals, "Also bring in the wiki pages they link to, as journals") : ""}
        ${kind === "actors" && game.system.id === "mgt2e" ? check("replace", this.#replaceStats, "Replace their stats with the wiki's", "Only for actors this window made. You are asked before anything is replaced.") : ""}
        ${kind === "actors" && game.system.id === "mgt2e" ? check("own", this.#replaceOwn, "Replace stats on actors I made myself", "Changes only what the wiki states. Crew roles, assignments and pictures stay. You are shown every change first.") : ""}
        ${kind === "actors" ? check("tokens", this.#sceneTokens, "Also update their tokens on scenes", "Changes tokens showing an old wiki picture or none. Images you picked yourself stay.") : ""}</div>
        <button type="button" class="crb-primary" data-action="run">Import selected</button></footer></div>`;
  }

  #sendHtml() {
    const rows = this.rowsToSend, token = game.settings.get(MODULE_ID, "token");
    const shown = (row) => row.changes.length > 6 ? `${row.changes.slice(0, 6).join(", ")} and ${row.changes.length - 6} more` : row.changes.join(", ");
    return `<div class="crb-body crb-picker">
      <header><button type="button" class="crb-link" data-action="home"><i class="fa-solid fa-arrow-left"></i> Back</button><h2>Send stats to the wiki</h2></header>
      ${this.#message ? `<p class="crb-error" role="alert">${esc(this.#message)}</p>` : ""}
      ${token ? "" : `<p class="crb-error">Sending needs a GitHub access token that can write to ${esc(this.catalog.repo)}. <button type="button" class="crb-link" data-action="setup">Add one</button></p>`}
      <div class="crb-list">${rows.map((row) => `<label class="crb-row">
          <input type="checkbox" value="${row.id}" ${token && row.changes.length ? "" : "disabled"} ${this.#picked.has(row.id) ? "checked" : ""}>
          <span><strong>${esc(row.name)}</strong><small>${esc(row.changes.length ? shown(row) : "The wiki already has these stats")}</small></span>
          <em class="${row.changes.length ? "crb-update" : ""}">${!row.changes.length ? "Same" : row.publicPage ? "Players can see" : "GM only"}</em></label>`).join("")
        || `<p class="crb-empty">No actors here belong to a wiki page yet. Import them first, or choose the ones marked "Already here" under Actors to connect them.</p>`}</div>
      <footer><span></span><button type="button" class="crb-primary" data-action="sendRun">Send selected</button></footer></div>`;
  }

  #sentHtml() {
    return `<div class="crb-body"><h2>Sent to the wiki</h2><ul class="crb-summary">${this.#sent.map((name) => `<li>${esc(name)}</li>`).join("")}</ul>
      <p>In CampaignRepo, choose <strong>Refresh repo</strong> to see it there.</p>
      <button type="button" class="crb-primary" data-action="home">Done</button></div>`;
  }

  #doneHtml() {
    const { created, updated, linked, journals, problems, notes } = this.report;
    const lines = [[created, "added"], [updated, "updated"], [linked, "connected to the wiki, not changed"], [journals, `journal page${journals === 1 ? "" : "s"} brought in or updated`]].filter(([n]) => n);
    const list = (title, items, css) => items.length ? `<details class="crb-notes ${css}" ${css ? "open" : ""}><summary>${items.length} ${title}</summary><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>` : "";
    return `<div class="crb-body"><h2>${problems.length ? "Finished, with problems" : "Import finished"}</h2>
      <ul class="crb-summary">${lines.map(([n, text]) => `<li><strong>${n}</strong> ${text}</li>`).join("") || "<li>Nothing was changed.</li>"}</ul>
      ${list(problems.length === 1 ? "problem" : "problems", problems, "crb-error")}${list(notes.length === 1 ? "note" : "notes", notes, "")}
      <button type="button" class="crb-primary" data-action="home">Import something else</button></div>`;
  }
}
