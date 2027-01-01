import { mapWithConcurrency } from "@/lib/concurrency";
import type { StorageAdapter, StorageTextEntry } from "@/lib/storage";

// Git names a file by its content, so text cached under a blob ID cannot go stale.
const blobs = new Map<string, string>();
const MAX_CACHED_CHARACTERS = 20_000_000;
let cachedCharacters = 0;

function remember(sha: string, text: string) {
  if (!/^[0-9a-f]{40}$/.test(sha) || blobs.has(sha)) return;
  blobs.set(sha, text);
  cachedCharacters += text.length;
  for (const [oldest, value] of blobs) {
    if (cachedCharacters <= MAX_CACHED_CHARACTERS) break;
    blobs.delete(oldest);
    cachedCharacters -= value.length;
  }
}

/**
 * Read one listed file. A GitHub listing carries names and versions only, so
 * `text` is null there. Never treat that null as an empty file: writing it back
 * would erase the page.
 */
export async function readListedText(storage: StorageAdapter, entry: StorageTextEntry): Promise<StorageTextEntry & { text: string }> {
  const known = entry.text ?? blobs.get(entry.sha);
  if (known !== undefined) return { ...entry, text: known };
  const file = await storage.getTextFile(entry.path);
  remember(file.sha, file.text);
  return { ...entry, sha: file.sha, text: file.text };
}

/** List a folder together with the text of every file in it, from any storage. */
export async function readDirectoryTexts(storage: StorageAdapter, dir: string, extension = ".md") {
  const entries = await storage.listDirectoryTextFiles(dir, extension);
  return mapWithConcurrency(entries, 6, entry => readListedText(storage, entry));
}
