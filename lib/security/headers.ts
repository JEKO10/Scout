// Day 76: the security headers of every response (next.config.ts). Pure, so
// tests/day76.test.ts checks them. Relative imports only: the config is loaded
// before the "@/" alias exists.
//
// The full Content-Security-Policy starts as Report-Only: browsers write what
// it would block to the console and block nothing. CSP_ENFORCED=true turns it
// into the enforced policy, once checkout and sign-in were looked at in a
// browser. It is read at build time: redeploy to change it.
//
// 'unsafe-inline' for scripts is Next's own documented policy without nonces:
// a nonce needs every page rendered per request, and Scout's pages have a
// prerendered shell (cacheComponents). So the policy limits where code may be
// loaded from and data sent to; it doesn't stop an injected inline script.

type Header = { key: string; value: string };
type Env = { NODE_ENV?: string; CSP_ENFORCED?: string };

/** Always enforced: nothing in Scout needs framing, a <base> or a plugin */
const BASELINE = { "frame-ancestors": ["'none'"], "base-uri": ["'self'"], "object-src": ["'none'"] };

/** Paddle.js, its checkout frame and API, and Retain. Not checked against Paddle's docs or a browser yet: look at a sandbox checkout first */
const PADDLE = "https://*.paddle.com";
const PADDLE_RETAIN = "https://public.profitwell.com";
/** X profile pictures shown without next/image (Settings) */
const X_IMAGES = "https://pbs.twimg.com";

const serialize = (policy: Record<string, string[]>) =>
  Object.entries(policy)
    .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
    .join("; ");

export function contentSecurityPolicy(env: Env): string {
  // React's error overlay evals and hot reload uses a websocket, in development only
  const dev = env.NODE_ENV === "development";
  return serialize({
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", PADDLE, PADDLE_RETAIN, ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'", PADDLE],
    "img-src": ["'self'", "data:", "blob:", X_IMAGES, PADDLE],
    "font-src": ["'self'", PADDLE],
    "connect-src": ["'self'", PADDLE, PADDLE_RETAIN, ...(dev ? ["ws:"] : [])],
    "frame-src": [PADDLE],
    "form-action": ["'self'"],
    ...BASELINE,
  });
}

export function securityHeaders(env: Env = process.env): Header[] {
  const enforced = env.CSP_ENFORCED === "true";
  return [
    { key: "Content-Security-Policy", value: enforced ? contentSecurityPolicy(env) : serialize(BASELINE) },
    ...(enforced ? [] : [{ key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy(env) }]),
    // This host only: whether every other subdomain has HTTPS isn't Scout's to promise
    { key: "Strict-Transport-Security", value: "max-age=63072000" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // For browsers that don't know frame-ancestors
    { key: "X-Frame-Options", value: "DENY" },
    // Other sites learn the domain, never which draft or opportunity was open
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  ];
}
