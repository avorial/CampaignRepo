import { MODULE_ID } from "./ids.mjs";
import { BridgeApp } from "./app.mjs";

Hooks.once("init", () => {
  const hidden = { scope: "world", config: false };
  game.settings.register(MODULE_ID, "repo", { ...hidden, type: String, default: "" });
  game.settings.register(MODULE_ID, "branch", { ...hidden, type: String, default: "" });
  game.settings.register(MODULE_ID, "media", { ...hidden, type: Object, default: {} });
  // World settings are sent to every player, so the token stays in the GM's own browser.
  game.settings.register(MODULE_ID, "token", { scope: "client", config: false, type: String, default: "" });
  game.settings.registerMenu(MODULE_ID, "open", {
    name: "CampaignRepo", label: "Import or update", icon: "fa-solid fa-book-atlas", type: BridgeApp, restricted: true,
    hint: "Choose scenes, actors, items, journals and roll tables to bring in from your CampaignRepo wiki."
  });
});

for (const directory of ["SceneDirectory", "ActorDirectory", "ItemDirectory", "JournalDirectory"]) {
  Hooks.on(`render${directory}`, (_app, element) => {
    if (!game.user.isGM || element.querySelector(".crb-open")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "crb-open";
    button.innerHTML = '<i class="fa-solid fa-book-atlas"></i> CampaignRepo';
    button.addEventListener("click", () => BridgeApp.open());
    element.querySelector(".directory-header")?.append(button);
  });
}

/** The journal a linked or imported actor or item belongs to, if this user may read it. */
function wikiPage(doc) {
  const entry = game.journal.get(doc?.flags?.[MODULE_ID]?.entryId);
  return entry?.testUserPermission(game.user, "OBSERVER") ? entry : null;
}

// Older-style sheets and newer ApplicationV2 sheets announce their buttons differently.
for (const name of ["Actor", "Item"]) {
  Hooks.on(`get${name}SheetHeaderButtons`, (app, buttons) => {
    const entry = wikiPage(app.document);
    if (entry) buttons.unshift({ label: "Wiki", class: "crb-wiki", icon: "fas fa-book-atlas", onclick: () => entry.sheet.render(true) });
  });
}
Hooks.on("getHeaderControlsDocumentSheetV2", (app, controls) => {
  const entry = wikiPage(app.document);
  if (entry) controls.push({ label: "Wiki", icon: "fa-solid fa-book-atlas", action: "crbWiki", onClick: () => entry.sheet.render(true) });
});
