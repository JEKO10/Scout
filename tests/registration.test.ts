// Day 41: registration is paused in Neon Auth; Scout's pages must not send
// visitors to a sign-up form Neon Auth would refuse.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { registrationOpen, signUpCta } from "@/lib/auth/registration";
import { accessRequestHref, CONTACT_EMAIL, contactEmail } from "@/lib/site/contact";

test("registration is closed unless explicitly opened, and the call to action says so", () => {
  const saved = process.env.NEXT_PUBLIC_REGISTRATION_OPEN;
  try {
    delete process.env.NEXT_PUBLIC_REGISTRATION_OPEN;
    assert.equal(registrationOpen(), false);
    // Day 48: closed means the private beta request form (a request, never an account)
    assert.deepEqual(signUpCta(), { href: "/#request-access", label: "Request Beta Access" });
    process.env.NEXT_PUBLIC_REGISTRATION_OPEN = "TRUE";
    assert.equal(registrationOpen(), false, "only the exact string opens it");
    process.env.NEXT_PUBLIC_REGISTRATION_OPEN = "true";
    assert.equal(registrationOpen(), true);
    assert.deepEqual(signUpCta(), { href: "/auth/sign-up", label: "Start for free" });
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_REGISTRATION_OPEN;
    else process.env.NEXT_PUBLIC_REGISTRATION_OPEN = saved;
  }
});

test("no public page hard-codes a sign-up call to action", () => {
  for (const file of ["app/page.tsx", "components/marketing/LegalPage.tsx", "components/pricing/PricingPlans.tsx"]) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, />\s*Start (for )?[Ff]ree\s*</, `${file} shows a fixed "Start for free"`);
  }
  const auth = readFileSync("app/auth/[path]/page.tsx", "utf8");
  assert.match(auth, /registrationOpen\(\)/, "the sign-up page checks whether registration is open");
  assert.match(readFileSync("app/providers.tsx", "utf8"), /signUp=\{registrationOpen\(\) \? undefined : false\}/);
});

test("request access: a prefilled email once the address is set, the Contact page until then; never a broken mailto", () => {
  assert.equal(accessRequestHref(null), "/contact");
  assert.equal(accessRequestHref("not an email"), "/contact");
  assert.equal(accessRequestHref("x@y"), "/contact");
  const href = accessRequestHref("beta@example.com");
  assert.match(href, /^mailto:beta@example\.com\?subject=Scout%20beta%20access%20request&body=/);
  assert.ok(!href.includes("+"), "spaces are %20 (mail apps don't decode +)");
  assert.equal(contactEmail("  beta@example.com "), "beta@example.com");
  // Nothing is invented: the shipped address stays unset until the operator supplies it
  assert.equal(CONTACT_EMAIL, null);
});

test("closed beta without a contact address: no placeholders; access is requested with the beta form", () => {
  const contact = readFileSync("app/contact/page.tsx", "utf8");
  assert.doesNotMatch(contact, /Placeholder/, "the Contact page shows only real channels");
  assert.match(contact, /Beta access is currently closed/);
  assert.match(contact, /\{email && \(/, "the access email button only with an address");

  const auth = readFileSync("app/auth/[path]/page.tsx", "utf8");
  assert.match(auth, /Beta access is currently closed/);
  assert.match(auth, /<Link href=\{BETA_REQUEST_HREF\} className="primary-button">\s*Request beta access/, "the closed page links to the beta form");
  assert.match(auth, /href="\/auth\/sign-in"/, "existing users can still sign in");

  for (const file of ["app/page.tsx", "components/pricing/PricingPlans.tsx"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /"Request access"/, `${file} hard-codes "Request access"`);
  }
});
