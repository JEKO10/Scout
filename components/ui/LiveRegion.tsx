import type { ReactNode } from "react";

/**
 * Day 85: where a result appears after a click. Render it always and put the
 * message inside: screen readers read out what changes in a region they
 * already know, and often skip one that arrives together with its text.
 */
export function LiveRegion({ children }: { children?: ReactNode }) {
  return (
    <div className="live-region" role="status">
      {children}
    </div>
  );
}
