# CampaignRepo

- Use Node 24 and npm ci. Run npm run typecheck, npm run lint and npm test. Build with CAMPAIGNREPO_DB=:memory: and npm run build. Run npm run verify after a build.
- Keep portable content in campaign files. Use storage adapters for GitHub and disk. Preserve unsynced edits during refresh and repair.
- Use lib/player-view.ts to filter player responses on the server. Exercise both GM and player roles.
- Use lib/campaign-request.ts on session routes. Check owner privileges separately where needed.
- Edit scripts/build-packs.mjs for template changes. Regenerate with node scripts/build-packs.mjs. Rebuild Foundry after renderer or CSS changes.
- Keep behavior changes, regression tests and relevant docs together. See CONTRIBUTING.md.
