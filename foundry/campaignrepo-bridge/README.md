# CampaignRepo Bridge for Foundry VTT

Pick scenes, actors, items, journals and roll tables from a CampaignRepo wiki and add or update them in your Foundry world.

## Install

1. In Foundry's setup screen, open **Add-on Modules** and choose **Install Module**.
2. Paste this into **Manifest URL** and install:

   ```text
   https://raw.githubusercontent.com/avorial/CampaignRepo/main/foundry/campaignrepo-bridge/module.json
   ```

3. Open your world and turn on **CampaignRepo Bridge** in **Manage Modules**.

Needs Foundry 13 or 14. Back up your world before the first import.

## Use

1. Open the Scenes, Actors, Items or Journal tab and press **CampaignRepo**.
2. The first time, enter the campaign's GitHub repository, for example `owner/my-campaign`.
3. Choose what to import, tick what you want from the list and press **Import**.

Each world remembers one campaign repository.

| In CampaignRepo | In Foundry |
| --- | --- |
| Maps | Scenes, with pins that open the matching journal |
| Characters, NPCs, creatures, vehicles | Actors |
| Items | Items |
| Any wiki page | A journal. `:::gm` and `:::secret` blocks go on a separate "GM Notes" page |
| Tables whose first column is a die, such as `d6` or `d66` | Roll tables |

Pictures are copied into the `campaignrepo` folder of Foundry's user data.

## What an import will not change

- **Actors you already have.** One with the same name is connected to its wiki page and gets a **Wiki** button on its sheet. Nothing else about it changes.
- **Stats.** They are filled in once: when the module creates an actor, or later if the actor it created is still completely blank. Other updates only refresh the name, picture and description, and only where you have not changed them.
- **Journals and roll tables edited in Foundry.** They are marked "Edited here" and replaced only if you tick them and confirm.
- **Pictures.** An update changes an actor's picture and its token image only where you have not chosen your own. Tokens already placed on a scene keep the image they have.
- **Your scenes.** Tokens, walls, lights, your own notes and any pin you dragged stay as they are.

Pages removed from the wiki are not deleted from Foundry.

## Good to know

- Stats are filled in for the Mongoose Traveller 2e system (`mgt2e`) from a page's `traveller-sheet` block, including one inside a `:::gm` block. Imported actors are closed to players, so hidden stats stay hidden. Everything else arrives with the game system's default stats.
- New weapons are given a likely skill (slug, energy, blade or bludgeon). Check it on the item.
- To replace stats an actor already has with the wiki's, delete the actor in Foundry and import it again.
- Hidden pages and GM Notes are closed to players in Foundry's interface. Treat that as keeping honest players honest, not as strong security. If the GitHub repository is public, players can also read it there.
- A private repository needs a GitHub access token with read-only access to its contents. It is kept in your browser, not in the world.

## For developers

The wiki renderer and styles are generated from the CampaignRepo app. After changing `lib/markdown.ts`, `app/globals.css` or this folder, run `npm run build:foundry`. Raise `version` in `module.json` so Foundry offers the update.
