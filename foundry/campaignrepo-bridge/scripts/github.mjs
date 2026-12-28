const API = "https://api.github.com";

/** Accepts "owner/repo", a GitHub URL, or a URL ending in /tree/<branch>. */
export function parseRepo(input) {
  const text = String(input ?? "").trim().replace(/^git@github\.com:/, "").replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "");
  const match = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/(.+?))?\/?$/.exec(text);
  return match ? { repo: `${match[1]}/${match[2]}`, branch: match[3] ?? "" } : null;
}

/** Run `work` over `items` a few at a time, keeping results in order. */
export async function pooled(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await work(items[i], i); }
  }));
  return results;
}

/** Read-only view of one commit of a campaign repository. */
export class RepoSnapshot {
  static async open({ repo, branch, token, fetcher = globalThis.fetch.bind(globalThis) }) {
    const snapshot = new RepoSnapshot();
    Object.assign(snapshot, { repo, token, fetcher });
    const commit = await (await snapshot.#api(`/repos/${repo}/commits/${encodeURIComponent(branch || "HEAD")}`)).json();
    snapshot.commit = commit.sha;
    const tree = await (await snapshot.#api(`/repos/${repo}/git/trees/${commit.commit.tree.sha}?recursive=1`)).json();
    if (tree.truncated) throw new Error("This repository is too large for GitHub to list in one request.");
    snapshot.files = new Map(tree.tree.filter((f) => f.type === "blob").map((f) => [f.path, f.sha]));
    return snapshot;
  }

  async #api(path, accept = "application/vnd.github+json") {
    const headers = { Accept: accept };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await this.fetcher(API + path, { headers });
    if (response.ok) return response;
    if (response.status === 401) throw new Error("GitHub rejected the access token.");
    if (response.status === 403 || response.status === 429) throw new Error("GitHub's hourly request limit was reached. Wait a while, or add an access token.");
    if (response.status === 404 || response.status === 422) throw new Error(`Could not find ${this.repo} or that branch. Private repositories need an access token.`);
    throw new Error(`GitHub answered with error ${response.status}.`);
  }

  /** Addressed by commit, so GitHub's five-minute cache can never serve an old page. */
  rawUrl(path) {
    return `https://raw.githubusercontent.com/${this.repo}/${this.commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
  }

  async #file(path) {
    if (this.token) return this.#api(`/repos/${this.repo}/git/blobs/${this.files.get(path)}`, "application/vnd.github.raw+json");
    const response = await this.fetcher(this.rawUrl(path));
    if (!response.ok) throw new Error(`Could not read ${path} (error ${response.status}).`);
    return response;
  }

  async text(path) { return (await this.#file(path)).text(); }
  async blob(path) { return (await this.#file(path)).blob(); }

  list(folder, extension) {
    return [...this.files.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith(extension) && !p.slice(folder.length + 1).includes("/"));
  }
}
