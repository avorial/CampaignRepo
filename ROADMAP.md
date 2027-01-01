# CampaignRepo Roadmap

Last reconciled with the code: **2026-10-14**. "Shipped" below means implemented
in the repository, not independently verified on every hosted deployment.

CampaignRepo is past **1.0** and into the reliability wave. The platform
surface is broad - wiki, maps, sessions, quests, publishing, dashboards,
imports, AI tools, and local/GitHub storage - so the focus has shifted from
adding surfaces to making the existing app trustworthy at scale.

The guiding promise remains the same: every campaign remains a portable folder
of Markdown, YAML, JSON, and media files. CampaignRepo makes that folder feel
like a modern worldbuilding app, while Git acts as durable archive and sync
layer instead of the live database for every small UI action.

Effort key: **S** = days, **M** = about a week, **L** = multi-week.

> Looking for what comes *after* this roadmap? New, not-yet-scheduled feature
> directions live in [ROADMAP-IDEAS.md](ROADMAP-IDEAS.md).

## Next Work

The core repair and working-copy foundation exists. Prioritize closing its
failure paths before adding more product surfaces:

1. **Reliable background retries - implemented, 2026-10-14.** Timers and restart
   recovery now retain pending work until success, including returned sync
   errors and thrown rebuild failures. Retries back off from five minutes to
   one hour; Health shows queued work, failed attempts, and the last error.
   Revision checks preserve newer schedules and process-local deduplication
   prevents overlapping runs. Interrupted work stays durable for recovery on
   subsequent page-list requests. Conflicts remain for explicit review rather
   than indefinite retry. Dedicated boot-time workers and cross-process leases
   are still separate future work.
2. **Conflict review and remote deletions - M.** Show local/remote text before
   whole-page resolution. Treat a remote deletion of a previously synced dirty
   page as a conflict instead of leaving it pending for manual recovery. A true three-way
   merge needs the base text retained, not just a base SHA. Regenerate indexes
   after either resolution choice, with tests for changed and deleted pages.
3. **Working-copy consistency - M.** Finish moving organize, review, and public
   preview flows onto the same authoritative working-copy queries. Verify that
   offline edits, approvals, and parent changes agree across every view.
4. **Release accessibility checks - S-M.** Add automated browser coverage for
   keyboard navigation, image dialogs, Maintenance menus, and player previews;
   retain desktop/mobile screenshot checks as release criteria.
5. **Investigation prep pilot - M.** Build a small clue-trail workflow on
   existing page properties: source, points-to, discovered state, and reveal
   session. Start with The Golden Ruin rather than a separate opaque data store.

Conflict review (item 2) is the recommended next implementation. Items 2-5 remain
planned work, not shipped features or release-date commitments.

## Reliability and Sync Roadmap

The next critical work is architectural reliability. CampaignRepo should keep
the "own your repo" promise, but GitHub should not be the live database for
every small app action.

Current risk: page state can be represented in several places at once:

- Markdown page files.
- SQLite page cache.
- `.campaignrepo/index.json`.
- `wiki/search/index.json`.
- Sidebar/list snapshots.
- Public-site snapshots.
- GitHub repository state.

That creates failure modes where page content is intact but the UI shows an
empty body, a stale sidebar, missing children, or public/GM views that disagree.
It also makes GitHub latency and merge conflicts visible during ordinary work
such as organizing pages or approving player-visible content.

Target model:

```text
User edit
  -> local DB working copy
  -> instant UI update
  -> queued rebuild/sync
  -> batched Git commit and push
```

Markdown/repo files remain portable. Generated files are disposable snapshots.
The app must always be able to rebuild generated state from the canonical page
source.

### R1. Repair, Health, and Guardrails - S-M - shipped

Shipped: `POST /api/campaigns/[id]/repair` rebuilds the SQLite page cache,
`wiki/search/index.json`, and `.campaignrepo/index.json` from canonical page
source with a per-step report (the cache rebuild re-parses every page rather
than trusting sha-matching rows, so poisoned rows cannot survive). "Repair
indexes" is available in the Maintenance menus in Health and campaign Settings. Health now
reports generated-state drift: manifest/search/cache counts vs page files,
missing or invalid manifest and snapshot, cache refresh errors, and cached
pages that lost their body while source has content. Empty source pages are
reported, never silently filled. Page detail reads already recover from empty
cache rows. Regression tests cover manifest/snapshot recreation, poisoned
cache rows, empty source pages, and named-step failures.

