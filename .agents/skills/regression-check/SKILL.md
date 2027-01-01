---
name: regression-check
description: Turn a recurring CampaignRepo mistake into an automated check.
---
Reproduce the failure with a minimal fixture. Prefer a shared type or helper for invariants. Use an ESLint rule for a recognizable syntax error and Vitest for behavior. Confirm failure on the original example and success on a valid counterpart. Run npm run lint and npm test.
