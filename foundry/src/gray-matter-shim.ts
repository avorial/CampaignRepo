// gray-matter needs Node's Buffer. The module only ever reads frontmatter, so a
// small browser-safe stand-in replaces it inside the bundle.
import yaml from "yaml";

export default function matter(text: string): { data: Record<string, unknown>; content: string } {
  const source = text.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { data: {}, content: source };
  const data = yaml.parse(match[1]);
  return { data: data && typeof data === "object" ? data : {}, content: source.slice(match[0].length) };
}

matter.stringify = () => {
  throw new Error("Writing pages is not supported in the Foundry module.");
};
