"use client";

import { useMemo, useState } from "react";
import { collapseUnchanged, diffLines } from "@/lib/line-diff";
import styles from "./conflict-review.module.css";

type Versions = { slug: string; local: string; remote: string | null; remoteSha: string };

/** Show both versions of a page in conflict. The choices appear only once both are on screen. */
export default function ConflictReview({ campaignId, slug, onResolved }: { campaignId: number; slug: string; onResolved: (message: string) => void }) {
  const [versions, setVersions] = useState<Versions | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const blocks = useMemo(() => versions?.remote == null ? [] : collapseUnchanged(diffLines(versions.local, versions.remote)), [versions]);

  async function load() {
    const res = await fetch(`/api/campaigns/${campaignId}/sync?slug=${encodeURIComponent(slug)}`).catch(() => null);
    const result = await res?.json().catch(() => null);
    if (res?.ok) setVersions(result);
    else setMessage(result?.error || "Could not load both versions.");
  }

  async function choose(resolution: "local" | "remote") {
    if (!versions) return;
    const deleted = versions.remote === null;
    if (resolution === "remote" && !window.confirm(deleted
      ? `Delete ${slug} here too? Your pending edit will be lost.`
      : `Use GitHub's version of ${slug}? Your pending edit will be lost.`)) return;
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/campaigns/${campaignId}/sync`, {
      method: "PATCH",
      body: JSON.stringify({ slug, resolution, remoteSha: versions.remoteSha })
    }).catch(() => null);
    const result = await res?.json().catch(() => null);
    setBusy(false);
    if (result?.ok) {
      onResolved(resolution === "local" ? (deleted ? `Restored ${slug} on GitHub.` : `Kept your edit of ${slug}.`) : (deleted ? `Removed ${slug}.` : `Now using GitHub's version of ${slug}.`));
      return;
    }
    if (result?.changed) await load();
    setMessage(result?.error || "Could not save your choice. Nothing was changed.");
  }

  if (!versions) {
    return (
      <div className={styles.review}>
        <button type="button" className="secondary" onClick={load}>Compare versions</button>
        {message && <p className="error" role="alert">{message}</p>}
      </div>
    );
  }
  const deleted = versions.remote === null;
  return (
    <div className={styles.review}>
      {deleted ? (
        <>
          <p>Your edit:</p>
          <pre className={styles.text} tabIndex={0} aria-label={`Your edit of ${slug}`}>{versions.local}</pre>
        </>
      ) : (
        <div className={styles.scroll} tabIndex={0} role="region" aria-label={`Versions of ${slug}`}>
          <table className={styles.diff}>
            <thead><tr><th scope="col">Your edit</th><th scope="col">On GitHub</th></tr></thead>
            <tbody>
              {blocks.map((block, index) => "skipped" in block ? (
                <tr key={index} className={styles.skipped}><td colSpan={2}>{block.skipped} unchanged line{block.skipped === 1 ? "" : "s"}</td></tr>
              ) : (
                <tr key={index} className={block.same ? undefined : styles.changed}>
                  <td className={block.left === undefined ? styles.absent : undefined}>{block.left}</td>
                  <td className={block.right === undefined ? styles.absent : undefined}>{block.right}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => choose("local")}>{deleted ? "Restore on GitHub" : "Keep my edit"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => choose("remote")}>{deleted ? "Accept deletion" : "Use GitHub's version"}</button>
      </div>
      {message && <p className="error" role="alert">{message}</p>}
    </div>
  );
}
