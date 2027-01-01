# CampaignRepo roadmap

## Start here for the Claude handoff

The `claude-handoff` branch combines two feature branches. Continue here to work on both. Do not apply either branch again. This is a development snapshot as of January 1, 2027.

| Ref | Included work |
| --- | --- |
| `main` at `dcdf65a` | [Joel's merged documentation PR](https://github.com/avorial/CampaignRepo/pull/15), documentation tests and dependency cleanup |
| `local-first-saves` at `0ea803c` | SQLite-first page and sheet saves, change detection, timed batches, conflict handling and retries |
| `campaign-guardrails` at `0834a48` | CI, Node 24 Docker builds, player-view and campaign request helpers, Alien renderer pilot, template fixes and browser tests |

Only the first row was on main at handoff. The published Docker image follows main. Build this checkout to test the combined behavior.

**First task:** verify recovery with a disposable GitHub campaign before merging the sync changes. Local tests use simulated GitHub storage. The combined checkout passed 394 tests, lint, a production build and GM/player browser checks. Repeat the [verification steps](README.md#development-commands) after changes. The [guardrails CI run](https://github.com/avorial/CampaignRepo/actions/runs/53197272726) covers the guardrails branch alone.

## Release priorities

1. **Verify saves and recovery.** Edit a page twice, then edit its sheet. Check that the first change anchors a 15-minute window and later saves do not extend it. Revert the batch and confirm zero upload requests. Try **Sync now**, an outage, a restart and a second save during upload. Confirm the newest edit survives. Start with [the queue](lib/sync-queue.ts) and [its integration tests](tests/local-first.test.ts).
2. **Finish conflict review.** Show both versions in Health before asking the GM to choose. A previously synced file deleted on GitHub currently stays pending. Offer explicit restore or accept-deletion actions. Test both choices and rebuild affected indexes. Preserve the original text if adding three-way merges.
3. **Make reads consistent.** Compare GM, player, public preview, search, review and organization views while edits are pending. Test revoked visibility and approvals before index rebuilds. Keep GM content out of player responses.
4. **Reduce GitHub traffic.** Measure requests per batch, including the separate index commit. Avoid uploading unchanged snapshots. Evaluate combining index and page commits. Track retries and rate limits across campaigns sharing credentials.
5. **Extend the queue deliberately.** Page creation, imports, bulk edits and MCP writes still use direct storage. Define conflict and recovery behavior before adding each writer. Treat media, moves, deletions and settings separately.

### Storage rules to preserve

- Campaign Markdown, YAML, JSON and media must stay portable. Search and navigation indexes can be rebuilt. Never discard pending SQLite edits during refresh or repair.
- SQLite also holds accounts and permissions. Back it up separately. Local folders need their own persistent volume in Docker.
- Recovery after a restart depends on a page-list request. Background timers assume one server process. Add startup recovery and cross-process coordination before running multiple workers.

## Contributor safeguards

[Issue #14](https://github.com/avorial/CampaignRepo/issues/14) proposed nine changes. These are the results on this branch.

| Item | Implemented | Remaining work |
| --- | --- | --- |
| 1. CI | PR checks, generated-file comparisons, Docker build and publishing gate | Verify the combined branch in a PR |
| 2. Runtime | Docker and CI use Node 24, Next.js is locked to 15.5.19, Dependabot is configured | Review dependency updates and native SQLite builds |
| 3. Membership | Campaign creation, role changes, removal and permission tests | Expand ownership-transfer and invitation cases |
| 4. Player tests | Same campaign read as GM and player, including private and unapproved pages | Check pending edits across every reader |
| 5. Lint and agents | ESLint checks for API paths, route configuration and helper imports, plus [agent instructions](AGENTS.md) | Tighten TypeScript rules and reduce existing explicit `any` usage |
| 6. Player views | [Shared checks and sanitization](lib/player-view.ts) used by page, graph, public and MCP code | Require sanitized types at every player-facing boundary |
| 7. Game systems | [Alien sheet pilot](lib/game-systems/alien/index.ts) and registry tests | Evaluate the pilot before migrating more systems. Picker, demos and templates still need separate registration |
| 8. API routes | [Request helper](lib/campaign-request.ts) adopted in seven route files | Migrate remaining routes incrementally, preserving token and owner checks |
| 9. Browser verification | Disposable GM and player sign-ins, screenshots and PR template | Exercise real content, keyboard controls, narrow screens and recovery flows |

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
