---
name: verify-ui
description: Check the GM and player surfaces on temporary campaign data.
---
Build with CAMPAIGNREPO_DB=:memory: and npm run build. Install Chromium with npx playwright install chromium or set VERIFY_CHROME=1 to use installed Chrome. Run npm run verify. Inspect verification/gm.png and verification/player.png. Record failures and add assertions for behavior changes. Do not use live campaign data.
