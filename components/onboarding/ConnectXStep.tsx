"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import {
  type ConnectState,
  connectXHandleAction,
  importOwnPostsAction,
} from "@/actions/onboarding";
import { LiveRegion } from "@/components/ui/LiveRegion";

const USE_POSTS_HREF = "/onboarding?step=answers&mode=posts";
const SCRATCH_HREF = "/onboarding?step=answers&mode=scratch";
// Day 42: read-only OAuth (never the publishing scope here), back to onboarding afterwards
export const ONBOARDING_CONNECT_HREF = "/api/x/oauth/start?return=%2Fonboarding";

/**
 * First step: find out how much of the user's writing Scout can read, then
 * offer the path that fits. Counts only posts already imported, so the choice
 * reflects real data rather than a guess about their X account.
 */
export function ConnectXStep({
  handle,
  postCount,
  enoughPosts,
  oauth,
  notice,
}: {
  handle: string | null;
  postCount: number;
  enoughPosts: number;
  /** "Connect X" with X's own sign-in, when configured; the handle it verified */
  oauth: { available: boolean; connectedHandle: string | null };
  /** What X's sign-in returned, in plain words */
  notice: { ok: boolean; text: string } | null;
}) {
  const [connect, connectAction, connecting] = useActionState<ConnectState, FormData>(
    connectXHandleAction,
    { status: "idle" },
  );
  const [imported, importAction, importing] = useActionState<ConnectState, FormData>(
    importOwnPostsAction,
    { status: "idle" },
  );
  const enough = postCount >= enoughPosts;
  const [redirecting, setRedirecting] = useState(false);
  const noticeLine = notice && (
    <p className="form-message" data-status={notice.ok ? "success" : "error"}>
      {notice.text}
    </p>
  );

  if (enough) {
    return (
      <div className="calibration">
        {noticeLine}
        <p className="eyebrow">{handle ? `@${handle}` : "Your posts"}</p>
        <p className="calibration-prompt">
          {postCount} posts ready. Scout can learn your voice, topics and opinions from them.
        </p>
        <div className="calibration-actions">
          <Link href={USE_POSTS_HREF} className="primary-button">
            Learn from my posts
          </Link>
          <Link href={SCRATCH_HREF} className="text-link calibration-skip">
            Start from scratch instead
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="calibration">
      {noticeLine}
      {oauth.available && !oauth.connectedHandle && (
        <div className="connect-x-card">
          <div>
            <strong>Connect your X account</strong>
            <p>Sign in on X to confirm it&apos;s you. Read-only: Scout never posts, likes or follows for you.</p>
          </div>
          <a
            href={ONBOARDING_CONNECT_HREF}
            className="primary-button"
            aria-busy={redirecting}
            onClick={() => setRedirecting(true)}
          >
            {redirecting ? "Opening X…" : "Connect X"}
          </a>
        </div>
      )}
      {oauth.connectedHandle && (
        <p className="connect-result">
          <span aria-hidden="true">✓ </span>Connected as @{oauth.connectedHandle}. Now let Scout read your recent posts.
        </p>
      )}

      {postCount > 0 && (
        <p className="connect-result">
          Scout has {postCount} of your posts and needs at least {enoughPosts} to learn from
          them. Import more, or start from scratch: three short replies teach it your voice.
        </p>
      )}

      {/* Day 42: with X sign-in available, Scout reads only an account the user connected */}
      {(!oauth.available || oauth.connectedHandle) && (
        <form action={connectAction} className="connect-form">
          <label htmlFor="connect-handle">
            {oauth.connectedHandle ? "Your X handle" : "What's your X handle?"}
          </label>
          <div className="connect-row">
            <div className="x-handle-input">
              <span aria-hidden="true">@</span>
              <input
                id="connect-handle"
                name="handle"
                defaultValue={oauth.connectedHandle ?? handle ?? ""}
                placeholder="martinbuilds"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                className="field-control"
              />
            </div>
            <button type="submit" className="primary-button" disabled={connecting}>
              {connecting ? (
                <>
                  <span className="x-sync-spinner" aria-hidden="true" />
                  Reading your posts…
                </>
              ) : (
                "Find my posts"
              )}
            </button>
          </div>
          <LiveRegion>
            {connect.message && (
              <p className="form-message" data-status={connect.status}>
                {connect.message}
              </p>
            )}
          </LiveRegion>
        </form>
      )}

      <details className="connect-more" open={imported.status !== "idle" || undefined}>
        <summary>Import a CSV export of your posts instead</summary>
        <form action={importAction} className="connect-form">
          <label htmlFor="connect-file" className="sr-only">CSV export of your posts</label>
          <div className="connect-row">
            <input
              // Remount clears the chosen file after each import
              key={imported.message ?? "file"}
              id="connect-file"
              type="file"
              name="file"
              accept=".csv,text/csv"
              required
              className="watchlist-file"
            />
            <button type="submit" className="secondary-button" disabled={importing}>
              {importing ? "Importing…" : "Import CSV"}
            </button>
          </div>
          <LiveRegion>
            {imported.message && (
              <p className="form-message" data-status={imported.status}>
                {imported.message}
              </p>
            )}
          </LiveRegion>
        </form>
      </details>

      <div className="connect-scratch">
        <div>
          <strong>New on X, or no account?</strong>
          <p>Answer a few questions and write three short replies instead.</p>
        </div>
        <Link href={SCRATCH_HREF} className="secondary-button">
          Start from scratch
        </Link>
      </div>
    </div>
  );
}
