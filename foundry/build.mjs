// Builds the generated parts of the Foundry module and its install zip.
// Run after changing lib/markdown.ts, app/globals.css or anything in campaignrepo-bridge:
//   node foundry/build.mjs
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import postcss from "postcss";
import { build } from "rolldown";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, ".."), mod = path.join(here, "campaignrepo-bridge");
const lf = (text) => text.replace(/\r\n/g, "\n");

await build({
  input: path.join(here, "src/renderer-entry.ts"),
  platform: "browser",
  resolve: { alias: { "@": root } },
  plugins: [{
    name: "browser-shims",
    resolveId(id) {
      if (id === "gray-matter") return path.join(here, "src/gray-matter-shim.ts");
      if (id === "@/lib/storage") return path.join(here, "src/storage-shim.ts");
      return null;
    }
  }],
  // Anything unresolved here is server code that would stop the module loading in a browser.
  onLog(level, log) { if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message); if (level === "warn") console.warn(log.message); },
  output: { file: path.join(mod, "scripts/vendor/renderer.mjs"), format: "esm", minify: true, comments: { legal: true } },
});

/** Wiki styles, confined to imported pages so they cannot restyle Foundry. */
const css = postcss.parse(lf(await readFile(path.join(root, "app/globals.css"), "utf8")));
css.walkAtRules((rule) => { if (["import", "font-face", "keyframes", "page"].includes(rule.name)) rule.remove(); });
css.walkRules((rule) => {
  const scoped = rule.selectors.flatMap((selector) => {
    if (selector === ":root") return [".campaignrepo-page"];
    if (/^(html|body|:root)\b/.test(selector) || selector === "*" || selector.startsWith("::")) return [];
    return [`.campaignrepo-page ${selector}`];
  });
  if (scoped.length) rule.selectors = scoped; else rule.remove();
});
css.walkComments((comment) => comment.remove());
css.walkAtRules((rule) => { if (rule.nodes && !rule.nodes.length) rule.remove(); });
await writeFile(path.join(mod, "styles/wiki.css"), `/* Generated from app/globals.css by foundry/build.mjs. Do not edit. */\n${css.toString().trim()}\n`);

/** A small zip writer with fixed dates, so the same files always give the same zip. */
async function collect(dir) {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collect(full)); else out.push(full);
  }
  return out;
}
const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1, parts = [], central = [];
let offset = 0;
for (const file of await collect(mod)) {
  const name = Buffer.from(path.relative(mod, file).replaceAll("\\", "/")), data = Buffer.from(lf(await readFile(file, "utf8"))), packed = deflateRawSync(data, { level: 9 });
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(8, 4); common.writeUInt16LE(DATE, 8);
  common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(packed.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(name.length, 22);
  parts.push(Buffer.from("PK\x03\x04", "latin1"), common, name, packed);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(offset, 10);
  central.push(Buffer.from("PK\x01\x02", "latin1"), Buffer.from([20, 0]), common, tail, name);
  offset += 30 + name.length + packed.length;
}
const directory = Buffer.concat(central), end = Buffer.alloc(22), count = central.length / 5;
end.write("PK\x05\x06", 0, "latin1"); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
await writeFile(path.join(here, "campaignrepo-bridge.zip"), Buffer.concat([...parts, directory, end]));
console.log(`Built campaignrepo-bridge.zip with ${count} files.`);