Remaining: last-successful-Git-sync status surfacing. Headless repair already
has a script against a running instance; see R6 for the shipped command.

The original R1 plan, for reference:

1. Read canonical pages.
2. Rebuild `.campaignrepo/index.json`.
3. Rebuild `wiki/search/index.json`.
4. Refresh the SQLite page cache.
5. Report counts and failures.

Health checks should show Markdown/page count, manifest count, search document
count, cache count, empty page bodies, invalid parents, public/GM visibility
mismatches, unsynced local changes, and last successful Git sync.

Fallbacks:

- If a cache row has an empty body but the page source has content, replace the
  cache row from source.
- If generated indexes disagree with page source, prefer the page source and
  mark indexes stale.
- If repair cannot complete, leave content untouched and report the exact
  failed step.

Tests:

- Corrupt cache page -> detail view recovers from source.
- Delete manifest -> repair recreates it.
- Delete search index -> repair recreates it.
- Parent in page source -> sidebar and public site nest correctly after repair.
- Empty real source page remains empty and is reported, not silently filled.

### R2. Stop Hand-Editing Generated Files - M - largely shipped

Shipped: bulk organize updates page frontmatter first, upserts the manifest in
the same commit as the page files, updates the cache in-request, and rebuilds
the search snapshot from source afterward. The R2 fallback is in place: when
the snapshot rebuild fails after page writes landed, the response reports
`indexesStale` with the reason instead of failing the edit, and health/Repair
reconciles. The committed snapshot is now lean (metadata + excerpt, no full
bodies) — full text lives in Markdown (canonical) and SQLite FTS (live search).
Manifest rebuilds also distinguish source paths whose normalized IDs collide,
without requiring either source page to be renamed.

Also shipped toward R3/R4: local-first page lists. Reads serve the SQLite
cache with zero GitHub calls inside a 5-minute remote-check window; once
stale, one HEAD lookup either re-arms the window or hydrates remote changes
with a background refresh. Remote outages degrade to the local copy. Health
reports the last remote check and HEAD sha.

The original R2 plan, for reference:

Bulk organize should update page frontmatter first, then rebuild generated
snapshots from those pages. Generated JSON should be output, not the main edit
target.

Flow:

```text
bulk edit selected pages
  -> update page source/frontmatter
  -> rebuild manifest/search from page source
  -> commit changed page files and snapshots together
```

Fallbacks:

- If page writes succeed but snapshot rebuild fails, keep the page writes, mark
  indexes stale, and show a repair action.
- If GitHub commit fails, preserve the intended local changes for retry.

Tests:

- Move 10 locations under a parent and verify page frontmatter, manifest,
  search index, sidebar, and public site.
- Bulk approval updates player and public views consistently.
- GitHub file listings with missing file text never produce blank pages.
- Generated rebuilds do not drop page bodies, media docs, aliases, parent
  metadata, approval state, or visibility.

### R3. DB Working Copy for Live Editing - L - core shipped

Existing GitHub page and sheet edits now save to SQLite before upload. Player
sheet edits still check current visibility against storage. A missing remote
file with a known base stays pending for recovery. Dirty rows survive full cache
refreshes and Repair (local edits outrank the remote copy until synced or
resolved), and reads already serve the cache first with the 5-minute remote
window. Page lists expose dirty/conflict state and the workspace navigation
badges affected pages. Remaining: moving organize/review/public-preview reads
fully onto working-copy queries.

The original R3 plan, for reference:

Introduce a page working-copy table that the app reads first:

- slug
- title
- category/type
- parent
- visibility
- approvalStatus
- content
- raw markdown
- frontmatter JSON
- updatedAt
- dirty flag
- lastSyncedSha
- lastSyncError

The UI should read from the DB working copy for page lists, detail pages,
organize, approval queues, public preview, and health checks. GitHub becomes a
sync backend, not the hot path.

Fallbacks:

- If a page is missing from DB, hydrate it from Git/local storage once.
- If DB and Git disagree and the DB row is dirty, keep the DB row and surface a
  sync warning.
- If DB is unavailable, existing local/Git-backed read paths still work in a
  degraded mode.

Tests:

