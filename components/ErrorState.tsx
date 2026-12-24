"use client";

import Link from "next/link";

/**
 * Day 66: what a crashed page says. Only what is always true: never the
 * error's own text, and no promise that nothing was charged.
 */
export function ErrorState({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : null;
  return (
    <main className="workspace shell enter-content">
      <h1 className="inbox-title">This page didn&apos;t load</h1>
      <p className="inbox-lede">Something went wrong on our side. Everything Scout already saved for you is still there.</p>
      <ul className="error-notes">
        <li>Loading the page again is safe and doesn&apos;t use your AI or scan allowance.</li>
        <li>If you were signed out meanwhile, it takes you to sign in first.</li>
        <li>If you were typing, text you hadn&apos;t saved may be lost.</li>
        <li>
          If Scout was scanning or writing, check <Link href="/activity">Activity</Link> or <Link href="/studio">Content Studio</Link> before you start it
          again. The request may have finished, and it may count toward your allowance.
        </li>
        <li>Scout never posts or replies on X without your approval.</li>
      </ul>
      <p className="error-actions">
        <button type="button" className="primary-button" onClick={() => retry()}>
          Load it again
        </button>
        <Link href="/dashboard" className="text-link">
          Go to Home
        </Link>
        <Link href="/contact" className="text-link">
          Contact us
        </Link>
      </p>
      {digest && <p className="memory-note">Reference: {digest}</p>}
    </main>
  );
}
