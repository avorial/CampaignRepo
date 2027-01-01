import parser from "@typescript-eslint/parser";
import next from "@next/eslint-plugin-next";

// Shrink this list as the remaining routes migrate. Token and session routes differ.
const legacy = new Set([
  "admin/invites",
  "admin/members",
  "admin/reviews",
  "ai-chat",
  "ai-settings",
  "boards",
  "calendar",
  "dashboard",
  "demo",
  "export",
  "family-trees",
  "fork-proposals",
  "generate",
  "graph",
  "imports/characters/diff",
  "imports/characters",
  "imports/csv",
  "imports/foundry-actors",
  "imports/google-docs",
  "imports/journals",
  "imports/legendkeeper",
  "imports/notion",
  "imports/obsidian",
  "imports/onenote",
  "imports/roll20",
  "imports/worldanvil",
  "lexicon",
  "manuscripts/[slug]",
  "manuscripts",
  "maps",
  "media/[...path]",
  "media",
  "migrate-to-github",
  "muted-tags",
  "pages/[slug]/history",
  "pages/[slug]/presence",
  "pages/[slug]/relationships",
  "pages/[slug]",
  "pages/[slug]/share",
  "pages/[slug]/sheet",
  "pages/[slug]/watch",
  "pages/bulk",
  "pages",
  "public",
  "quests/[slug]",
  "quests/[slug]/share",
  "quests",
  "repair",
  "search-index",
  "sessions/[slug]",
  "sessions",
  "suggestions",
  "sync",
  "templates",
  "theme"
]);
const contracts = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const path = context.filename.replaceAll("\\", "/");
    return {
      Program(node) {
        if (!path.includes("/app/api/") || !path.endsWith("/route.ts")) return;
        const dynamic = node.body.some(stmt =>
          stmt.type === "ExportNamedDeclaration" && stmt.declaration?.declarations?.some(
            item => item.id.name === "dynamic" && item.init?.value === "force-dynamic"));
        if (!dynamic) context.report({ node, message: 'Export dynamic = "force-dynamic" on API routes.' });
        const feature = path.split("/app/api/campaigns/[id]/")[1]?.replace(/\/route\.ts$/, "");
        if (feature && !legacy.has(feature) && !node.body.some(stmt =>
          stmt.type === "ImportDeclaration" && stmt.source.value === "@/lib/campaign-request")) {
          context.report({ node, message: "Use campaignRequest for new campaign routes." });
        }
      },
      CallExpression(node) {
        if (node.callee.name !== "fetch") return;
        const arg = node.arguments[0];
        const prefix = arg?.type === "TemplateLiteral" ? arg.quasis[0].value.cooked : arg?.value;
        if (typeof prefix === "string" && prefix.startsWith("/campaigns/")) {
          context.report({ node, message: "Fetch campaign data from /api/campaigns/." });
        }
      }
    };
  }
};

export default [{
  files: ["app/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
  languageOptions: { parser },
  linterOptions: { reportUnusedDisableDirectives: "off" },
  plugins: { "@next/next": next, campaign: { rules: { contracts } } },
  rules: {
    "campaign/contracts": "error",
    "no-dupe-else-if": "error",
    "no-async-promise-executor": "error",
    "no-unreachable": "error",
    "no-unsafe-finally": "error"
  }
}];
