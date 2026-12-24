import type { Instrumentation } from "next";

/** Day 66: every uncaught server error (pages, actions, routes) raises one ops alert per hour. Next.js logs the error itself. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const digest = typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : null;
  const { opsAlert } = await import("@/services/monitoring/alerts");
  // The route pattern, never the URL: it can hold ids and query values
  await opsAlert("server_error", { route: context.routePath, type: context.routeType, digest });
};
