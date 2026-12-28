import { MODULE_ID } from "./ids.mjs";
import { RepoSnapshot, parseRepo, pooled } from "./github.mjs";
import { buildCatalog } from "./catalog.mjs";
import { KINDS, compare } from "./compare.mjs";
import { Importer } from "./apply.mjs";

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

export class BridgeApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: MODULE_ID,
    classes: [MODULE_ID],
    window: { title: "CampaignRepo", icon: "fa-solid fa-book-atlas", resizable: true },
    position: { width: 640, height: 680 },
    actions: {
      connect: BridgeApp.#connect, setup: BridgeApp.#setup, refresh: BridgeApp.#load, home: BridgeApp.#home,
      kind: BridgeApp.#kind, all: BridgeApp.#all, none: BridgeApp.#none, run: BridgeApp.#run
    }
  };

  #view = "loading";
  #kindKey = null;
  #message = "";
  #picked = new Set();
  #withJournals = true;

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

  static async #run() {
    const rows = this.rows[this.#kindKey].filter((row) => this.#picked.has(row.id));
    if (!rows.length) return;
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
    try { this.report = await importer.run(rows, { withJournals: this.#withJournals, journalRows: this.rows.journals }); }
    catch (error) {
      console.error(`${MODULE_ID} |`, error);
      this.report = importer.report;
      this.report.problems.push(`The import stopped early: ${error.message}`);
    }
    this.#picked.clear();
    this.#compareAll();
    await this.#show("done");
  }

  /* ---------- drawing ---------- */

  async _renderHTML() {
    return { loading: () => this.#loadingHtml(), setup: () => this.#setupHtml(), home: () => this.#homeHtml(), list: () => this.#listHtml(), done: () => this.#doneHtml() }[this.#view]();
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const search = content.querySelector(".crb-search"), filter = content.querySelector(".crb-filter");
    const narrow = () => {
      const words = search.value.toLowerCase().trim();
      for (const row of content.querySelectorAll(".crb-row")) {
        row.hidden = !row.dataset.search.includes(words) || (filter.value === "changes" ? row.dataset.status === "current" : filter.value && row.dataset.type !== filter.value);
      }
      content.querySelector(".crb-empty").hidden = Boolean(content.querySelector(".crb-row:not([hidden])"));
    };
    if (search) {
      search.addEventListener("input", narrow);
      filter.addEventListener("change", narrow);
      narrow();
      content.querySelector(".crb-list").addEventListener("change", ({ target }) => {
        if (target.checked) this.#picked.add(target.value); else this.#picked.delete(target.value);
        this.#updateButton();
      });
      content.querySelector("[name=journals]")?.addEventListener("change", ({ target }) => { this.#withJournals = target.checked; });
      this.#updateButton();
    }
  }

  #updateButton() {
    const button = this.element.querySelector("[data-action=run]"), count = this.#picked.size;
    button.disabled = !count;
    button.textContent = count ? `Import ${count} selected` : "Import selected";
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
      <label>Access token <small>Only for private repositories. Kept in this browser, never shared with players.</small>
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
      ${warnings.length ? `<details class="crb-notes"><summary>${warnings.length} thing${warnings.length === 1 ? "" : "s"} to check in the wiki</summary><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>` : ""}</div>`;
  }

  #listHtml() {
    const kind = this.#kindKey, rows = [...this.rows[kind]].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
    const types = [...new Set(rows.map((row) => row.entry.type).filter(Boolean))].sort();
    const detail = (row) => {
      if (kind === "scenes") return `${row.entry.pins.length} pin${row.entry.pins.length === 1 ? "" : "s"}`;
      if (kind === "tables") return `${row.entry.formula}, ${row.entry.results.length} results`;
      const bits = [row.entry.type, row.entry.visible ? null : "GM only", row.entry.approved ? null : "not approved", row.entry.muted ? "muted in the wiki" : null];
      if (kind === "actors" && ["character", "npc"].includes(row.entry.type)) bits.push(row.entry.sheet ? "has stats" : "no stats in the wiki");
      if (["link", "unclear"].includes(row.status)) bits.push(`matches ${row.docs.map((d) => d.name).join(", ")}`);
      return bits.filter(Boolean).join(" · ");
    };
    return `<div class="crb-body crb-picker">
      <header><button type="button" class="crb-link" data-action="home"><i class="fa-solid fa-arrow-left"></i> Back</button><h2>${KINDS[kind].label}</h2></header>
      <div class="crb-tools"><input type="search" class="crb-search" placeholder="Search" aria-label="Search">
        <select class="crb-filter" aria-label="Show"><option value="changes">New and changed</option><option value="">Everything</option>${types.length > 1 ? types.map((t) => `<option value="${esc(t)}">Only: ${esc(t)}</option>`).join("") : ""}</select>
        <button type="button" data-action="all">Select all</button><button type="button" data-action="none">Clear</button></div>
      <div class="crb-list">${rows.map((row) => {
        const [label, hint] = STATUS[row.status];
        return `<label class="crb-row" data-status="${row.status}" data-type="${esc(row.entry.type)}" data-search="${esc(`${row.name} ${(row.entry.aliases ?? []).join(" ")}`.toLowerCase())}">
          <input type="checkbox" value="${row.id}" data-status="${row.status}" ${row.status === "current" ? "disabled" : ""} ${this.#picked.has(row.id) ? "checked" : ""}>
          <span><strong>${esc(row.name)}</strong><small>${esc(detail(row))}</small></span><em class="crb-${row.status}" data-tooltip="${esc(hint)}">${label}</em></label>`;
      }).join("")}<p class="crb-empty" hidden>Nothing to show here. Choose "Everything" to see items that are up to date.</p></div>
      <footer>${["scenes", "actors", "items"].includes(kind) ? `<label><input type="checkbox" name="journals" ${this.#withJournals ? "checked" : ""}> Also bring in the wiki pages they link to, as journals</label>` : "<span></span>"}
        <button type="button" class="crb-primary" data-action="run">Import selected</button></footer></div>`;
  }

  #doneHtml() {
    const { created, updated, linked, journals, problems, notes } = this.report;
    const lines = [[created, "added"], [updated, "updated"], [linked, "connected to the wiki, not changed"], [journals, "journal pages brought in or updated"]].filter(([n]) => n);
    const list = (title, items, css) => items.length ? `<details class="crb-notes ${css}" ${css ? "open" : ""}><summary>${items.length} ${title}</summary><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>` : "";
    return `<div class="crb-body"><h2>${problems.length ? "Finished, with problems" : "Import finished"}</h2>
      <ul class="crb-summary">${lines.map(([n, text]) => `<li><strong>${n}</strong> ${text}</li>`).join("") || "<li>Nothing was changed.</li>"}</ul>
      ${list(problems.length === 1 ? "problem" : "problems", problems, "crb-error")}${list(notes.length === 1 ? "note" : "notes", notes, "")}
      <button type="button" class="crb-primary" data-action="home">Import something else</button></div>`;
  }
}
