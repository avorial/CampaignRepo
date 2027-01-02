# Contributing

How to set up CampaignRepo, change it and check your change. The [README](README.md) covers what the app does and how to run it for real. [docs/architecture.md](docs/architecture.md) explains how it fits together, and [docs/decisions.md](docs/decisions.md) explains why.

## Node version

Use Node 22.13 or later in the 22 line. Node 20.19 or later in the 20 line also works.

Newer versions don't work smoothly yet. `better-sqlite3` 11 has no ready-made build for them, so Node 24 has to compile it, and the install failed on Node 26.

## Set up

You don't need a GitHub token or a connected repository to develop.

```bash
git clone https://github.com/avorial/CampaignRepo.git
cd CampaignRepo
npm ci
npm run dev
```

If you work from a fork, clone your fork instead.

1. Open [http://127.0.0.1:3000](http://127.0.0.1:3000).
2. Sign in as `admin` with the password `admin`.
3. Set a new password when the app asks. It needs at least 8 characters.
4. On the dashboard, open **New campaign**, enter a campaign name, choose a game system and press **Create campaign**.

A new campaign is a local folder by default, at `Campaigns/<name>` in your home folder. To put it somewhere else, set **Folder path** under **Advanced options**. That path is the campaign folder itself, not the folder that holds it.

Accounts and other app data are in `data/campaignrepo.sqlite`. To try something without touching them, point `CAMPAIGNREPO_DB` at another file. `PORT` changes the port from 3000:

```bash
CAMPAIGNREPO_DB=/tmp/scratch.sqlite PORT=3001 npm run dev
```

## Make a change

Tests use Vitest and live in `tests/`. They run against an in-memory database:

```ts
    env: { CAMPAIGNREPO_DB: ":memory:" },
    include: ["tests/**/*.test.ts"],
```

Route tests replace modules such as `@/lib/auth`, `@/lib/db` and `@/lib/storage` with mocks. [tests/pages-route.test.ts](tests/pages-route.test.ts) is an example.

To run one file:

```bash
npx vitest run tests/slug.test.ts
```

## Before a pull request

Run all three:

```bash
npm run typecheck
npm test
CAMPAIGNREPO_DB=:memory: npm run build
```

If you changed a source listed under [Generated files](#generated-files), run its command too and commit the result.

The build uses an in-memory database so that parallel build workers don't lock the same file. The [Dockerfile](Dockerfile) does the same. The command is written for a Unix shell. In another shell, set `CAMPAIGNREPO_DB` to `:memory:` first, then run `npm run build`.

A few tests are slow on a busy machine, so [vitest.config.ts](vitest.config.ts) gives each test and setup hook 30 seconds.

GitHub runs three checks on every pull request, on Node 24: the type check, the tests, and a check that the generated files below match their sources. It also builds the Docker image. A new image is published only after the three checks pass. See [the CI workflow](.github/workflows/ci.yml).

## Generated files

Don't edit these by hand. Change the source and run the command.

| File | Source | Command |
|---|---|---|
| `lib/template-packs.json` | [scripts/build-packs.mjs](scripts/build-packs.mjs) | `node scripts/build-packs.mjs` |
| `foundry/campaignrepo-bridge/scripts/vendor/renderer.mjs` | `lib/markdown.ts` and what [foundry/src/renderer-entry.ts](foundry/src/renderer-entry.ts) imports | `npm run build:foundry` |
| `foundry/campaignrepo-bridge/styles/wiki.css` | `app/globals.css` | `npm run build:foundry` |
| `foundry/campaignrepo-bridge.zip` | `foundry/campaignrepo-bridge/` | `npm run build:foundry` |

For template packs, change the script, not the JSON. [docs/game-systems.md](docs/game-systems.md) has more.

An update to a package such as `marked` can change the Foundry files too. Run `npm run build:foundry` and commit the result.

When a change affects the Foundry module, raise `version` in [module.json](foundry/campaignrepo-bridge/module.json) so Foundry offers the update. The [module's README](foundry/campaignrepo-bridge/README.md) has more.

## Scope

Most tables play in Foundry VTT, and CampaignRepo is for everything between sessions. Initiative trackers, battle maps, fog of war and other parts of a live-play engine are out of scope. Read [the full list](ROADMAP-IDEAS.md) before you start on something in that area.

One rule applies to every feature: it stores its state in the campaign folder as plain files. Accounts and access are separate and stay in the app database.

## Docs

Change the docs in the same pull request as the code. Tests fail when an MCP tool, game system, database table or setting is missing from them. A new environment variable goes in the Configuration table in the README.

- [docs/architecture.md](docs/architecture.md): how the parts fit and where a change goes
- [docs/api.md](docs/api.md): MCP and HTTP
- [docs/game-systems.md](docs/game-systems.md): adding or customising a game system
- [docs/decisions.md](docs/decisions.md): why it is like this
