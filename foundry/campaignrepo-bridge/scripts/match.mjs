/** Lowercase, strip accents and punctuation, collapse spaces. */
export function normalizeName(name) {
  return String(name ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’"“”]/g, "")
    .replace(/[^\p{L}\p{N}()]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Zoy (Damon)" -> "zoy". CampaignRepo puts the player's name in brackets. */
export function baseName(name) {
  return normalizeName(String(name ?? "").replace(/\([^)]*\)/g, " ")) || normalizeName(name);
}

/** How well a wiki page matches a document name: 1 is best, 0 is no match. */
function tier(page, name) {
  const full = normalizeName(name), base = baseName(name);
  if (!full) return 0;
  if (normalizeName(page.name) === full) return 1;
  if (baseName(page.name) === base) return 2;
  if (page.aliases.some((alias) => normalizeName(alias) === full)) return 3;
  if (page.aliases.some((alias) => baseName(alias) === base)) return 4;
  return 0;
}

/**
 * Pair documents already in the world with wiki pages by name. A document that
 * fits two pages equally well is reported as ambiguous and never linked.
 */
export function matchByName(pages, docs) {
  const linked = new Map(), ambiguous = new Map();
  for (const doc of docs) {
    const scored = pages.map((page) => ({ page, tier: tier(page, doc.name) })).filter((s) => s.tier);
    if (!scored.length) continue;
    const best = Math.min(...scored.map((s) => s.tier));
    const winners = scored.filter((s) => s.tier === best);
    const target = winners.length === 1 ? linked : ambiguous;
    for (const { page } of winners) target.set(page.slug, [...(target.get(page.slug) ?? []), doc]);
  }
  return { linked, ambiguous };
}
