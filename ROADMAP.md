# CampaignRepo roadmap

## Start here for the Claude handoff

The `claude-handoff` branch combines two feature branches. Continue here to work on both. Do not apply either branch again. This is a development snapshot as of January 1, 2027.

| Ref | Included work |
| --- | --- |
| `main` at `dcdf65a` | [Joel's merged documentation PR](https://github.com/avorial/CampaignRepo/pull/15), documentation tests and dependency cleanup |
| `local-first-saves` at `0ea803c` | SQLite-first page and sheet saves, change detection, timed batches, conflict handling and retries |
| `campaign-guardrails` at `0834a48` | CI, Node 24 Docker builds, player-view and campaign request helpers, Alien renderer pilot, template fixes and browser tests |

Only the first row was on main at handoff. The published Docker image follows main. Build this checkout to test the combined behavior.

**First task:** try the sync changes on a disposable GitHub campaign before merging. Everything below was tested against a simulated GitHub, not the real service. Repeat the [verification steps](README.md#development-commands) after changes. The [guardrails CI run](https://github.com/avorial/CampaignRepo/actions/runs/53197272726) covers the guardrails branch alone.

## Release priorities

1. **Try saves and recovery on real GitHub.** [Recovery tests](tests/save-recovery.test.ts) cover the 15-minute window, undo, Sync now, outages, restarts, a save during upload, lost replies, a moving branch and rate limits. `npm run verify` repeats a conflict and a restart in the built app. Still to do: one pass on a disposable repository.
2. **Extend conflict review.** Health shows both versions and offers keep, use GitHub's, restore or accept deletion. Three-way merges are possible next, because the original text is now kept.
3. **Keep reads consistent.** Lists, pages, search, graph, public site, shares, reviews and MCP now include waiting edits, and hiding a page applies at once. Check organization views and any new reader the same way.
4. **Watch GitHub traffic.** A batch takes about six requests whatever its size, unchanged indexes aren't uploaded, and limits are tracked per credential. Measure a large real campaign, where the first index build reads every page.
5. **Extend the queue deliberately.** Edits to existing pages all use it. Page creation, imports, media, moves, deletions and settings are still direct. Define conflict and recovery behavior before adding each one.

### Storage rules to preserve

- Campaign Markdown, YAML, JSON and media must stay portable. Search and navigation indexes can be rebuilt. Never discard pending SQLite edits during refresh or repair.
- SQLite also holds accounts and permissions. Back it up separately. Local folders need their own persistent volume in Docker.
- Work resumes when the server starts. SQLite leases keep two processes from uploading the same batch, but editing presence is still held in memory.

## Contributor safeguards

[Issue #14](https://github.com/avorial/CampaignRepo/issues/14) proposed nine changes. These are the results on this branch.

| Item | Implemented | Remaining work |
| --- | --- | --- |
| 1. CI | PR checks, generated-file comparisons, Docker build and publishing gate | Verify the combined branch in a PR |
| 2. Runtime | Docker and CI use Node 24, Next.js is locked to 15.5.19, Dependabot is configured | Review dependency updates and native SQLite builds |
| 3. Membership | Campaign creation, role changes, removal and permission tests | Expand ownership-transfer and invitation cases |
| 4. Player tests | Same campaign read as GM and player, including private and unapproved pages | Cover organization views |
| 5. Lint and agents | ESLint checks for API paths, route configuration and helper imports, plus [agent instructions](AGENTS.md) | Tighten TypeScript rules and reduce existing explicit `any` usage |
| 6. Player views | [Shared checks and sanitization](lib/player-view.ts) used by page, graph, public and MCP code | Require sanitized types at every player-facing boundary |
| 7. Game systems | [Alien sheet pilot](lib/game-systems/alien/index.ts) and registry tests | Evaluate the pilot before migrating more systems. Picker, demos and templates still need separate registration |
| 8. API routes | [Request helper](lib/campaign-request.ts) adopted in seven route files | Migrate remaining routes incrementally, preserving token and owner checks |
| 9. Browser verification | Disposable GM and player sign-ins, conflict review, restart recovery, screenshots and PR template | Exercise real content and keyboard controls |

## Game systems

Use the [system-by-system catalog](docs/game-systems.md#systems-and-their-sheets) for exact sheet blocks and starter packs. A renderer alone does not guarantee an editor button, a starter template or full rules support.

- **Tier 1a.** Traveller, D&D, Sword Chronicle, Vampire, Werewolf and Mage have rendered demo sheets. Focus on editing and printing.
- **Tier 1b.** Fate Core, Blades in the Dark, Mothership, Delta Green, Call of Cthulhu, Alien and Cyberpunk RED have rendered demos. Add insert controls and starter sheets.
- **Tier 2.** Dragonbane and Savage Worlds have their own renderers. Pathfinder and Starfinder reuse D&D. The Warhammer games share a renderer. Shadowdark, Mörk Borg and Old-School Essentials use the OSR sheet. Check system-specific vocabulary and calculations. The One Ring still needs a sheet.
- **Tier 3.** Pendragon and Coriolis have dedicated sheets. Dark Ages, Changeling, Demon, Hunter, Mummy and Wraith use the shared World of Darkness sheet. The King in Yellow has a sheet and templates but its demo needs wiring. Reign, Burning Wheel, Fabula Ultima, Candela Obscura, Twilight: 2000, 2300AD and Dune still need renderers.

For each system, verify terminology, provide a filled demo, test rendering and printing, regenerate templates and rebuild Foundry when relevant.

## Later work and history

After reliability work, prioritize accessible mobile controls, an investigation-prep pilot, import previews, collaboration tools and deeper Foundry integration. Revisit Git LFS or object storage when real campaign sizes justify the added complexity.

See [future ideas](ROADMAP-IDEAS.md) for exploratory features and the [previous roadmap](https://github.com/avorial/CampaignRepo/blob/dcdf65ad01a787d784eb3ac48d43850f83eb7f5c/ROADMAP.md) for the R1–R6 plans, shipped milestones, media strategy and detailed backlog.
