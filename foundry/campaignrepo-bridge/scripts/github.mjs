const API = "https://api.github.com";
const earlier = new Map();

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

  async #api(path, accept = "application/vnd.github+json", send = null) {
    const headers = { Accept: accept };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await this.fetcher(API + path, { headers, cache: "no-store", ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}) }); // browsers would otherwise repeat GitHub's last answer for a minute
    if (response.ok) return response;
    if (send && [403, 404].includes(response.status)) throw new Error("GitHub did not allow this change. The access token needs read and write access to this repository's contents.");
    if (send && [409, 422].includes(response.status)) throw new Error("The wiki changed on GitHub while this was being sent. Nothing was sent. Choose \"Check again\" and retry.");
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

  /**
   * Files added in the last day and week, as path -> "today" or "week". The
   * answer is kept for an hour, because GitHub allows few requests without a token.
   */
  async recentlyAdded(now = Date.now()) {
    const added = new Map();
    for (const [label, days] of [["week", 7], ["today", 1]]) {
      const key = `${this.repo}|${label}`, cached = earlier.get(key);
      let before = cached && now - cached.at < 3600000 ? cached.paths : null;
      if (!before) {
        const until = new Date(now - days * 86400000).toISOString();
        const [commit] = await (await this.#api(`/repos/${this.repo}/commits?sha=${this.commit}&until=${until}&per_page=1`)).json();
        // A wiki younger than this has nothing older to compare with, so nothing stands out as new.
        if (!commit) continue;
        const tree = await (await this.#api(`/repos/${this.repo}/git/trees/${commit.commit.tree.sha}?recursive=1`)).json();
        before = new Set(tree.tree.map((file) => file.path));
        earlier.set(key, { at: now, paths: before });
      }
      for (const path of this.files.keys()) if (!before.has(path)) added.set(path, label);
    }
    return added;
  }

  /**
   * Save changed files as one commit. `changes` maps a path to its new text.
   * Refuses if any of those files changed since this snapshot was read.
   */
  async commitFiles(changes, message, branch) {
    const base = `/repos/${this.repo}`, json = async (response) => (await response).json(), post = (path, body) => json(this.#api(base + path, undefined, { method: "POST", body }));
    const target = (branch || (await json(this.#api(base))).default_branch).split("/").map(encodeURIComponent).join("/");
    const head = (await json(this.#api(`${base}/git/ref/heads/${target}`))).object.sha;
    const tree = (await json(this.#api(`${base}/git/commits/${head}`))).tree.sha;
    const current = new Map((await json(this.#api(`${base}/git/trees/${tree}?recursive=1`))).tree.map((file) => [file.path, file.sha]));
    const moved = [...changes.keys()].filter((path) => current.get(path) !== this.files.get(path));
    if (moved.length) throw new Error(`Changed on GitHub since you opened this window: ${moved.map((path) => path.split("/").at(-1)).join(", ")}. Nothing was sent. Choose "Check again" and retry.`);
    const next = await post("/git/trees", { base_tree: tree, tree: [...changes].map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) });
    const commit = await post("/git/commits", { message, tree: next.sha, parents: [head] });
    await this.#api(`${base}/git/refs/heads/${target}`, undefined, { method: "PATCH", body: { sha: commit.sha, force: false } });
    return commit.sha;
  }

  list(folder, extension) {
    return [...this.files.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith(extension) && !p.slice(folder.length + 1).includes("/"));
  }
}
