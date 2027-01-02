import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": path.resolve(__dirname, ".") }
  },
  test: {
    environment: "node",
    // Force an isolated in-memory database when lib/db.ts is imported.
    env: { CAMPAIGNREPO_DB: ":memory:" },
    include: ["tests/**/*.test.ts"],
    // A few tests and setup hooks take over 10 seconds on a busy machine.
    testTimeout: 30000,
    hookTimeout: 30000
  }
});
