"use client";

/** Day 66b3: offers back text that was typed here but never saved. Goes inside a LiveRegion: it appears after the page does. */
export function RestoreBackupNotice({ onRestore, onDiscard }: { onRestore: () => void; onDiscard: () => void }) {
  return (
    <div className="form-message restore-backup">
      <span>You have unsaved changes from an earlier visit on this device.</span>{" "}
      <button type="button" className="text-link" onClick={onRestore}>
        Restore them
      </button>{" "}
      <button type="button" className="text-link" onClick={onDiscard}>
        Discard
      </button>
    </div>
  );
}