- Edit page while GitHub is unreachable; UI keeps the edit and marks it dirty.
- Reload app; dirty edits survive.
- Organize parent changes are instant without GitHub requests.
- Public preview reads the same working copy as GM view, filtered by player
  safety rules.

### R4. Batched Git Sync Queue - L - shipped

Shipped: `lib/sync-queue.ts` flushes every dirty page in one commit
("CampaignRepo: sync N pages"), with a conflict guard per page before writing.
Commit failure keeps all dirty flags and records the error per row; success
clears flags and schedules the index rebuild. Sync Now lives in the Health
center, the campaign Settings Maintenance menu, and
`POST /api/campaigns/[id]/sync` (API-token capable). GitHub editor saves schedule a
batched upload 15 minutes after the first pending change. Later edits join
the batch without resetting the timer. Unchanged saves and fully reverted
batches need no upload. Health shows the dirty count.

Sync/rebuild schedules are shadowed in SQLite `pending_jobs`, and page-list
requests trigger a throttled overdue-job sweep. Pending rows remain until
successful completion, and returned sync errors and thrown failures schedule
automatic retries with bounded backoff. Health surfaces retry timing and errors.
Newer schedules survive older completions, and conflicts wait for explicit
review. After a restart, recovery is request-driven, not a boot-time worker;
cross-process execution leases are not yet implemented.

The original R4 plan, for reference:

Create a queue for durable sync work:

- page created/updated/deleted
- page parent/category/approval changed
- media metadata changed
- generated index rebuild needed
- campaign settings changed

Sync should batch changes into one commit after a debounce or explicit
**Sync Now** action.

Flow:

```text
collect dirty records
  -> serialize Markdown/YAML/JSON
  -> rebuild generated snapshots
  -> commit once
  -> push
  -> clear dirty flags
```

Fallbacks:

- If GitHub times out, leave dirty rows intact with retry.
- If push is rejected, fetch remote and enter conflict handling.
- If generated snapshot write fails, do not clear dirty flags.

Tests:

- 20 edits produce one commit.
- Timeout during sync leaves all edits in DB.
- Restart during sync resumes safely.
- Generated indexes match the synced page set.

### R5. Conflict Handling - M-L - minimal shipped

Shipped: when a flush finds the remote moved past a dirty page's base sha with
different content, the page is excluded from the commit and recorded in
`page_conflicts` (base sha, local raw, remote text) — content is never silently
overwritten in either direction. The Health center lists conflicts with
"Keep local" (writes the local version against the remote sha, an explicit
choice) and "Take remote" (adopts the remote copy, discards the local edit).
Remaining: a side-by-side three-way merge view instead of whole-page choice.

The original R5 plan, for reference:

GitHub remains valuable for collaboration, so conflicts need explicit UX.

Conflict policy:

- If remote changed a clean page, hydrate the new remote version.
- If local DB row is dirty and remote changed the same page, create a conflict
  record.
- Use three-way merge where possible: last synced version, local DB version,
  and remote Git version.
- Never silently overwrite page content.

Fallbacks:

- If merge is uncertain, preserve both versions.
- If generated files conflict, regenerate them from the resolved page set
  instead of asking the user to merge JSON.

Tests:

- Remote edit after local edit.
- Remote delete after local edit.
- Local rename while remote page changes.
- Generated index conflict after page conflict resolution.

### R6. Disposable Generated State Everywhere - M - shipped

Shipped: repair rebuilds every generated artifact from page source (R1),
preserves unsynced local edits, and is scriptable headless via
`node scripts/repair-campaign.mjs --campaign <id> --token <api-token> [--sync]`
against a running instance (the repair and sync endpoints accept API tokens).
The disposable rule holds app-wide: manifest, search snapshot, and cache are
outputs; dirty working-copy rows and Markdown are the inputs.

The original R6 plan, for reference:

Make this rule true across the app:

> Manifest, search index, sidebar snapshots, public-site snapshots, and DB cache
> are rebuildable outputs.

Add a CLI/admin command:

```text
campaignrepo repair --campaign <id>
```

Tests:

- Corrupt every generated file and repair from source.
- Large repo repair completes without GitHub directory walking in the common
  path.
- Repair reports exact skipped/failed pages.

## Hidden Risks To Track

- **Generated files overwriting good data.** A stale snapshot can make good page
  files look missing or empty.
