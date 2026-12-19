import { createNeonAuth } from "@neondatabase/auth/next/server";

import { authServerProblem } from "@/db/guard";

// Day 64: never production's sign-in server from a developer machine by accident (see db/guard)
const problem = authServerProblem(process.env.NEON_AUTH_BASE_URL, {
  NODE_ENV: process.env.NODE_ENV,
  SCOUT_DB_TARGET: process.env.SCOUT_DB_TARGET,
  VERCEL: process.env.VERCEL,
  VERCEL_DEPLOYMENT_ID: process.env.VERCEL_DEPLOYMENT_ID,
  WSL_DISTRO_NAME: process.env.WSL_DISTRO_NAME,
});
if (problem) throw new Error(`Refusing to start sign-in: ${problem}.`);

export const auth = createNeonAuth({
  baseUrl: process.env.NEON_AUTH_BASE_URL!,
  cookies: {
    secret: process.env.NEON_AUTH_COOKIE_SECRET!,
  },
});
