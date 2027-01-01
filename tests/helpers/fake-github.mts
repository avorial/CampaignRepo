import { createHash } from "node:crypto";

type Tree = Map<string, string>;
type Commit = { sha: string; tree: string; parents: string[]; message: string };
export type GitHubRequest = { method: string; path: string };

const hash = (kind: string, data: Buffer | string) => createHash("sha1").update(`${kind} ${Buffer.byteLength(data)}\0`).update(data).digest("hex");
export const gitBlobSha = (text: string) => hash("blob", text);

/**
 * An in-memory GitHub repository behind `fetch`, so tests run the real client.
 * It keeps real blob IDs, commit history and GitHub's rules for stale writes.
 * It is a stand-in: it cannot show how the real service behaves under load.
 */
export class FakeGitHub {
  readonly requests: GitHubRequest[] = [];
  /** Runs before each request. Throw to simulate a network failure. */
  before?: (request: GitHubRequest) => void | Promise<void>;
  /** Runs after a request took effect, before the reply. Throw to lose the reply. */
  after?: (request: GitHubRequest) => void | Promise<void>;
  offline = false;
  rateLimit: { remaining: number; reset: number } | null = null;
  private blobs = new Map<string, Buffer>();
  private trees = new Map<string, Tree>();
  private commits = new Map<string, Commit>();
  private head = "";

  constructor(files: Record<string, string> = {}) {
    this.write(files, "Initial commit");
  }

  /** Commit as somebody outside CampaignRepo. Use null to delete a file. */
  write(files: Record<string, string | null>, message = "External edit") {
    const tree: Tree = new Map(this.tree());
    for (const [path, text] of Object.entries(files)) {
      if (text === null) tree.delete(path);
      else tree.set(path, this.addBlob(Buffer.from(text)));
    }
    this.head = this.addCommit(this.addTree(tree), this.head ? [this.head] : [], message);
    return this.head;
  }

  read(path: string) {
    const sha = this.tree().get(path);
    return sha === undefined ? null : this.blobs.get(sha)!.toString("utf8");
  }

  paths() { return [...this.tree().keys()].sort(); }

  log() {
    const messages: string[] = [];
    for (let commit = this.commits.get(this.head); commit; commit = this.commits.get(commit.parents[0])) messages.push(commit.message);
    return messages;
  }

