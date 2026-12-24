"use client";

/** The root layout itself failed: own document, no app styles */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : null;
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 520, margin: "15vh auto", padding: "0 20px", lineHeight: 1.6 }}>
        <title>Scout didn&apos;t load</title>
        <h1 style={{ fontSize: 24 }}>Scout didn&apos;t load</h1>
        <p>Something went wrong on our side. Everything Scout already saved for you is still there, and loading again is safe.</p>
        <button type="button" onClick={() => retry()} style={{ padding: "10px 16px", font: "inherit" }}>
          Load it again
        </button>
        {digest && <p style={{ fontSize: 13 }}>Reference: {digest}</p>}
      </body>
    </html>
  );
}
