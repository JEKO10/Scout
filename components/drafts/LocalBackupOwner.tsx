"use client";

import { useEffect } from "react";

import { sweepBackups } from "@/lib/drafts/localBackup";

/**
 * Day 66b3: on every signed-in page, removes expired draft backups, and all of
 * them when a different profile signs in on this browser. Renders nothing.
 */
export function LocalBackupOwner({ profileId }: { profileId: string }) {
  useEffect(() => {
    try {
      sweepBackups(window.localStorage, profileId);
    } catch {}
  }, [profileId]);
  return null;
}
