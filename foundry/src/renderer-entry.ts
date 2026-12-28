// Everything the Foundry module borrows from the app. Bundled by foundry/build.mjs
// so wiki pages, stat sheets and GM-block stripping behave the same in both places.
export { parsePage, renderMarkdown, stripGmBlocks } from "@/lib/markdown";
export { aliasMapFromPages, resolveTarget } from "@/lib/links";
export { isMutedPage, sanitizeMutedTags } from "@/lib/muted-tags";
export { default as yaml } from "yaml";
