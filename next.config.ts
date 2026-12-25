import type { NextConfig } from "next";

import { securityHeaders } from "./lib/security/headers";

const nextConfig: NextConfig = {
  // Day 76: on every response, pages and API alike
  headers: async () => [{ source: "/:path*", headers: securityHeaders() }],
  poweredByHeader: false,
  experimental: {
    agentFeedback: true,
    agentUpgrade: "security",
  },
  cacheComponents: true,
  images: {
    // X profile pictures
    remotePatterns: [{ protocol: "https", hostname: "pbs.twimg.com" }],
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
