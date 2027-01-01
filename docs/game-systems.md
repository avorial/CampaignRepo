# Game systems

You can do a lot without writing code, but you can't add a complete game system that way. A character sheet with its own layout needs a code change, and so does a new name in the game system list.

There are two levels:

- Level 1: your own categories, fields, formulas, templates and look. No code.
- Level 2: a built-in system with its own sheet. A change to this repository.

## Level 1: no code

Create a campaign and choose the `Custom` game system. Paths below are inside the campaign folder.

| You want | Where you set it in the app | Stored in |
|---|---|---|
| Your own page types (categories) | Settings tab, Categories | `wiki/campaign.yaml` |
| Your own fields (category properties) | GM Admin, Category properties | `wiki/campaign.yaml` |
| Simple calculations (formula properties) | GM Admin, Category properties | `wiki/campaign.yaml` |
| Starter pages (templates) | Templates tab, Template Creator | `wiki/templates/<system>/` |
| Gear, resource bars, traits | `inventory`, `tracker` and `traits` blocks in a page | The page itself |
| Your own look (theme) | Settings tab, Theme | `wiki/campaign.yaml` |

The values you type into a category property are stored in each page's frontmatter, under `customProps`.

A template's first `#` heading is replaced with the new page's name.

### Example: a character with two attributes and a formula

1. On the dashboard, create a campaign. Pick `Custom` as the game system. A local folder campaign needs no GitHub account.
2. Open **GM Admin** and find **Category properties**. Keep the category `character`.
3. Add a field `STR` of type Number, then a field `DEX` of type Number.
4. Add a field `Total` of type Formula, with the formula `{STR} + {DEX}`.
5. Back in the campaign, open the **Pages** tab and create a page in the Characters category. It opens in reading view. Choose **Edit page**.
6. Under **Custom fields**, enter 3 for `STR` and 2 for `DEX`. `Total` shows 5.
7. Save the page.

The field definitions now sit in `wiki/campaign.yaml`:

```yaml
categoryProperties:
  character:
    - name: STR
      type: number
    - name: DEX
      type: number
    - name: Total
      type: formula
      formula: "{STR} + {DEX}"
```

The page's frontmatter holds `STR` and `DEX` under `customProps`. `Total` is not saved: the editor works it out each time.

The GM Admin screen offers a fixed list of categories: `character`, `npc`, `location`, `faction`, `item`, `lore`, `event`, `session`, `quest` and `creature`. For any other category, including one you made yourself, add the entry to `wiki/campaign.yaml` by hand under the category's id.

### Property types

The types are `text`, `textarea`, `number`, `select`, `choice`, `checkbox`, `date`, `counter`, `link` and `formula`. The list is defined in the [category properties route](<../app/api/campaigns/[id]/category-properties/route.ts>). `select` is a dropdown, `choice` is a row of buttons, and `counter` is a current and maximum pair.

### Formula properties

A formula names other properties in braces, such as `{STR} + {DEX}` or `({Level} * 2) + {Bonus}`. It can be up to 240 characters long.

It supports numbers, `+ - * / %` and brackets. `%` is the remainder after division. The result is rounded to two decimals.

What each property contributes:

| Property value | Counts as |
|---|---|
| A number, or text that reads as a number | That number |
| A counter | Its current value |
| A ticked checkbox | 1 |
| Empty, misspelled or not a number | 0 |
| Another formula | 0, because formula results aren't saved |

Limits:

- There are no functions such as `ceil` or `floor`. A formula that uses one shows nothing.
- Dividing by zero shows nothing.
- Put spaces around operators. `{A}-{B}` shows nothing when `B` is negative; `{A} - {B}` works.
- The result shows only in the page editor, to an owner or GM. Players and readers don't see it.
- You can't use a formula inside page text.

The evaluation is `evaluateCustomFormula` in the [page editor](<../app/campaigns/[id]/pages/[slug]/page-editor.tsx>).

### Blocks

A block is a fenced code block holding YAML. It renders as a widget in the page.

````markdown
```inventory
title: Pack
items:
  - name: Rope
    qty: 1
    weight: 2
    value: "5 gp"
    notes: 15 m
```

```tracker
title: Resources
resources:
  - name: Hit Points
    current: 7
    max: 10
    color: "#e74c3c"
```

```traits
title: Traits
traits:
  - name: Brave
    value: 2
    description: Shown as a tooltip
```
````

The sheet blocks in the table at the end of this page work in any campaign, `Custom` included, because the renderer doesn't check the game system. If an existing sheet is close to what you need, you can use it. There is also a `traveller-ship` block for ships.

## Level 2: code

A new built-in system touches these places.