  writes() { return this.requests.filter(request => request.method !== "GET"); }

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const request = { method: init.method || "GET", path: decodeURIComponent(url.pathname).replace(/^\/repos\/[^/]+\/[^/]+/, "") };
    this.requests.push(request);
    await this.before?.(request);
    if (this.offline) throw new TypeError("fetch failed");
    if (this.rateLimit) {
      return this.reply({ message: "API rate limit exceeded" }, 403);
    }
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const raw = String((init.headers as Record<string, string>)?.Accept).includes("raw");
    const response = this.route(request, url.searchParams, body, raw);
    await this.after?.(request);
    return response;
  };

  private route({ method, path }: GitHubRequest, query: URLSearchParams, body: any, raw: boolean): Response {
    const key = `${method} ${path}`;
    let match: RegExpMatchArray | null;
    if (method === "GET" && path.startsWith("/branches/")) {
      const commit = this.commits.get(this.head)!;
      return this.reply({ commit: { sha: commit.sha, commit: { tree: { sha: commit.tree } } } });
    }
    if (key === "GET /commits") {
      const wanted = query.get("path");
      const found: unknown[] = [];
      for (let commit = this.commits.get(this.head); commit && found.length < Number(query.get("per_page") || 30); commit = this.commits.get(commit.parents[0])) {
        const parent = this.commits.get(commit.parents[0]);
        if (wanted && this.trees.get(commit.tree)!.get(wanted) === (parent && this.trees.get(parent.tree)!.get(wanted))) continue;
        found.push({ sha: commit.sha, html_url: "", commit: { message: commit.message, author: { name: "Tester", date: "2027-01-01T00:00:00Z" } } });
      }
      return this.reply(found);
    }
    if (method === "GET" && path.startsWith("/git/ref/heads/")) return this.reply({ object: { sha: this.head } });
    if (method === "GET" && (match = path.match(/^\/git\/commits\/(.+)$/))) {
      const commit = this.commits.get(match[1]);
      return commit ? this.reply({ sha: commit.sha, tree: { sha: commit.tree } }) : this.missing();
    }
    if (method === "GET" && (match = path.match(/^\/git\/trees\/(.+)$/))) {
      const tree = this.trees.get(match[1]);
      if (!tree) return this.missing();
      const folders = new Set<string>();
      for (const file of tree.keys()) for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) folders.add(file.slice(0, end));
      return this.reply({ sha: match[1], truncated: false, tree: [
        ...[...folders].map(folder => ({ path: folder, type: "tree", sha: hash("tree", folder) })),
        ...[...tree].map(([file, sha]) => ({ path: file, type: "blob", sha, size: this.blobs.get(sha)!.length }))
      ] });
    }
    if (key === "POST /git/blobs") return this.reply({ sha: this.addBlob(Buffer.from(body.content, body.encoding === "base64" ? "base64" : "utf8")) }, 201);
    if (key === "POST /git/trees") {
      const tree: Tree = new Map(this.trees.get(body.base_tree));
      for (const item of body.tree) {
        if (item.sha === null) tree.delete(item.path);
        else tree.set(item.path, item.sha ?? this.addBlob(Buffer.from(item.content)));
      }
      return this.reply({ sha: this.addTree(tree) }, 201);
    }
    if (key === "POST /git/commits") return this.reply({ sha: this.addCommit(body.tree, body.parents, body.message) }, 201);
    if (method === "PATCH" && path.startsWith("/git/refs/heads/")) {
      for (let sha: string | undefined = body.sha; sha !== this.head; sha = this.commits.get(sha!)?.parents[0]) {
        if (!sha) return this.reply({ message: "Update is not a fast forward" }, 422);
      }
      this.head = body.sha;
      return this.reply({ object: { sha: this.head } });
    }
    if ((match = path.match(/^\/contents\/(.+)$/))) return this.contents(method, match[1], query.get("ref"), body, raw);
    return this.reply({ message: `Unexpected request: ${key}` }, 500);
  }

  private contents(method: string, path: string, ref: string | null, body: any, raw: boolean) {
    const commit = this.commits.get(ref || "");
    const sha = (commit ? this.trees.get(commit.tree)! : this.tree()).get(path);
    if (method === "GET") {
      if (!sha) return this.missing();
      const bytes = this.blobs.get(sha)!;
      if (raw) return new Response(new Uint8Array(bytes), { headers: this.headers() });
      return this.reply({ sha, type: "file", content: bytes.length > 1024 * 1024 ? "" : bytes.toString("base64") });
    }
    if (sha && !body.sha) return this.reply({ message: "Invalid request. \"sha\" wasn't supplied." }, 422);
    if (body.sha && body.sha !== sha) return sha ? this.reply({ message: `${path} does not match ${body.sha}` }, 409) : this.missing();
    const text = method === "DELETE" ? null : Buffer.from(body.content, "base64").toString("utf8");
    this.write({ [path]: text }, body.message);
    return this.reply({ content: text === null ? null : { sha: gitBlobSha(text) }, commit: { sha: this.head } });
  }

  private tree(): Tree {
    const commit = this.commits.get(this.head);
    return commit ? this.trees.get(commit.tree)! : new Map();
  }
  private addBlob(bytes: Buffer) {
    const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    this.blobs.set(sha, bytes);
    return sha;
  }
  private addTree(tree: Tree) {
    const sha = hash("tree", JSON.stringify([...tree].sort()));
    this.trees.set(sha, tree);
    return sha;
  }
  private addCommit(tree: string, parents: string[], message: string) {
    const sha = hash("commit", JSON.stringify([tree, parents, message, this.commits.size]));
    this.commits.set(sha, { sha, tree, parents, message });
    return sha;
  }
  private headers() {
    return {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": String(this.rateLimit?.remaining ?? 4999),
      "x-ratelimit-reset": String(this.rateLimit?.reset ?? 1893456000)
    };
  }
  private reply(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...this.headers() } });
  }
  private missing() { return this.reply({ message: "Not Found" }, 404); }
}
