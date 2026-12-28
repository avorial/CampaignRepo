import { hash, plainText as plain, stableId } from "./ids.mjs";

const DICE = /^(\d*)d(\d+)$/i;

/** "d66" is read as two digits; everything else is an ordinary roll. */
function formulaFor(header) {
  const match = DICE.exec(header.replace(/\s/g, ""));
  if (!match) return null;
  if (match[2] === "66" && !match[1]) return "1d6*10+1d6";
  return `${match[1] || 1}d${match[2]}`;
}

function rangeFor(cell, sides) {
  const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(cell.replace(/\*/g, "").trim());
  if (!match) return null;
  const read = (text) => sides === 100 && /^0+$/.test(text) ? 100 : Number(text);
  const low = read(match[1]), high = match[2] === undefined ? low : read(match[2]);
  return low <= high ? [low, high] : null;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|(?![^\[]*\]\])/).map((c) => c.trim().replace(/\\\|/g, "|"));

/**
 * Find Markdown tables whose first column is a die (d6, 2d6, d66, d100).
 * `inline` renders one cell of Markdown to HTML.
 */
export function findRollTables(page, markdown, inline, repo) {
  const lines = markdown.split(/\r?\n/), found = [], used = new Map();
  let heading = "", fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced) continue;
    const title = /^#{1,6}\s+(.+?)\s*#*$/.exec(lines[i]);
    if (title) { heading = plain(title[1]); continue; }
    if (!lines[i].trim().startsWith("|") || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) continue;
    const header = cells(lines[i]).map(plain), formula = formulaFor(header[0]);
    const rows = [];
    for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i++) rows.push(cells(lines[i]));
    i--;
    if (!formula || rows.length < 2) continue;
    const sides = Number(DICE.exec(header[0].replace(/\s/g, ""))[2]);
    const results = rows.map((row) => {
      const range = rangeFor(row[0], sides);
      const text = row.slice(1).map((cell, n) => {
        const html = cell && inline(cell);
        return html && header.length > 2 ? `<strong>${header[n + 1]}:</strong> ${html}` : html;
      }).filter(Boolean).join("<br>");
      return range && { range, text };
    });
    if (results.some((r) => !r)) continue;
    const label = header.length === 2 ? header[1] : heading;
    const name = [page.name, label || heading].filter(Boolean).join(": ");
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    found.push({
      id: stableId(repo, "table", page.slug, name, String(count)),
      name: count > 1 ? `${name} (${count})` : name, formula, results, slug: page.slug, hash: hash([name, formula, results])
    });
  }
  return found;
}
