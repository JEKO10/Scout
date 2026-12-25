// Day 76: who is signed in, for tests that run the real server actions and
// route handlers. Import it before anything from actions/ or app/: it replaces
// the two Next APIs that throw outside a request (connection, headers), and
// signInAs() decides what the sign-in service answers. Everything after that
// (lib/auth/session.ts, grants, profiles) is the real code.
import Module from "node:module";

import { auth } from "@/lib/auth/server";

type Loader = (this: unknown, request: string, ...rest: unknown[]) => Record<string, unknown>;
const loader = Module as unknown as { _load: Loader };
const load = loader._load;
loader._load = function (request, ...rest) {
  // What Next itself gives server code; the default file is the browser one
  const mod = load.call(this, request === "next/navigation" ? "next/dist/api/navigation.react-server" : request, ...rest);
  if (request === "next/server") return { ...mod, connection: async () => {} };
  if (request === "next/headers") return { ...mod, headers: async () => new Headers() };
  return mod;
};

export type TestUser = { id: string; email: string; emailVerified: boolean };

/** Emails Neon Auth was asked to send */
export const sentVerifications: string[] = [];

export function signInAs(user: TestUser | null) {
  const server = auth as unknown as Record<string, unknown>;
  server.getSession = async () => ({ data: user ? { user, session: { id: "test-session" } } : null, error: null });
  server.sendVerificationEmail = async ({ email }: { email: string }) => {
    sentVerifications.push(email);
    return { data: {}, error: null };
  };
  server.deleteUser = async () => ({ data: null, error: { status: 500 } });
  server.signOut = async () => ({ data: null, error: null });
}

/** The sign-in of a profile made with newProfile() */
export const userOf = (profile: { userId: string }): TestUser => ({ id: profile.userId, email: `${profile.userId}@example.test`, emailVerified: true });

export type Outcome = { redirect: string } | { value: unknown } | { error: string };

/** Runs an action or a route: where it sent the user, what it returned, or how it failed */
export async function outcomeOf(run: () => unknown): Promise<Outcome> {
  try {
    return { value: await run() };
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    // "NEXT_REDIRECT;replace;/auth/sign-in;307;"
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT;")) return { redirect: digest.split(";")[2] };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
