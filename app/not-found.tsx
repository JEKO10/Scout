import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

export default function NotFound() {
  return (
    <main className="workspace shell enter-content">
      <h1 className="inbox-title">We couldn&apos;t find that page</h1>
      <p className="inbox-lede">It may have been removed, or the link is wrong. Nothing else in your account changed.</p>
      <p className="error-actions">
        <Link href="/dashboard" className="primary-button">
          Go to Home
        </Link>
        <Link href="/contact" className="text-link">
          Contact us
        </Link>
      </p>
    </main>
  );
}
