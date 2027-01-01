# Decisions

Why CampaignRepo is the way it is. These were recovered from the code, the roadmap and commit messages, so they may miss part of the reasoning. Where a reason is a guess, the entry says so.

Add an entry when a choice would surprise someone, or when undoing it would be costly. Put the newest first. If a decision changes, mark the old one as replaced and leave it in place.

## 14. The Foundry module reuses the app's renderer

**28 December 2026, dee3aca.** Pages and stat sheets then look the same in Foundry as on the website. See [renderer-entry.ts](../foundry/src/renderer-entry.ts).

**Cost:** changing `lib/markdown.ts` or `app/globals.css` means rebuilding the module with `npm run build:foundry`.

## 13. CampaignRepo is not a virtual tabletop

**Updated 13 October 2026, [ROADMAP-IDEAS.md](../ROADMAP-IDEAS.md).** Most tables play in Foundry, so the app covers what happens between sessions. Initiative trackers, battle maps and fog of war are out of scope.

## 12. Images are shrunk on upload

**17 July 2026, 3405a7c.** PNG, JPEG and WebP uploads, from the app or over MCP, are turned into WebP of at most 1600px on the long edge. A file that wouldn't get smaller is stored as it was. Media was about 85% of campaign repository size, and Git keeps every version. See [media-optimize.ts](../lib/media-optimize.ts).

**Considered:** Git LFS and object storage. [ROADMAP.md](../ROADMAP.md) leaves both until a real campaign outgrows this.

## 11. Background jobs are kept in the database, with no separate worker

**16 July 2026, 0eda652; retries 14 October 2026, 83f5816.** A restart used to drop scheduled index rebuilds and sync retries without a word. Now they are saved until they succeed. Doing without a worker process avoids running a second service (this reason is a guess). See [jobs.ts](../lib/jobs.ts).

**Cost:** after a restart, overdue work waits for the next page-list request, and the app assumes one running process.

## 10. Conflicts are shown, never merged silently

**14 July 2026, 09201f4.** When a queued save finds that the page also changed in storage, neither copy is overwritten. The Health page offers "Keep local" or "Take remote". A page deleted in storage is the exception: the queued save creates it again. See [sync-queue.ts](../lib/sync-queue.ts).

**Cost:** the choice is for the whole page. A true merge needs the original text, which the app doesn't store.

## 9. A failed save is kept and retried

**14 July 2026, 09201f4.** An edit must not be lost because GitHub is down. When saving an existing page or a character sheet fails for any reason other than someone else having changed it, the edit is kept in SQLite and retried, and the waiting pages go up together in one commit. Creating a page, bulk edits and MCP writes don't use this queue: if they fail, you get an error. A sheet save first reads the sheet from storage. If that read fails, you get an error and nothing is kept. See [sync-queue.ts](../lib/sync-queue.ts).

## 8. Page lists are served locally, and GitHub is checked every five minutes

**14 July 2026, 6a3e041.** GitHub is good durable storage and a poor live database. For a GitHub campaign, page lists come from SQLite, and a request checks GitHub if the last check is more than five minutes old. Local folders are read directly. See [page-cache.ts](../lib/page-cache.ts).

**Cost:** changes made outside the app can take five minutes or a little longer to appear, unless you press Refresh repo.

## 7. The committed search index holds no page bodies

**14 July 2026, 04b8aee.** One campaign's index had reached 9.2 MB and was rewritten on every rebuild. The full text stays in the Markdown files and in SQLite. The index keeps a short excerpt. See [search.ts](../lib/search.ts).

## 6. Generated files are disposable

**July 2026, R1, R2 and R6 in [ROADMAP.md](../ROADMAP.md).** A stale index could make good pages look empty or missing. If an index disagrees with a page, the page wins, and Repair rebuilds the page cache and both indexes. Edits still waiting to sync are kept. See [repair.ts](../lib/repair.ts).

## 5. GitHub is optional

**26 June 2026, d95502c.** Campaign files are reached through one storage interface with two versions, a local folder and GitHub, so someone can start without an account. See [storage.ts](../lib/storage.ts).

## 4. Next.js doesn't cache API routes or run them at build time

**19 June 2026, 9d235f7; 1 July 2026, be2d58e.** Cached reads made saved pages vanish in production, and running routes during the build locked the database.

## 3. Player reads use the campaign's GitHub access

**21 June 2026, 0783123 and de25ee5.** Players don't need a GitHub account. For a GitHub campaign the server reads with the owner's or a GM's connection. See [storage.ts](../lib/storage.ts).

## 2. AI and imported pages wait for approval

**June 2026, 6524890.** AI-created pages and imported drafts normally wait for a GM to review them, as the [README](../README.md) says. The idea is that a GM decides what becomes part of the world (this reason is a guess).

## 1. A campaign is a folder of plain files

**From the start, June 2026, [README.md](../README.md) and [ROADMAP-IDEAS.md](../ROADMAP-IDEAS.md).** You can read and edit a campaign without the app, and leave at any time. The rule is that every feature stores its campaign state there.

**Cost:** this rules out easy options, such as keeping a new feature only in the database.
