import { createHash } from "node:crypto";

/** The ID Git gives a file with this text, so versions match before and after upload. */
export function gitBlobSha(text: string) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex");
}
