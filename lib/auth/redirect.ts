/**
 * Day 76: where sign-in may send someone. ?redirectTo= comes from the link, so
 * anyone can write it: only a path on this site is followed, anything else
 * goes to Home. Parsed the way a browser does ("/<tab>/evil.com" is another
 * site), instead of looking at the first characters.
 */
export function sameSitePath(value: unknown, fallback = "/dashboard"): string {
  if (typeof value !== "string" || !value.startsWith("/")) return fallback;
  const base = "https://this-site.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return fallback;
  }
  // "/.//evil.com" stays on this site when parsed, but its path alone wouldn't
  if (url.origin !== base || url.pathname.startsWith("//")) return fallback;
  return url.pathname + url.search + url.hash;
}
