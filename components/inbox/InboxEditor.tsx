"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { inboxDecideRevisionAction, inboxReviseAction, inboxSaveTextAction } from "@/actions/inbox";
import { RestoreBackupNotice } from "@/components/drafts/RestoreBackupNotice";
import { useLocalBackup } from "@/components/drafts/useLocalBackup";
import { DraftChecks } from "@/components/quality/DraftChecks";
import { LiveRegion } from "@/components/ui/LiveRegion";
import { countXChars, X_POST_LIMIT } from "@/lib/content/types";
import { QUICK_EDIT_LABEL, QUICK_EDITS } from "@/lib/inbox/types";

type Preview = { revisionId: string; text: string; warning: string | null };

const AUTOSAVE_MS = 800;

/**
 * Inline editor: type and it saves itself; Undo steps back; four one-click
 * AI edits and one plain instruction, each shown as a preview first. The
 * user's own text is never overwritten without "Use this".
 */
export function InboxEditor({
  itemKey,
  initialText,
  onChange,
  onApprove,
  onClose,
  approving,
}: {
  itemKey: string;
  initialText: string;
  onChange: (text: string) => void;
  onApprove: () => void;
  onClose: () => void;
  approving: boolean;
}) {
  const [text, setText] = useState(initialText);
  const [history, setHistory] = useState<string[]>([]);
  const [saved, setSaved] = useState<"saved" | "saving" | "error" | null>(null);
  const [instruction, setInstruction] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, startAsking] = useTransition();
  const lastSaved = useRef(initialText);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Day 66b3: lastSaved as state too, so the local backup follows each save
  const [serverText, setServerText] = useState(initialText);
  const backup = useLocalBackup("inbox", itemKey, serverText, text);

  // Day 85: the preview replaces the button that asked for it; after it, focus goes to the editor as a whole (its text would open a phone's keyboard)
  const editor = useRef<HTMLDivElement>(null);
  const previewBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview && document.activeElement === document.body) previewBox.current?.focus();
  }, [preview]);

  async function save(value: string) {
    if (value.trim() === lastSaved.current.trim() || !value.trim()) return true;
    setSaved("saving");
    const result = await inboxSaveTextAction(itemKey, value);
    if (result.ok) {
      lastSaved.current = value;
      setServerText(value);
      setSaved("saved");
      return true;
    }
    setSaved("error");
    setError(result.message);
    return false;
  }

  useEffect(() => {
    onChange(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(text), AUTOSAVE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  function edit(value: string) {
    // One undo step per pause in typing, not per keystroke
    if (history.at(-1) !== lastSaved.current) setHistory((h) => [...h, lastSaved.current].slice(-20));
    setText(value);
  }

  function undo() {
    const previous = history.at(-1);
    if (previous === undefined) return;
    setHistory((h) => h.slice(0, -1));
    setText(previous);
  }

  function ask(request: { type: "quick"; edit: string } | { type: "custom"; instruction: string }) {
    setError(null);
    startAsking(async () => {
      const result = await inboxReviseAction(itemKey, request, text);
      if (!result.ok) return setError(result.message);
      setPreview({ revisionId: result.revisionId, text: result.text, warning: result.warning });
      if (request.type === "custom") setInstruction("");
    });
  }

  function resolve(accept: boolean) {
    if (!preview) return;
    const chosen = preview;
    editor.current?.focus();
    setPreview(null);
    if (accept) {
      setHistory((h) => [...h, text].slice(-20));
      // The server applies it; the autosave then has nothing new to write
      lastSaved.current = chosen.text;
      setServerText(chosen.text);
      setText(chosen.text);
    }
    void inboxDecideRevisionAction(chosen.revisionId, accept).then((result) => {
      if (!result.ok) setError(result.message);
    });
  }

  const chars = countXChars(text);

  return (
    <div ref={editor} tabIndex={-1} role="group" aria-label="Draft editor" className="inbox-editor">
      <LiveRegion>
        {backup.restorable !== null && (
          <RestoreBackupNotice
            onRestore={() => {
              const restored = backup.restore();
              if (restored !== null) edit(restored);
            }}
            onDiscard={backup.discard}
          />
        )}
      </LiveRegion>
      <label className="sr-only" htmlFor={`edit-${itemKey}`}>
        Edit the draft
      </label>
      <textarea
        id={`edit-${itemKey}`}
        className="inbox-textarea"
        value={text}
        rows={5}
        onChange={(event) => edit(event.target.value)}
        autoFocus
      />
      <div className="inbox-editor-meta">
        <span data-over={chars > X_POST_LIMIT || undefined}>
          {chars}/{X_POST_LIMIT}
        </span>
        <span aria-live="polite">{saved === "saving" ? "Saving…" : saved === "saved" ? "Saved" : saved === "error" ? "Not saved" : ""}</span>
        <button type="button" className="inbox-ghost" onClick={undo} disabled={history.length === 0}>
          Undo
        </button>
      </div>

      {/* Scout's version while it's on screen, so it's checked before "Use this" */}
      <DraftChecks itemKey={itemKey} texts={[preview?.text ?? text]} lengthShown={!preview} />

      {preview ? (
        <div ref={previewBox} tabIndex={-1} role="group" aria-label="Scout's version" className="inbox-preview">
          <p className="inbox-why">Scout&apos;s version</p>
          <p className="inbox-text">{preview.text}</p>
          {preview.warning && <p className="inbox-warning">{preview.warning}</p>}
          <div className="inbox-actions">
            <button type="button" className="primary-button" onClick={() => resolve(true)}>
              Use this
            </button>
            <button type="button" className="inbox-ghost" onClick={() => resolve(false)}>
              Keep original
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="inbox-ai-note">AI edits show a preview first and use your monthly writing budget.</p>
          <div className="inbox-chips" role="group" aria-label="Quick AI edits">
            {QUICK_EDITS.map((key) => (
              <button key={key} type="button" className="inbox-chip" disabled={asking} onClick={() => ask({ type: "quick", edit: key })}>
                {QUICK_EDIT_LABEL[key]}
              </button>
            ))}
          </div>
          <form
            className="inbox-ask"
            onSubmit={(event) => {
              event.preventDefault();
              if (instruction.trim()) ask({ type: "custom", instruction });
            }}
          >
            <label className="sr-only" htmlFor={`ask-${itemKey}`}>
              Tell Scout what to change
            </label>
            <input
              id={`ask-${itemKey}`}
              value={instruction}
              maxLength={300}
              placeholder="Tell Scout what to change..."
              onChange={(event) => setInstruction(event.target.value)}
            />
            <button type="submit" className="secondary-button" disabled={asking || !instruction.trim()}>
              {asking ? "…" : "Go"}
            </button>
          </form>
        </>
      )}
      <LiveRegion>
        {asking ? (
          <p className="inbox-why">Scout is rewriting it…</p>
        ) : preview ? (
          <span className="sr-only">Scout&apos;s version is ready: {preview.text}</span>
        ) : null}
      </LiveRegion>

      {error && (
        <p className="form-message" data-status="error" role="alert">
          {error}
        </p>
      )}

      <div className="inbox-actions">
        <button
          type="button"
          className="primary-button"
          // Day 44: X wouldn't take it; approving it would hand over text that can't be posted
          disabled={approving || Boolean(preview) || chars > X_POST_LIMIT || !text.trim()}
          onClick={async () => {
            if (await save(text)) onApprove();
          }}
        >
          {approving ? "Approving…" : "Approve"}
        </button>
        {chars > X_POST_LIMIT && <p className="inbox-warning">Shorten it to {X_POST_LIMIT} characters to approve.</p>}
        <button
          type="button"
          className="inbox-ghost"
          onClick={async () => {
            if (await save(text)) onClose();
          }}
        >
          Save draft
        </button>
      </div>
    </div>
  );
}
