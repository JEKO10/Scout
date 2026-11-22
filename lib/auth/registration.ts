// Whether new accounts can be created. Registration itself is controlled in
// Neon Auth (email/password sign-up, social providers); this mirrors it in
// Scout's pages so nobody fills in a form that Neon Auth will refuse. Closed
// unless NEXT_PUBLIC_REGISTRATION_OPEN is exactly "true". Read at build time
// in the browser: change it together with the Neon setting, then redeploy.

import { contactEmail } from "@/lib/site/contact";

export function registrationOpen(): boolean {
  return process.env.NEXT_PUBLIC_REGISTRATION_OPEN === "true";
}

/**
 * Where "Start for free" goes, and what it says, in the current state.
 * Closed: "Request access" only when a real contact address exists to ask;
 * otherwise "Private beta", which leads to the honest "closed" page.
 */
export function signUpCta(address?: string | null): { href: string; label: string } {
  if (registrationOpen()) return { href: "/auth/sign-up", label: "Start for free" };
  const email = address === undefined ? contactEmail() : contactEmail(address);
  return { href: "/auth/sign-up", label: email ? "Request access" : "Private beta" };
}
