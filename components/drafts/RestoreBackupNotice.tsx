"use client";

/** Day 66b3: offers back text that was typed here but never saved */
export function RestoreBackupNotice({ onRestore, onDiscard }: { onRestore: () => void; onDiscard: () => void }) {
  return (
    <div className="form-message restore-backup" role="status">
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
