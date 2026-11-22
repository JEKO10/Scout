// Day 41: where people reach Scout, and how "Request access" works while
// registration is closed. No waitlist database: a prefilled email to the beta
// address. Set the address here (it's public on the Contact page); until it
// is set, "Request access" leads to the Contact page and nothing pretends to
// accept a request.

/** The beta access and support address. null until the operator supplies it. */
export const CONTACT_EMAIL: string | null = null;

/** Optional public X account for support, without "@"; null hides it */
export const CONTACT_X_HANDLE: string | null = null;

export const ACCESS_REQUEST_SUBJECT = "Scout beta access request";

const ACCESS_REQUEST_BODY = [
  "Hi,",
  "",
  "I'd like early access to Scout.",
  "",
  "My X handle: @",
  "What I'd like to use Scout for:",
  "",
].join("\n");

const EMAIL = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}$/i;

/** A usable address, or null (never a malformed mailto) */
export function contactEmail(address: string | null = CONTACT_EMAIL): string | null {
  return address && EMAIL.test(address.trim()) ? address.trim() : null;
}

/** "Request access": a prefilled email when the address is set, else the Contact page */
export function accessRequestHref(address: string | null = CONTACT_EMAIL): string {
  const email = contactEmail(address);
  if (!email) return "/contact";
  const query = new URLSearchParams({ subject: ACCESS_REQUEST_SUBJECT, body: ACCESS_REQUEST_BODY }).toString().replace(/\+/g, "%20");
  return `mailto:${email}?${query}`;
}