| Place | Needed for | Does the compiler remind you? |
|---|---|---|
| `GameType` in [lib/types.ts](../lib/types.ts) | The name | Start here |
| `gameTypeGroups` in [lib/templates.ts](../lib/templates.ts) | The picker and validation | No |
| `gamePackCategory` in [lib/game-pack-branding.ts](../lib/game-pack-branding.ts) | Genre and theme | Yes |
| `gamePackLogos` in the same file | A logo (optional) | No |
| `FAMILY_BY_GAME` in [lib/demo-research.ts](../lib/demo-research.ts) | Demo style | Yes |
| `DEMO_KITS` in [lib/demo-data.ts](../lib/demo-data.ts) | Demo campaign. Give the kit its `sheet` too: `tests/system-sheets-3.test.ts` fails without it | Yes, for the kit but not its `sheet` |
| [scripts/build-packs.mjs](../scripts/build-packs.mjs), then run it | Starter templates; without them the system gets Custom's | No |
| A `render...` and `expand...` pair in [lib/markdown.ts](../lib/markdown.ts), and a call in `renderMarkdown` | A character sheet | No |
| [app/globals.css](../app/globals.css) | Sheet styles | No |
| Insert and print buttons in the [page editor](<../app/campaigns/[id]/pages/[slug]/page-editor.tsx>) | A button that inserts the sheet, and printing it (optional) | No |
| `tests/system-sheets*.test.ts` | A render test | No |
| The table below | Documentation; `tests/docs-game-systems.test.ts` fails without it | No |

A system without a sheet of its own can skip the rows for the renderer, the styles, the buttons and the render test. Its demo kit still needs a `sheet`, but plain Markdown is enough, as in the `Burning Wheel` kit. In the table at the end, write `none yet` as its sheet block.

For starter templates, change [scripts/build-packs.mjs](../scripts/build-packs.mjs), not `lib/template-packs.json`, which the script overwrites. Check the diff after running it: the `## Player Notes` heading in The King in Yellow's character sheet is only in the JSON today, so the script removes it. Put that heading back before you commit.

After changing `lib/markdown.ts` or `app/globals.css`, run `npm run build:foundry` so the Foundry module renders the same sheet. See [CONTRIBUTING.md](../CONTRIBUTING.md).

Rules for a sheet:

- Take YAML from a fenced block.
- Escape every value before it goes into the HTML.
- Show a readable error when the YAML is bad. `sheetYaml` in `lib/markdown.ts` does this.
- For clickable dice, put `data-roll` on the element, with `data-mod` and `data-label`. The roller in [lib/dice.ts](../lib/dice.ts) knows `2d6` (2D6 plus the modifier). Any other value rolls a d20 plus the modifier.

Commit `5241c6e` is a worked example: it adds three sheets and one new system.

## Systems and their sheets

The sheet block is the one the system's demo campaign uses, unless the row says otherwise. "Own starter templates" means the system has its own pack. The rest get the `Custom` pack:

```ts
return templatePacks[gameType] || templatePacks.Custom || [];
```

The pack file also holds a `World of Darkness` pack. No system has that name, so no campaign gets it.

| System | Sheet block | Own starter templates |
|---|---|---|
| `Blades in the Dark` | `blades-sheet` | no |
| `Burning Wheel` | none yet | no |
| `Dark Ages: Fae` | `wod-sheet` | no |
| `Dark Ages: Inquisitor` | `wod-sheet` | no |
| `Dark Ages: Mage` | `wod-sheet` | no |
| `Dark Ages: Vampire` | `wod-sheet` | no |
| `Dark Ages: Werewolf` | `wod-sheet` | no |
| `Dragonbane` | `dragonbane-sheet` | no |
| `Dungeons & Dragons` | `dnd-sheet` | yes |
| `Fabula Ultima` | none yet | no |
| `Mörk Borg` | `osr-sheet` | no |
| `Old-School Essentials` | `osr-sheet` | no |
| `Pathfinder` | `dnd-sheet` | no |
| `Pendragon` | `pendragon-sheet` | no |
| `Reign` | none yet | no |
| `Shadowdark RPG` | `osr-sheet` | no |
| `Sword Chronicle` | `sword-chronicle-sheet` | yes |
| `The One Ring` | none yet | no |
| `Warhammer Fantasy Roleplay` | `warhammer-sheet` | no |
| `Call of Cthulhu` | `coc-sheet` | no |
| `Candela Obscura` | none yet | no |
| `Changeling: The Dreaming` | `wod-sheet` | no |
| `Delta Green` | `delta-green-sheet` | no |
| `Demon: The Fallen` | `wod-sheet` | no |
| `Hunter: The Reckoning` | `wod-sheet` | no |
| `Mage: The Ascension` | `wod-sheet` | no |
| `Mummy: The Resurrection` | `wod-sheet` | no |
| `The King in Yellow RPG` | `yellow-king-paris-sheet` (the demo doesn't use it) | yes |
| `Twilight: 2000` | none yet | no |
| `Vampire: The Masquerade` | `wod-sheet` | no |
| `Werewolf: The Apocalypse` | `wod-sheet` | no |
| `Wraith: The Oblivion` | `wod-sheet` | no |
| `2300AD` | none yet | no |
| `Alien RPG` | `alien-sheet` | no |
| `Coriolis` | `coriolis-sheet` | no |
| `Cyberpunk RED` | `cyberpunk-sheet` | no |
| `Dune: Adventures in the Imperium` | none yet | no |
| `Mothership` | `mothership-sheet` | no |
| `Starfinder` | `dnd-sheet` | no |
| `Traveller` | `traveller-sheet` | yes |
| `Warhammer 40,000 Roleplay` | `warhammer-sheet` | no |
| `Fate Core` | `fate-sheet` | no |
| `Savage Worlds` | `savage-sheet` | no |
| `Custom` | none yet | yes |
