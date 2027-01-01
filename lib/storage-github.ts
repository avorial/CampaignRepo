import type { Campaign } from "@/lib/types";
import { StorageError, type StorageAdapter, type StorageCommit, type StorageDirEntry, type StorageSnapshot, type StorageTextEntry } from "@/lib/storage";
import {
  getContent, getTextFile, getRawFile, putFile, putBase64File, deleteFile,
  listDirectory, listDirectoryTextFiles, commitFiles, ensureFile,
  listFileCommits, listRecentCommits, initializeRepo,
  clearRepositoryTreeCache, directoryEntries, directoryTextEntries, getRepositoryTree,
  type CommitFile, type GitTreeEntry
} from "@/lib/github";

export class GitHubAdapter implements StorageAdapter {
  readonly isLocal = false;

  constructor(protected readonly token: string, protected readonly campaign: Campaign) {}

  async getContent(filePath: string) {
    return getContent(this.token, this.campaign, filePath);
  }

  async getTextFile(filePath: string) {
    return getTextFile(this.token, this.campaign, filePath);
  }

  async getRawFile(filePath: string) {
    return getRawFile(this.token, this.campaign, filePath);
  }

  async listDirectory(dir: string): Promise<StorageDirEntry[]> {
    const entries = await listDirectory(this.token, this.campaign, dir);
    return entries.map((e) => ({ name: e.name, path: e.path, sha: e.sha, type: e.type }));
  }

  async listDirectoryTextFiles(dir: string, extension = ".md"): Promise<StorageTextEntry[]> {
    return listDirectoryTextFiles(this.token, this.campaign, dir, extension);
  }

  async putFile(filePath: string, content: string, message: string, sha?: string): Promise<{ sha: string }> {
    const result = (await putFile(this.token, this.campaign, filePath, content, message, sha)) as any;
    clearRepositoryTreeCache(this.campaign);
    return { sha: result?.content?.sha || "" };
  }

  async putBase64File(filePath: string, base64Content: string, message: string, sha?: string): Promise<{ sha: string }> {
    const result = (await putBase64File(this.token, this.campaign, filePath, base64Content, message, sha)) as any;
    clearRepositoryTreeCache(this.campaign);
    return { sha: result?.content?.sha || "" };
  }

  async deleteFile(filePath: string, message: string, sha: string): Promise<void> {
    await deleteFile(this.token, this.campaign, filePath, message, sha);
    clearRepositoryTreeCache(this.campaign);
  }

  async commitFiles(files: CommitFile[], message: string, expectedHead?: string) {
    const result = await commitFiles(this.token, this.campaign, files, message, expectedHead);
    clearRepositoryTreeCache(this.campaign);
    return result;
  }

  async ensureFile(filePath: string, content: string, message: string): Promise<void> {
    await ensureFile(this.token, this.campaign, filePath, content, message);
  }

  async listFileCommits(filePath: string, perPage = 20): Promise<StorageCommit[]> {
    const commits = await listFileCommits(this.token, this.campaign, filePath, perPage);
    return commits.map((c) => ({
      sha: c.sha,
      url: c.html_url,
      message: c.commit.message.split("\n")[0],
      author: c.commit.author.name,
      date: c.commit.author.date
    }));
  }

  async listRecentCommits(perPage = 30): Promise<StorageCommit[]> {
    const commits = await listRecentCommits(this.token, this.campaign, perPage);
    return commits.map((c) => ({
      sha: c.sha,
      url: c.html_url,
      message: c.commit.message.split("\n")[0],
      author: c.commit.author.name,
      date: c.commit.author.date
    }));
  }

  async initializeRepo(campaign: Campaign): Promise<void> {
    await initializeRepo(this.token, campaign);
  }

  async snapshot(): Promise<StorageSnapshot> {
    const { head, entries } = await getRepositoryTree(this.token, this.campaign);
    return { head, files: new PinnedGitHubAdapter(this.token, this.campaign, head, entries) };
  }
}

/** Reads one commit. The listing is already in memory, so only file text costs a request. */
class PinnedGitHubAdapter extends GitHubAdapter {
  constructor(token: string, campaign: Campaign, private readonly head: string, private readonly entries: GitTreeEntry[]) {
    super(token, campaign);
  }

  async listDirectory(dir: string) { return directoryEntries(this.entries, dir); }
  async listDirectoryTextFiles(dir: string, extension = ".md"): Promise<StorageTextEntry[]> { return directoryTextEntries(this.entries, dir, extension); }
  async getTextFile(filePath: string) {
    if (!this.entries.some(entry => entry.path === filePath && entry.type === "blob")) throw new StorageError(`Not found: ${filePath}`, 404);
    return getTextFile(this.token, { ...this.campaign, branch: this.head }, filePath);
  }
}
