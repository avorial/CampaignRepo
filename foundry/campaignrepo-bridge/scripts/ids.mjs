export const MODULE_ID = "campaignrepo-bridge";

/** 128-bit non-cryptographic hash (cyrb128) as four unsigned integers. */
function hash128(text) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  return [h1 >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

export function hash(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return hash128(text).map((n) => n.toString(16).padStart(8, "0")).join("");
}

/**
 * A stable 16-character Foundry document id. The same wiki page always maps to
 * the same document, so links between pages resolve before the target exists
 * and importing twice can never create duplicates.
 */
export function stableId(...parts) {
  return hash128(parts.join("\u0000")).map((n) => n.toString(36).padStart(7, "0").slice(-4)).join("");
}

/** Heading text without link brackets or emphasis marks. */
export const plainText = (text) => String(text).replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1").replace(/[*_`]/g, "").trim();
