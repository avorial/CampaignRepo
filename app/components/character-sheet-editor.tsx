"use client";

import { useEffect, useState } from "react";
import { Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import YAML from "yaml";

const fieldLabel = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, character => character.toUpperCase());
function blank(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blank(item)]));
  return typeof value === "number" ? 0 : typeof value === "boolean" ? false : "";
}

function Fields({ value, label, onChange }: { value: unknown; label: string; onChange: (value: unknown) => void }) {
  if (Array.isArray(value)) return <fieldset className="sheet-edit-fields"><legend>{fieldLabel(label)}</legend>
    {value.map((item, index) => <div className="sheet-edit-array-row" key={index}>
      <Fields label={`${label} ${index + 1}`} value={item} onChange={next => onChange(value.map((old, i) => i === index ? next : old))} />
      <button type="button" className="icon-button" title={`Remove ${label} ${index + 1}`} aria-label={`Remove ${label} ${index + 1}`} onClick={() => onChange(value.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
    </div>)}
    <button type="button" onClick={() => onChange([...value, value.length ? blank(value[0]) : ""])}><Plus size={16} />Add {fieldLabel(label)}</button>
  </fieldset>;
  if (value && typeof value === "object") return <fieldset className="sheet-edit-fields"><legend>{fieldLabel(label)}</legend>
    {Object.entries(value).map(([key, item]) => <Fields key={key} label={key} value={item} onChange={next => onChange({ ...value, [key]: next })} />)}
  </fieldset>;
  if (typeof value === "boolean") return <label className="check"><input type="checkbox" checked={value} onChange={event => onChange(event.target.checked)} />{fieldLabel(label)}</label>;
  if (typeof value === "number") return <label>{fieldLabel(label)}<input aria-label={fieldLabel(label)} type="number" value={value} onChange={event => { if (event.target.value !== "" && Number.isFinite(event.target.valueAsNumber)) onChange(event.target.valueAsNumber); }} /></label>;
  const text = value == null ? "" : String(value);
  return <label>{fieldLabel(label)}{text.includes("\n") || text.length > 100 || /notes|history|business|background/i.test(label)
    ? <textarea aria-label={fieldLabel(label)} rows={4} value={text} onChange={event => onChange(event.target.value)} />
    : <input aria-label={fieldLabel(label)} value={text} onChange={event => onChange(event.target.value)} />}</label>;
}

function SegmentFields({ content, onChange, index }: { content: string; onChange: (value: string) => void; index: number }) {
  const matches = [...content.matchAll(/```([a-z0-9-]+-sheet)[ \t]*\r?\n([\s\S]*?)```/g)];
  const nodes = [];
  let from = 0;
  for (const [sheetIndex, match] of matches.entries()) {
    const start = match.index!;
    const end = start + match[0].length;
    const before = content.slice(from, start);
    if (before.trim()) {
      const textFrom = from;
      nodes.push(<label key={`text-${sheetIndex}`}>Character notes {index + 1}<textarea aria-label={`Character notes ${index + 1}`} rows={5} value={before} onChange={event => onChange(content.slice(0, textFrom) + event.target.value + content.slice(start))} /></label>);
    }
    try {
      const value: unknown = YAML.parse(match[2]);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid sheet fields");
      nodes.push(<Fields key={`sheet-${sheetIndex}`} label={`Character sheet ${sheetIndex + 1}`} value={value} onChange={next => onChange(content.slice(0, start) + "```" + match[1] + "\n" + YAML.stringify(next) + "```" + content.slice(end))} />);
    } catch {
      nodes.push(<label key={`source-${sheetIndex}`}>Sheet source<textarea rows={12} value={match[0]} onChange={event => onChange(content.slice(0, start) + event.target.value + content.slice(end))} /></label>);
    }
    from = end;
  }
  const tail = content.slice(from);
  if (tail.trim() || !matches.length) nodes.push(<label key="tail">Character notes {index + 1}<textarea aria-label={`Character notes ${index + 1}`} rows={6} value={tail} onChange={event => onChange(content.slice(0, from) + event.target.value)} /></label>);
  return <>{nodes}</>;
}

export default function CharacterSheetEditor({ campaignId, slug, onClose, onSaved }: { campaignId: number; slug: string; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<{ name: string; version: string; segments: string[]; properties: Record<string, unknown> } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = `campaignrepo:sheet-draft:${campaignId}:${slug}`;
  useEffect(() => {
    let active = true;
    fetch(`/api/campaigns/${campaignId}/pages/${slug}/sheet`, { cache: "no-store" }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not open your sheet.");
      if (!active) return;
      try {
        const saved = sessionStorage.getItem(key);
        if (saved) {
          const previous = JSON.parse(saved);
          if (Array.isArray(previous.segments) && typeof previous.version === "string" && previous.properties && typeof previous.properties === "object") {
            setDraft(previous);
            setDirty(true);
            if (previous.version !== result.version) setMessage("Your retained draft uses an older sheet version. It cannot overwrite newer changes.");
            return;
          }
        }
      } catch { /* Storage may be disabled. */ }
      setDraft(result);
    }).catch(error => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [campaignId, slug, key]);
  useEffect(() => {
    if (!dirty || !draft) return;
    try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch { /* In-memory editing still works. */ }
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, dirty, key]);
  function close() {
    if (dirty && !window.confirm("Close without saving? Your draft will remain in this browser.")) return;
    onClose();
  }
  async function discardDraft() {
    if (dirty && !window.confirm("Discard your draft and load the current sheet?")) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/pages/${slug}/sheet`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not reload your sheet.");
      try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
      setDraft(result);
      setDirty(false);
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not reload your sheet."); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/pages/${slug}/sheet`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: draft.version, segments: draft.segments, properties: draft.properties }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save your sheet.");
      try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
      setDirty(false);
      setDraft({ ...draft, version: result.version });
      setMessage(result.syncPending ? "Saved locally. Git sync is queued." : "Sheet saved.");
      onSaved();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save your sheet."); }
    finally { setBusy(false); }
  }
  return <section className="character-sheet-editor" aria-label="Edit character sheet">
    <div className="sheet-edit-toolbar"><h2>{draft?.name || "Character sheet"}</h2><button type="button" disabled={busy || !dirty} onClick={save}><Save size={16} />{busy ? "Saving..." : "Save sheet"}</button><button type="button" className="icon-button" title="Discard draft and reload" aria-label="Discard draft and reload" disabled={busy} onClick={discardDraft}><RotateCcw size={18} /></button><button type="button" className="icon-button" title="Close sheet editor" aria-label="Close sheet editor" disabled={busy} onClick={close}><X size={18} /></button></div>
    {message && <p role="status">{message}</p>}
    {!draft && !message && <p>Loading sheet...</p>}
    {draft && <fieldset disabled={busy} className="sheet-edit-form">
      {draft.segments.map((content, index) => <SegmentFields key={index} index={index} content={content} onChange={next => { setDirty(true); setDraft({ ...draft, segments: draft.segments.map((old, i) => i === index ? next : old) }); }} />)}
      {Object.keys(draft.properties).length > 0 && <Fields label="Sheet properties" value={draft.properties} onChange={next => { setDirty(true); setDraft({ ...draft, properties: next as Record<string, unknown> }); }} />}
    </fieldset>}
  </section>;
}