- **GitHub latency and timeouts.** GitHub is excellent as durable storage but
  poor as the database for live editing.
- **Parent/title/slug mismatch.** Relationships should store stable page IDs or
  slugs, while the UI displays names.
- **Renames.** A rename touches filenames, slugs, links, backlinks, parents,
  public URLs, manifest IDs, search docs, and history.
- **Public and GM view drift.** Both should derive from the same working
  source, then apply visibility filters.
- **Media repo size.** Large media makes pulls, tree reads, and generated
  snapshots slower. See the media strategy map below.
- **Silent partial success.** The app must say "content saved, Git sync failed"
  instead of making users guess whether data was lost — shipped for editor
  saves (dirty working copy) and bulk edits (`indexesStale`).
- **Bad cache poisoning.** An empty or malformed cache row must never outrank a
  non-empty canonical page source — mitigated: page detail recovers empty
  cache bodies from source, cache refreshes refuse to sweep a populated cache
  down by more than half, and page lists distrust a cache far thinner than
  the last remote index count.
- **Background work coordination.** Durable jobs survive interrupted execution
  and retain retries for failures; same-process runs are deduplicated. Recovery
  after restart still depends on page-list requests, and multiple app processes
  do not yet share execution leases. Background refresh deduplication remains
  process-local.
- **Privacy audit limits.** Health flags explicitly labeled private sections;
  it cannot determine whether an otherwise ordinary paragraph contains a story
  secret. Authors still need to protect unrevealed material with GM blocks and
  appropriate repository access permissions.

## Media Strategy Map

Today's campaign repos are ~85% media by size (kingdomdivided: ~100 MB of
portraits in a 147 MB repo). Media is why clones are slow, why history bloat
hurts, and where GitHub's limits bite first (100 MB/file hard cap, ~1 GB soft
repo cap). The app already lazy-fetches single files, so *reads* are fine —
the cost is clone/pull weight and history growth from re-uploaded images.

Options, in the order they should be tried:

1. **Shrink at the door (S) — shipped.** Raster uploads (png/jpg/webp) are
   converted to WebP (quality 82) and capped at 1600px on the longest edge
   before they are committed, in both the app upload and MCP upload_media.
   Small in-bounds images and files where WebP would not actually shrink them
   pass through untouched, as do gif/svg/pdf/audio and undecodable data. The
   repo only ever sees the small version.
2. **History cleanup, one-time (S, tooling exists).** `git filter-repo` sweep
   per repo dropping superseded media blobs and old fat snapshots from
   history, with bundle backups first. Fixes the past; option 1 fixes the
   future. GitHub shrinks server-side after its own GC.
3. **Git LFS (M, if 1+2 are not enough).** Media stays "in the repo" from the
   user's point of view (portability promise intact), clones become pointers +
   on-demand fetch. Costs: LFS bandwidth quotas on GitHub free tier, extra
   setup for manual cloners, and the app's raw-media reads need the LFS media
   endpoint. Good fit only if campaigns start pushing multi-GB.
4. **Object storage sidecar (L, last resort).** `wiki/media/` holds small
   pointer files; bytes live in S3/R2/MinIO. Breaks the "one folder is the
   whole campaign" promise unless export bundles re-inline media — that
   re-inlining is mandatory if this path is ever taken.

Recommendation: ship 1 now, run 2 opportunistically per repo, and only
revisit 3/4 when a real campaign outgrows them.

## Current Product State

CampaignRepo currently ships:

- GitHub and local-folder campaign storage.
- Markdown wiki pages with YAML frontmatter, wiki links, aliases, backlinks, GM
  blocks, named secret groups, covers, galleries, and transclusion.
- Configurable campaign categories and per-game template packs.
- A pinned, auto-provisioned **Campaign home page** per campaign (concept, the
  table, how to connect, house rules) at the top of the workspace side-nav.
- **Demo data for every supported game system**: seedable, cross-linked example
  pages (location, faction, NPC, sample PC, threat, item, opening situation,
  GM primer & checklist), browsable from the dashboard Demo Library and
  seeded/removed per campaign with one click.
- Media manager with metadata, captions, alt text, tags, saved filters, nested
  media folders, bulk move/caption/tag cleanup, and page rendering.
- Interactive maps with image pins, player/GM layers, nested map links, routes,
  regions, measuring scale, and journeys.
