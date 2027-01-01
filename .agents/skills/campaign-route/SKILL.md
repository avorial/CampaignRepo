---
name: campaign-route
description: Implement a signed-in campaign API handler.
---
Use lib/campaign-request.ts for session routes. Choose member or manager explicitly and pass a Zod body schema for JSON writes. Keep owner-only checks where required. Return context.error before accessing storage. Preserve separate API-token routes. Export dynamic = "force-dynamic". Test authorized, missing membership, role denial and invalid input. Run npm run lint and npm test.
