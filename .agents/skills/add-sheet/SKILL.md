---
name: add-sheet
description: Add a registered campaign character sheet renderer.
---
Follow docs/game-systems.md for the picker, branding and demos. Add a renderer in lib/game-systems/<system>/ following the Alien module. Escape user values through lib/sheet-html.ts. Register its unique block in lib/game-systems/index.ts and test malformed YAML, editing and a demo in tests/. Run npm test and npm run build:foundry. Check both the rendered sheet and the generated module diff.