- Nested page hierarchy through `parent` frontmatter and collapsible sidebars.
- Relationship graph with typed relationship frontmatter, inverse labels,
  hierarchy/family layout, dense-campaign clusters, graph editing, search, and
  health checks.
- Dedicated family tree view with an editable tree builder, imported-genealogy
  datasets rendered Family Echo-style, and fullscreen viewing.
- Full-text search plus a global command palette.
- Player portal and public no-login sites for approved player-visible content.
- Public campaign gallery, custom public link names, ratings, recently-updated
  discovery signals, clone-this-world flow, contribution guidance, GitHub
  compare/PR handoff, and public quest display.
- Sessions, quests, fantasy calendar, overview widgets, boards, manuscripts, and
  lexicon/naming tools.
- Traveller, D&D 5e, Pathfinder 2e, World of Darkness, and Sword Chronicle
  character-sheet renderers, with Traveller rolling, editor controls, and a
  print/PDF action on sheet-bearing pages.
- Reusable category property schemas, custom typed fields, inventories,
  abilities, resources, and safe formula fields stored in campaign YAML/page
  frontmatter.
- Review queue, campaign health center, bulk page organization (including
  one-commit bulk delete), manual repo refresh, snapshot-backed page lists,
  notifications, assignments, mentions, page watches, and page
  history/diff/restore workflow.
- Importers for Foundry actors, generic character JSON, Obsidian, Notion,
  OneNote, Google Docs, CSV, journals, Roll20, LegendKeeper, World Anvil, full
  ZIP/JSON backup export, and character re-import diffing — consolidated in one
  Import & Export hub (single-character JSON included; bulk goes straight to
  the git repo).
- Genre theme presets (fantasy, horror, sci-fi, generic, plus flagship themes)
  applied per campaign, and a **global preferred-theme picker** on every page
  that overrides the campaign default per browser.
- Phone-class mobile treatment: bottom tab bar, editor Write/Preview toggle,
  compact dashboard grid, and touch-sized controls.
- AI generation, AI campaign Q&A, and MCP JSON-RPC tools.
- Docker/GHCR deployment path.

## Shipped in the 1.1 Wave

Recent additions are grouped here for continuity; these headings are feature
records, not evidence of a separately tagged package release.

### 32. Mobile app-like chrome - shipped

Phone widths get a fixed bottom tab bar (Repos / Wiki / Review / Portal), a
Write/Preview editor toggle, a 2-up connected-repos grid, stacked topbars with
full-width actions, and overlay repositioning. Tablet collapse and the side-nav
hamburger were already in place; this pass made phones feel deliberate.

### 33. Global theme picker - shipped

A bottom-left picker on every app page lets each user choose a preferred genre
theme. An explicit pick fully overrides the campaign default — including
per-campaign custom accents — and persists per browser; Auto restores the
campaign's own theme and accents.

### 34. Campaign home page - shipped

Every campaign gets a pinned, always-reachable "Campaign" wiki page seeded with
concept, system & tone, the table (players and characters), connection methods
(web, GitHub, MCP), house rules, and current state. It is a normal wiki page:
editable, versioned, searchable.

### 35. Demo data and the per-game checklist - shipped

Every supported game system has a demo kit: original, genre-appropriate sample
pages that cross-link so the wiki, graph, and portal light up immediately. GMs
opt in from a first-load prompt or the Create page panel; pages are tagged and
removable in one click. Each kit carries a **GM Primer & Checklist** page and a
character-sheet direction brief recording what that system still needs: exact
field names, sheet layout, visual notes, and cleanup items. Research status per
game (`first-pass` → `needs-reference` → `ready-for-polish`) tracks the
reformatting effort below.

### 36. Import hub consolidation - shipped

Single-character JSON import moved from the workspace into the Import & Export
hub alongside every other importer, with an explicit note that bulk loads
belong in the git repo directly. OneNote import joined the hub. The Create page
form was expanded and now remembers the last category/template/visibility per
campaign.

### 37. Family trees - shipped

A dedicated family tree view with an editable tree builder, Family Echo-style
rendering for imported genealogy datasets, and fullscreen viewing. Trees are
repo files like everything else, and the relationship graph's family layout
remains for quick looks.

### 38. Sword Chronicle character sheet - shipped

