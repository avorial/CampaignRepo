import { hash, plainText, stableId } from "./ids.mjs";
import { findRollTables } from "./tables.mjs";

export const ACTOR_TYPES = ["character", "npc", "creature", "vehicle"];
const MEDIA_ROOT = "campaignrepo";
/** What a stat block says that Foundry would use, so notes and portraits do not count as new stats. */
const STAT_KEYS = ["species", "speciesTraits", "traits", "career", "rank", "homeworld", "age", "credits", "characteristics", "skills", "weapons", "armour", "equipment", "gear", "items"];
const statsHash = ({ sheet, ship }) => sheet ? hash(STAT_KEYS.map((key) => sheet[key] ?? null)) : ship ? hash(ship) : null;

export const repoFolder = (repo) => `${MEDIA_ROOT}/${repo.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`;

/** Where a wiki media file is stored in Foundry's data folder. */
export function mediaTarget(repo, path) {
  const clean = path.replace(/\//g, "__").replace(/[^\w.-]+/g, "-");
  // Two names that clean up to the same thing must not share a file.
  const name = clean === path ? clean : clean.replace(/(\.[^.]*)?$/, (ext) => `-${hash(path).slice(0, 6)}${ext}`);
  return `${repoFolder(repo)}/${name}`;
}

const stripPrefix = (path) => String(path).trim().replace(/^\/?wiki\/media\//, "").replace(/^\//, "");
const safeDecode = (path) => { try { return decodeURIComponent(path); } catch { return path; } };
const escapeHtml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const wrap = (html) => `<div class="campaignrepo-page"><div class="preview">${html.trim()}</div></div>`;

/** Every `:::gm` and `:::secret` block, labelled with the heading it sat under. */
export function extractGmNotes(body) {
  const notes = [];
  for (const match of body.matchAll(/:::(gm|secret\s+group="([^"]+)")\s*([\s\S]*?):::/g)) {
    const headings = [...body.slice(0, match.index).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)];
    notes.push({ under: plainText(headings.at(-1)?.[1] ?? ""), group: match[2] ?? "", markdown: match[3].trim() });
  }
  return notes.filter((note) => note.markdown);
}

/**
 * Read a campaign snapshot into plain lists of scenes, actors, items, journals
 * and tables. `wiki` is the bundled CampaignRepo renderer. Nothing here touches
 * Foundry, so all of it can be tested outside the game.
 */
export async function buildCatalog(snapshot, wiki, readAll) {
  const { repo, files } = snapshot, warnings = [];
  const pagePaths = snapshot.list("wiki/pages", ".md"), mapPaths = snapshot.list("wiki/maps", ".json");
  if (!pagePaths.length) throw new Error(`${repo} has no wiki pages, so it does not look like a CampaignRepo campaign.`);
  const hasConfig = files.has("wiki/campaign.yaml");
  let added = new Map();
  try { added = await snapshot.recentlyAdded?.() ?? added; }
  catch (error) { console.warn("campaignrepo-bridge | could not tell which pages are new", error); }
  const texts = await readAll([...pagePaths, ...mapPaths, ...(hasConfig ? ["wiki/campaign.yaml"] : [])]);

  let config = {};
  try { config = hasConfig ? wiki.yaml.parse(texts.get("wiki/campaign.yaml")) ?? {} : {}; }
  catch { warnings.push("wiki/campaign.yaml could not be read, so its settings were ignored."); }
  const muted = wiki.sanitizeMutedTags(config.mutedTags);

  const parsed = [];
  for (const path of pagePaths) {
    const slug = path.slice("wiki/pages/".length, -3);
    try { parsed.push(wiki.parsePage(slug, texts.get(path))); }
    catch (error) { warnings.push(`${slug} was skipped: its header could not be read (${String(error.message).split("\n")[0]}).`); }
  }

  const aliasMap = wiki.aliasMapFromPages(parsed);
  const bySlug = new Map(parsed.map((page) => [page.slug, page]));
  const isPublic = (page) => page.frontmatter.visibility === "players" && page.frontmatter.approvalStatus === "approved";
  const entryId = (slug) => stableId(repo, "journal", slug), mainPageId = (slug) => stableId(repo, "page", slug);

  /** Returns the repo path of a wiki image, or null when it is not in the repo. */
  const mediaPath = (reference) => {
    const rel = stripPrefix(reference);
    return [rel, safeDecode(rel)].map((p) => `wiki/media/${p}`).find((p) => files.has(p)) ?? null;
  };

  function render(markdown, slug, media) {
    const html = wiki.renderMarkdown(markdown, "player",
      (target) => {
        const found = wiki.resolveTarget(aliasMap, target);
        return { href: `#cr:${encodeURIComponent(found)}`, missing: !bySlug.has(found) };
      },
      (reference) => {
        const path = mediaPath(reference);
        if (!path) { warnings.push(`${slug} uses ${reference}, which is not in wiki/media.`); return reference; }
        media.add(path);
        return mediaTarget(repo, path.slice("wiki/media/".length));
      },
      (target) => {
        // An embed must never pull a hidden page into text players can read.
        const page = bySlug.get(wiki.resolveTarget(aliasMap, target));
        return page && isPublic(page) ? page.content : null;
      });
    return html
      .replace(/<a class="wiki-link missing"[^>]*>([\s\S]*?)<\/a>/g, '<span class="wiki-link missing">$1</span>')
      .replace(/<a class="wiki-link" href="#cr:([^"#]+)(#[^"]*)?">([\s\S]*?)<\/a>/g, (_m, target, anchor, label) => {
        const to = decodeURIComponent(target);
        return `@UUID[JournalEntry.${entryId(to)}.JournalEntryPage.${mainPageId(to)}${anchor ?? ""}]{${label.replace(/[{}]/g, "")}}`;
      })
      // Links to other files in the repo only work on GitHub.
      .replace(/<a ([^>]*?)href="((?:\.\.?\/|\/?wiki\/)[^"#]*)([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g, (_m, before, href, rest, after, label) => {
        const path = new URL(href, "http://repo/wiki/pages/").pathname.slice(1);
        return files.has(safeDecode(path)) ? `<a ${before}href="https://github.com/${repo}/blob/HEAD/${path}${rest}"${after}>${label}</a>` : label;
      })
      // Sheets are for reading here; rolls belong to the game system.
      .replace(/ data-(?:roll|mod|label)="[^"]*"/g, "")
      .replace(/Click a value to roll 2D6 \+ that DM| · Click to roll/g, "");
  }

  const pages = parsed.map((page) => {
    const { frontmatter: fm, slug } = page, media = new Set();
    // Foundry prints the page title itself, so drop a matching first heading.
    const body = page.content.replace(/^\s*#\s+(.+?)\s*(?:\r?\n|$)/, (line, title) => title.trim() === fm.name.trim() ? "" : line);
    const visibleBody = wiki.stripGmBlocks(body);
    const openSheet = readBlock("traveller-sheet", visibleBody, wiki, slug, warnings);
    // Stats kept in a GM block still fill the actor, which only the GM can open.
    const sheet = openSheet ?? readBlock("traveller-sheet", body, wiki, slug, warnings);
    const openShip = readBlock("traveller-ship", visibleBody, wiki, slug, warnings), ship = openShip ?? readBlock("traveller-ship", body, wiki, slug, warnings);
    const cover = fm.cover && !/^https?:/i.test(fm.cover) ? mediaPath(fm.cover) : null;
    let playerHtml = render(body, slug, media);
    if (cover && !visibleBody.includes(cover.slice("wiki/media/".length))) {
      media.add(cover);
      playerHtml = `<p><img src="${mediaTarget(repo, cover.slice("wiki/media/".length))}" alt="${escapeHtml(fm.name)}"></p>${playerHtml}`;
    }
    const gmHtml = extractGmNotes(body).map((note) => {
      const label = [note.under, note.group && `Secret: ${note.group}`].filter(Boolean).join(" - ");
      return `${label ? `<h3>${escapeHtml(label)}</h3>` : ""}${render(note.markdown, slug, media)}`;
    }).join("<hr>");
    const bodyImage = /!\[[^\]]*\]\((\/?wiki\/media\/[^)\s]+\.(?:png|jpe?g|webp|gif|svg))\)/i.exec(visibleBody)?.[1];
    const portrait = cover ?? [openSheet?.portrait, bodyImage].filter(Boolean).map(mediaPath).find(Boolean) ?? null;
    return {
      slug, name: fm.name, type: fm.category, tags: fm.tags ?? [], aliases: fm.aliases ?? [], summary: fm.summary ?? "",
      visible: isPublic(page), approved: fm.approvalStatus === "approved",
      muted: wiki.isMutedPage(fm.tags, fm.category, muted),
      sheet, ship, openStats: Boolean(openSheet ?? openShip), portrait, media: [...media], body, added: added.get(`wiki/pages/${slug}.md`) ?? null,
      playerHtml: wrap(playerHtml || "<p></p>"), gmHtml: gmHtml && wrap(gmHtml),
      entryId: entryId(slug), pageId: mainPageId(slug), gmPageId: stableId(repo, "gm-notes", slug)
    };
  });

  const journals = pages.map((page) => ({ ...page, hash: hash([page.name, page.playerHtml, page.gmHtml, page.visible]),
    parts: { name: page.name, text: hash(page.playerHtml), gm: page.gmHtml ? hash(page.gmHtml) : null, visible: page.visible } }));
  // A page that only lists people is worth reading, but it is not somebody to put on a map.
  const isPerson = (type) => type === "npc" || type === "character";
  const childCount = new Map();
  for (const { frontmatter: fm } of parsed) {
    if (fm.parent && isPerson(fm.category)) { const at = wiki.resolveTarget(aliasMap, String(fm.parent)); childCount.set(at, (childCount.get(at) ?? 0) + 1); }
  }
  const isGroup = (page) => isPerson(page.type) && !page.sheet && (page.tags.includes("roster") || (childCount.get(page.slug) ?? 0) >= 2);
  const documentEntry = (kind) => (page) => ({
    ...page, id: stableId(repo, kind, page.slug),
    img: page.portrait && mediaTarget(repo, page.portrait.slice("wiki/media/".length)),
    media: page.portrait ? [page.portrait] : [],
    parts: { name: page.name, summary: page.summary, picture: page.portrait ? files.get(page.portrait) : null, stats: kind === "actor" ? statsHash(page) : null },
    // "stats" marks a page that has gained a stat block, so blank actors are offered it.
    hash: hash([page.name, page.summary, page.portrait && files.get(page.portrait), ...(kind === "actor" && (page.sheet || page.ship) ? ["stats"] : [])])
  });

  const tables = pages.flatMap((page) => findRollTables(page, page.body.replace(/:::(?:gm|secret[^\n]*)?/g, ""),
    (cell) => render(cell, page.slug, new Set()).replace(/^\s*<p>([\s\S]*?)<\/p>\s*$/, "$1").trim(), repo).map((table) => ({ ...table, added: page.added })));

  const scenes = [];
  for (const path of mapPaths) {
    const slug = path.slice("wiki/maps/".length, -5);
    try {
      const map = JSON.parse(texts.get(path)), image = mediaPath(map.image ?? "");
      if (!image) { warnings.push(`Map ${slug} was skipped: its image is not in wiki/media.`); continue; }
      const seen = new Map();
      const pins = (map.pins ?? []).map((pin) => {
        const page = pin.pageSlug ? bySlug.get(wiki.resolveTarget(aliasMap, pin.pageSlug)) : null;
        const key = `${pin.pageSlug || ""}|${pin.label || ""}`, count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        return { id: stableId(repo, "pin", slug, key, String(count)), x: pin.x, y: pin.y, slug: page?.slug ?? null,
          label: pin.label || page?.frontmatter.name || "" };
      });
      scenes.push({ slug, name: map.name || slug, id: stableId(repo, "scene", slug), levelId: stableId(repo, "level", slug), aliases: [], pins,
        img: mediaTarget(repo, image.slice("wiki/media/".length)), media: [image], hash: hash([map.name, pins, files.get(image)]),
        added: added.get(path) ?? null, parts: { name: map.name || slug, pins: hash(pins), map: files.get(image) } });
    } catch (error) { warnings.push(`Map ${slug} was skipped: ${error.message}`); }
  }

  return {
    repo, name: config.name || repo.split("/")[1], commit: snapshot.commit, warnings: [...new Set(warnings)], scenes, journals, tables,
    actors: pages.filter((p) => ACTOR_TYPES.includes(p.type) && !isGroup(p)).map(documentEntry("actor")),
    items: pages.filter((p) => p.type === "item").map(documentEntry("item"))
  };
}

function readBlock(fence, body, wiki, slug, warnings) {
  const block = new RegExp(`\`\`\`${fence}\\s*\\n([\\s\\S]*?)\`\`\``).exec(body);
  if (!block) return null;
  try { return wiki.yaml.parse(block[1]) ?? null; }
  catch (error) {
    warnings.push(`${slug} has a stat block that could not be read (${String(error.message).split("\n")[0]}).`);
    return null;
  }
}
