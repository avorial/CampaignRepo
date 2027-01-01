# Architecture

CampaignRepo is one Next.js app with a SQLite database. Each campaign is a folder of plain files, on the server's disk or in a GitHub repository. The app lets you edit and search that folder, and share pages from it with players.

The campaign's Markdown files are the truth. Indexes and caches made from them can be deleted and rebuilt.

## The parts

- [`app/`](../app/): pages and client components.
- [`app/api/`](../app/api/): HTTP routes, including the [MCP endpoint](../app/api/mcp/route.ts).
- [`lib/`](../lib/), which never imports from `app/`:
  - [`auth.ts`](../lib/auth.ts): who is asking.
  - [`db.ts`](../lib/db.ts): accounts, roles, search and caches, in SQLite.
  - [`markdown.ts`](../lib/markdown.ts): parse pages, render them, strip GM content.
  - [`page-cache.ts`](../lib/page-cache.ts): the working copy of pages.
  - [`sync-queue.ts`](../lib/sync-queue.ts): retry failed saves, detect conflicts.
  - [`search.ts`](../lib/search.ts): build the search index.
  - [`storage.ts`](../lib/storage.ts): read and write campaign files, through [`storage-local.ts`](../lib/storage-local.ts) for a folder or [`storage-github.ts`](../lib/storage-github.ts) for GitHub.
- [`foundry/`](../foundry/): a Foundry VTT module that reuses `lib/markdown.ts`.
- [`scripts/`](../scripts/): command-line tools.

## Where data lives

| Data | Where | Can it be rebuilt? |
|---|---|---|
| Pages | `wiki/pages/*.md` | **No, this is the truth** |
| Sessions, quests, maps, media | `wiki/...` | No |
| Campaign settings, categories, theme | `wiki/campaign.yaml` | No |
| Navigation index | `.campaignrepo/index.json` | Yes |
| Search snapshot: details and a short excerpt | `wiki/search/index.json` | Yes |
| Page working copy | SQLite `campaign_page_cache` | Yes, **except unsynced edits** |
| Full-text search | SQLite `search_index` | Yes |
| Campaign list and storage settings, accounts, roles, invites, tokens, share links, notifications, AI settings | SQLite | No, so back it up separately |

**Tables by purpose**

- Accounts: `users`, `sessions`, `api_tokens`, `user_ai_settings`, `app_settings`
- Campaigns: `campaigns`, `campaign_memberships`, `campaign_invites`, `imports`
- Pages: `campaign_page_cache`, `campaign_page_cache_state`, `search_index`, `pending_jobs`, `page_conflicts`
- Sharing: `public_sites`, `page_shares`, `fork_proposals`
- Notices: `notifications`, `page_watches`

The schema and its upgrades are in [`lib/db.ts`](../lib/db.ts) and run when the app first loads it.

## Reading the page list

A local folder campaign is read from disk each time. For GitHub, [the pages route](../app/api/campaigns/[id]/pages/route.ts) starts from SQLite:

1. If GitHub was checked in the last five minutes, serve the SQLite copy.
2. Otherwise ask for the latest commit. If it hasn't changed, serve the copy.
3. If it has, answer from the repository's index and refresh SQLite in the background.

With `?body=1`, the route answers from SQLite and refreshes in the background, for local folders too.

If SQLite has no pages, or far fewer than the repository's index lists, the route answers from that index instead. If GitHub is unreachable, the local copy is served. Once ten or more pages are cached, a refresh that would remove more than half of them is refused, because it is more likely a bad read than a real deletion.

## Saving a page

1. Write the file to storage.
2. Update the working copy, so the next read is right.
3. Schedule an index rebuild 15 seconds later, so a burst of edits causes one rebuild.

When step 1 fails:

- **Someone else changed the page:** the save is refused. The page editor gets the latest version back.
- **Any other failed write:** the edit is kept in SQLite, marked unsynced, and retried. The response says it is waiting to sync.

The [retry](../lib/sync-queue.ts) sends all unsynced pages together, in one commit on GitHub. A page that changed in storage meanwhile is held back as a conflict for a person to settle. Neither version is overwritten. If an unsynced page was deleted on GitHub, the retry creates it again; the [roadmap](../ROADMAP.md) covers this under remote deletions.

Only the [page editor's save](../app/api/campaigns/[id]/pages/[slug]/route.ts) and the [character sheet's save](../app/api/campaigns/[id]/pages/[slug]/sheet/route.ts) use this safety net. Other writers, including MCP, go straight to storage. The sheet's save reads the page from storage first. If that read fails, it returns an error and keeps nothing.

## Background work

There is no separate worker. [Jobs](../lib/jobs.ts) are timers in the web process, backed by rows in `pending_jobs`. A row stays until its work succeeds (a sync that ends in a conflict counts, because a person has to settle it), with [retries](../lib/pending-jobs.ts) from five minutes up to an hour. After a restart, overdue jobs are picked up when someone next loads a page list.

The app assumes one running process. Timers, duplicate-job protection and "who is editing" are all held in memory.

## Who can see what

Roles are owner, GM and player, per campaign. Global admins manage the server.

A player sees a page only if it is both `visibility: players` and `approvalStatus: approved`. Check both fields on the server, then pass the page through `sanitizePlayerPage` in [`lib/public-site.ts`](../lib/public-site.ts), which prepares a page for players. Hiding content in the browser is not enough. Anyone can read the raw files in a public GitHub repository.

## Rendering

`renderMarkdown` in [`lib/markdown.ts`](../lib/markdown.ts) turns page Markdown into HTML. It pulls in included pages, applies the rules for GM and secret blocks, expands special blocks such as sheets and galleries, and cleans the HTML with DOMPurify. [`lib/article.ts`](../lib/article.ts) adds the article layout on top. The Foundry module bundles `renderMarkdown`, so rebuild it after a change.

## Where does my change go?

| To change | Start in |
|---|---|
| A screen | [`app/campaigns/[id]/`](../app/campaigns/[id]/), one folder per feature |
| An API route | [`app/api/campaigns/[id]/`](../app/api/campaigns/[id]/), in `<feature>/route.ts` |
| An MCP tool | [`app/api/mcp/route.ts`](../app/api/mcp/route.ts), in three places: the two lists of tools, one in the `GET` handler and one in the `tools/list` answer, and the handler. See [api.md](api.md) |
| How pages look | [`lib/markdown.ts`](../lib/markdown.ts) and [`app/globals.css`](../app/globals.css), then `npm run build:foundry` |
| A game system | See [game-systems.md](game-systems.md) |
| The database | [`lib/db.ts`](../lib/db.ts) |
| Starter templates | [`scripts/build-packs.mjs`](../scripts/build-packs.mjs), then run `node scripts/build-packs.mjs` |

## Traps

- **Every API route needs `export const dynamic = "force-dynamic"`.** Without it, Next.js may run the route at build time or serve stale data. Both have happened.
- **Client code must call `/api/campaigns/...`.** The same path without `/api` is a web page, and returns HTML.
- **Get storage from `getStorageAdapter`.** Calling [`lib/github.ts`](../lib/github.ts) directly for campaign files breaks local folder campaigns.
- **Importing `lib/db` opens the database.** The [Docker build](../Dockerfile) uses an in-memory one for this reason.