A display-only `sword-chronicle-sheet` fenced block renders the printed Green
Ronin sheet: the full ability list (honoring a setting's variant list, e.g.
Kingdom Divided's Admiralty/Nautical/Warcraft), specialties with bonus dice,
derived Intrigue Defense / Combat Defense / Composure / Health computed by the
printed formulas, destiny and damage/injury/wound tracks, attacks, armor,
retainers, appearance, and history. The Sword Chronicle template pack seeds the
real sheet, and the sheet-mangling Markdown bug this surfaced was fixed for the
D&D and WoD sheets too.

### 39. Session readiness and narrative workflow - started

The Obsidian RPG Manager scan surfaced a useful gap: CampaignRepo has strong
storage, publishing, and player-safety workflows, but it can do more to help
GMs shape a session before play. First slice: agenda beats can carry scene
type, expected minutes, and an "external stakes" marker; the session editor
summarizes expected runtime, typed beats, scene variety, action pressure, and a
readiness score. Session handouts now round-trip through session frontmatter as
intended.

Follow-up candidates from the same scan:

- Clues as first-class campaign elements, especially for investigation games:
  clue source, clue points-to, discovered status, and reveal session.
- Guided creation wizards for NPCs, chapters/arcs, clue trails, and session
  prep packets.
- Optional narrative structure fields in template packs: Story Circle, ABT,
  Kishotenketsu, conflict, major clues, sensory imprint, NPC want/need/lie,
  ghost, arc, strengths, and weaknesses.
- Campaign-level GM task board that unifies prep tasks, review items,
  unresolved clues, player follow-ups, and health findings.
- Import adapter for Obsidian RPG Manager vault metadata/codeblocks, mapping
  their elements into CampaignRepo pages, relationships, sessions, and custom
  properties.

### 40. Repository refresh across campaign views - shipped

The shared Refresh repo button rebuilds generated state and waits for the open
campaign views to reload. Subscribers cover workspace, page/session/quest
editors, player portal, maps, boards, calendar, and the other campaign tools.
Unsaved drafts are preserved. Failure responses, including HTTP-200 cache
fallbacks carrying errors, are surfaced instead of reporting false success.
New campaigns use the same button and index initialization path.

### 41. Consistent article images and controls - shipped

A shared article renderer uses one title and summary and avoids a duplicate
top cover when the same portrait already exists in the sidebar. Portraits are
uncropped, move above the text on narrow screens, and open in a keyboard-
accessible full-size image link opening in a new tab. `coverDisplay` supports sidebar, banner, and
metadata-only placement. Editor previews, player portals, public pages, shares,
and manuscript readers use the shared rendering path. Maintenance commands are
grouped, while Refresh repo stays directly available.

### 42. Player-safety hardening and documentation - shipped

Player payloads strip protected summaries, import metadata, hidden
relationships, and GM-only link metadata; raw payloads are serialized from
the filtered page. Player previews also filter hidden connections and private
page embeds. Health warns about explicitly labeled private sections outside
GM blocks, and the Yellow King NPC template protects motives and scene use by
default. A content pass protected reference sections on 67 existing campaign
pages and rebuilt the affected campaign indexes.

The application README and ten campaign READMEs were refreshed with campaign
context, system synopses, repository usage, and maintenance guidance. Newly
created campaigns receive the expanded README format.

Verification for items 40-42: 249 automated tests passed, type checking and a
production build passed, and desktop/mobile browser checks covered portraits,
image zoom/focus, player privacy, portal loading, and maintenance controls.
This was a targeted verification pass, not a full accessibility certification.

### 43. Player character-sheet editing - implemented

All campaign players can edit any approved, player-visible character sheet and
its public notes without individual assignment or campaign-management privileges.
The server preserves GM and
named-secret blocks, permission metadata, and approval state, rejects stale
saves and revoked access, and uses the durable sync path when Git fails.
The shared editor handles YAML sheet blocks, legacy character Markdown, and
frontmatter sheet/inventory/resource properties across campaign systems.
Player portals link campaign members to the character sheet editor. Private and
unapproved sheets, NPCs, lore, and campaign settings remain protected. Legacy
`sheetEditors` metadata is preserved but does not restrict player editing.

### 44. Regular-player reading and entry flow - implemented

Regular players enter campaigns through the Player Portal, not a graph-only
workspace. World graphs retain visibility metadata from lean index entries
instead of re-parsing their empty raw-body fields as GM-only pages. Page-list
refresh failures use the same player filtering as successful reads; failures
are reported instead of being presented as an empty library. Player search
filters private/unapproved rows before its limit, searches public columns, and
does not return GM text or private link metadata. Unclassified family-tree
exports remain GM-only. Existing campaign memberships and genuine GM roles are
not changed automatically. This shared behavior applies to existing and new
campaigns and works alongside player character-sheet editing.
Player-triggered Refresh repo reloads source and views without calling the
GM-only index writer. Local-folder reads use source-backed working-copy data
so approval changes do not wait for a delayed portable-index rebuild.

## Deferred Feature Track: Per-Game Sheet & Template Pass - L

This remains important, but it should resume after the reliability and sync
work above. The demo system exists precisely to drive it: each game's GM Primer
& Checklist page lists the field groups, layout direction, and cleanup notes
for that system. Working the checklist means, per game:

1. **Confirm vocabulary** — replace generic stat names with the system's exact
   terms (careers vs. classes, dots vs. dice, hunger vs. stress).
2. **Build or adapt the sheet** — either a dedicated renderer (like Traveller,
   D&D, Pathfinder, WoD today) or a well-shaped template-pack sheet page.
3. **Reformat the template pack** — align starter bodies and category templates
   with the system's real play loop.
4. **Fill the demo sheet** — swap the design brief on the sample PC for a real
   filled-in sheet.
5. **Mark the game `ready-for-polish`** in the research status.

Suggested working order (status-driven):

- **Tier 1a — renderer + filled demo sheet, closed:** Dungeons & Dragons,
  Traveller, Sword Chronicle, Vampire: The Masquerade, Werewolf: The
  Apocalypse, Mage: The Ascension. Each ships a dedicated sheet renderer and a
  real, filled-in demo sample PC (Rilla Windmere, Renner, Lady Elyse Vaelor,
  Nico Alvarez, Ash Redhand, Jax) rather than a design brief.
- **Tier 1b — `ready-for-polish`, still need a sheet.** Concept, template, and
  demo kit are ready; each needs a fenced-block renderer (or a well-shaped
  template sheet), an editor insert button, and a filled demo sample PC. The
  work list, easiest first:

  | Game | Block | Core mechanics the sheet must carry | Sheet shape | Demo PC to fill |
  | --- | --- | --- | --- | --- |
  | Fate Core | `fate-sheet` | Aspects (high concept, trouble, +3), skill pyramid (+4..+1), stunts, stress boxes (physical/mental), consequences (2/4/6) | Simplest of the seven — aspects list + pyramid grid | the Fate demo PC |
  | Blades in the Dark | `blades-sheet` | Playbook, action dots in 3 attributes (Insight/Prowess/Resolve), stress (9) + trauma, harm tiers, load, special abilities, crew link | Dot grids + tracks, gothic ink styling | the Blades demo PC |
  | Mothership | `mothership-sheet` | Stats (Str/Spd/Int/Cbt), saves (Sanity/Fear/Body), stress + panic, class, skills tree picks, wounds, loadout | Terminal/retro-computer look fits the theme presets | the Mothership demo PC |
  | Delta Green | `dg-sheet` | CoC-derived stats ×5, Sanity + breaking point, bonds with scores (the signature mechanic), professional skills %, unnatural exposure | Percentile skill table + bonds panel | the Delta Green demo PC |
  | Call of Cthulhu | `coc-sheet` | Characteristics (%), HP/MP/Luck/SAN with maximums, occupation + skill %, weapons table, backstory panel | Percentile table layout; shares bones with Delta Green — build these two together | the CoC demo PC |
  | Alien RPG | `alien-sheet` | Attributes + skills (Year Zero d6 pools), stress dice, health, talents, gear + consumables (air/food/power), signature item, buddy/rival | Year Zero pool math; stress panel prominent | the Alien demo PC |
  | Cyberpunk RED | `cyberpunk-sheet` | 10 STATs, role + role ability rank, skills (66, show trained), cyberware with humanity cost, HP/wound state, armor SP, weapons | Densest of the seven; needs collapsible skill groups like Traveller's | the Cyberpunk demo PC |

  Per game, the loop that closed Tier 1a: renderer honoring the system's exact
  vocabulary → editor insert button + template-pack seeding → filled demo PC →
  regression render test → mark `ready-for-polish` verified. CoC + Delta Green
  share a percentile core and should land as one pass.
- **Tier 2 — popular systems needing reference work:** Pathfinder, Warhammer
  Fantasy Roleplay, Warhammer 40,000 Roleplay, Starfinder, The One Ring,
  Dragonbane, Shadowdark RPG, Mörk Borg, Old-School Essentials, Savage Worlds.
- **Tier 3 — the long tail:** Dark Ages line, Pendragon, Reign, Burning Wheel,
  Fabula Ultima, Candela Obscura, Changeling, Demon, Hunter, Mummy, Wraith,
  The King in Yellow, Twilight: 2000, 2300AD, Coriolis.

Note on research: bulk automated research of all systems at once proved a poor
token/value trade. Work game-by-game against the in-app checklist instead,
consulting SRDs and official references per system as each is picked up.

## Post-1.1 Backlog

### A. Responsive, accessible, and fast at scale - M

Phone chrome shipped (item 32). Remaining: keyboard navigation and screen
reader passes as release criteria, virtualized lists, paged media loading,
cached repo reads, incremental search updates, thumbnails, reduced-motion
sweeps, and automated accessibility checks. Connected repos already support
keyboard-accessible reordering.

### B. Sheet editor and print polish - M

Full field editors for D&D 5e, Pathfinder 2e, and World of Darkness sheets,
plus deeper print/theme polish. Feeds directly into the deferred sheet pass:
each Tier 1 system that gets a real sheet should also get editor + print
treatment.
Print/PDF is already exposed in the editor toolbar for sheet-bearing pages.

### C. Deeper VTT sync - L

Re-import previews using source IDs and hashes across every importer, VTT
mapping for reusable properties/components, and optional Foundry module
push/pull with explicit previews and conflict handling. Single-character JSON
imports already store source path/ID/hash and report new/unchanged/changed.

### D. Collaboration polish - M-L

Clearer in-editor "who is editing" surfaces, soft locks, stale-lock handling,
and richer conflict resolution for simultaneous edits.

### E. Offline workspace and installable PWA - L

Recent campaigns readable offline, drafts while remotes are down, queued local
writes, and clear sync/conflict state.

### F. Extension points and automation rules - L

Versioned APIs for article types, templates, importers, validators, renderers,
MCP tools, and automation rules such as "notify GMs when an import is approved"
or "add new events to the active timeline."

### G. Zero-friction onboarding - S

Mostly landed: demo seeding, the Campaign home page, local-folder-first
creation, and the dashboard Demo Library cover the first-run story. Remaining:
tighten the create-campaign path ordering and the local-folder → GitHub upgrade
flow.

### H. Hosted / managed option - L

Self-hosted Docker remains the core path. A managed option may eventually help
non-technical groups, but should not compromise the own-your-data model.

### I. Narrative prep and clue workflows - M-L

Build on the started session-readiness work: scene pacing summaries in session
lists and dashboards, clue trails as first-class prep objects, GM task boards,
and creation wizards for high-friction prep jobs. Keep the data portable by
storing these as Markdown/YAML/frontmatter, not opaque app state.

## Delivery Milestones

The previous proposed 1.2-1.6 sequence is superseded by the code reconciliation
above. Repair, bulk source-first editing, a dirty working copy, batched sync,
and whole-page conflict choices already exist. Do not treat them as future
release requirements or infer actual release tags from the old numbering.

### Next - Finish Reliability

Acceptance criteria:

- Completed locally: failed background jobs remain pending with bounded retry
  timing; interrupted jobs remain durable until successful completion.
- Remote deletions are reviewed explicitly when local edits exist.
- Either conflict resolution choice leaves cache, search, and navigation in
  agreement with the resolved page set.
- Tests exercise returned failures as well as exceptions and successful syncs.

### Following - Consistent Reads and Accessible Controls

Finish working-copy reads for organize/review/public preview, add conflict
comparison before resolution, and make keyboard/screen-reader/browser checks
part of release verification. Measure large-campaign lists and media loading
before choosing virtualization or thumbnail work.

### Then - Investigation Prep and System Depth

Pilot clue trails and session prep with an existing investigation campaign.
Resume the per-game sheet checklist one system at a time. Deeper Foundry
integration, imports, offline/PWA work, and extension APIs remain separate
backlog tracks rather than prerequisites for the next reliability patch.
