// Whether new accounts can be created. Registration itself is controlled in
// Neon Auth (email/password sign-up, social providers); this mirrors it in
// Scout's pages so nobody fills in a form that Neon Auth will refuse. Closed
// unless NEXT_PUBLIC_REGISTRATION_OPEN is exactly "true". Read at build time
// in the browser: change it together with the Neon setting, then redeploy.

export function registrationOpen(): boolean {
  return process.env.NEXT_PUBLIC_REGISTRATION_OPEN === "true";
}

/** Day 77: what Scout calls itself in public; still a beta once anyone can join */
export const betaStage = () => (registrationOpen() ? "open beta" : "private beta");

/** Day 48: the private beta request form on the landing page */
export const BETA_REQUEST_HREF = "/#request-access";

/**
 * Where "Start for free" goes, and what it says, in the current state.
 * Closed: the private beta request form (a request, never an account).
 */
export function signUpCta(): { href: string; label: string } {
  if (registrationOpen()) return { href: "/auth/sign-up", label: "Start for free" };
  return { href: BETA_REQUEST_HREF, label: "Request Beta Access" };
}
