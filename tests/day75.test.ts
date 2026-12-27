// Day 75: the landing and pricing pages around one outcome. The words stay
// true to the private beta (what's off isn't promised), the founding offer is
// behind its flag and invents nothing, and the pricing page no longer offers
// a second checkout to a paused account or the waitlist to one whose access
// ended (an account that was never invited still sees them, as before).
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CLIENT_EVENTS, FUNNEL } from "@/lib/analytics/events";
import { FOUNDING_PLAN } from "@/lib/billing/founding";
import { PLANS } from "@/lib/billing/plans";
import { foundingSectionEnabled } from "@/lib/features";
import * as landing from "@/lib/site/landing";

const read = (path: string) => readFileSync(path, "utf8");
const page = read("app/page.tsx");
const plans = read("components/pricing/PricingPlans.tsx");
const pricingPage = read("app/pricing/page.tsx");

/** Every word a visitor can read from lib/site/landing.ts, with the founding offer in both states */
const words = JSON.stringify([landing.HERO, landing.PROBLEMS, landing.STEPS, landing.FEATURES, landing.WHY, landing.FAQ, landing.PRICING_FAQ, landing.FINAL_CTA, landing.SITE_TITLE, landing.SITE_DESCRIPTION, landing.foundingOffer(null), landing.foundingOffer(9)]);

test("what is switched off in the beta isn't advertised: no Lead Scout, competitors, trend history or auto-posting", () => {
  assert.doesNotMatch(words, /\bleads?\b|potential customers?|possible customers?|competitor|trend history|30-day/i);
  assert.doesNotMatch(page, /Possible customer|Save lead|data-kind="lead"/, "nor drawn in the hero");
  // The check has teeth: this is what the page said before
  assert.match("finds potential customers", /potential customers?/);
});

test("the headline's promise is explained where it's made: replies are written on a tap while automatic preparation is off", () => {
  assert.match(landing.HERO.lede, /tap once and Scout writes the reply/);
  const answer = landing.FAQ.find((item) => item.q === "Are the replies already written when I open Scout?")?.a ?? "";
  assert.match(answer, /^Not yet in the beta\./);
  const scans = landing.FAQ.find((item) => item.q === "When does Scout scan?")?.a ?? "";
  assert.match(scans, /once you turn on automatic scans/, "scanning on its own is a setting, not the default");
  assert.match(scans, /count from the moment you turn them on/, "no set hour: \"morning\" is up to the user");
  // Day 87b: the headline itself promises a tap, not a finished reply or an hour
  assert.match(landing.HERO.title, /one tap away/);
  assert.doesNotMatch(JSON.stringify([landing.HERO, landing.STEPS, landing.FEATURES, landing.WHY, landing.SITE_TITLE, landing.SITE_DESCRIPTION]), /morning|already written/i, "nothing outside the FAQ says it");
  assert.ok((["free", "starter", "pro"] as const).every((id) => Math.max(...PLANS[id].autoScan.intervalsMinutes) <= 1440), "at least once a day on every plan");
  // Still true of the product: the deploy check keeps automatic preparation off
  assert.match(read("scripts/ops/check-deploy-config.ts"), /"INBOX_AUTO_PREPARE_ENABLED"/);
});

test("founding section: off unless its flag is exactly true, and only on the landing page", () => {
  const saved = process.env.FOUNDING_SECTION_ENABLED;
  try {
    for (const value of [undefined, "", "false", "TRUE", "1"]) {
      if (value === undefined) delete process.env.FOUNDING_SECTION_ENABLED;
      else process.env.FOUNDING_SECTION_ENABLED = value;
      assert.equal(foundingSectionEnabled(), false, String(value));
    }
    process.env.FOUNDING_SECTION_ENABLED = "true";
    assert.equal(foundingSectionEnabled(), true);
  } finally {
    if (saved === undefined) delete process.env.FOUNDING_SECTION_ENABLED;
    else process.env.FOUNDING_SECTION_ENABLED = saved;
  }
  assert.match(page, /\{foundingSectionEnabled\(\) && <FoundingOffer \/>\}/);
});

test("founding offer: a marked placeholder until the owner sets a price; no invented places, deadline or discount", () => {
  assert.equal(landing.foundingOffer(null).price, null);
  assert.match(landing.foundingOffer(null).pricePlaceholder, /to be announced/);
  assert.equal(landing.foundingOffer(9).price, "$9");
  assert.equal(landing.foundingOffer().price, FOUNDING_PLAN.monthlyPriceUsd === null ? null : `$${FOUNDING_PLAN.monthlyPriceUsd}`, "from the config");
  const offer = JSON.stringify(landing.foundingOffer(null));
  assert.ok(offer.includes(`Everything in ${PLANS[FOUNDING_PLAN.plan].label}, with the same limits`), "it buys that plan's limits, not more");
  assert.doesNotMatch(offer, /\d|spots?|seats?|places|lifetime|forever|discount|save|limited|hurry|only/i);
  assert.match(offer, /Nothing is sold here/);
});

test("the founding button leads to the beta request and is counted by name only", () => {
  const section = page.slice(page.indexOf("function FoundingOffer"), page.indexOf("The hero visual:"));
  assert.match(section, /href=\{signUpCta\(\)\.href\} event="founding_cta_click"/);
  assert.doesNotMatch(section, /\/pricing|prepareCheckout/);
  assert.ok((CLIENT_EVENTS as readonly string[]).includes("founding_cta_click"));
  assert.ok(FUNNEL.includes("founding_cta_click"));
});

test("the same title and description everywhere: page, defaults and the shared card", () => {
  const layout = read("app/layout.tsx");
  assert.match(layout, /default: SITE_TITLE/);
  assert.match(layout, /description: SITE_DESCRIPTION/);
  const card = read("app/opengraph-image.tsx");
  assert.ok(card.includes(`${landing.SITE_TITLE}.`), "the card's alt text");
  assert.doesNotMatch(layout + card + page, /without doing all the work/, "the old line is gone");
});

test("pricing questions: shown on the page, and none says whether plans are on sale (the plans above do)", () => {
  assert.match(pricingPage, /PRICING_FAQ\.map/);
  assert.equal(landing.PRICING_FAQ.length, 4);
  assert.doesNotMatch(JSON.stringify(landing.PRICING_FAQ), /on sale|coming soon|\$\d/);
});

test("pricing page: a paused or ended account is sent where it can act, before any button the server refuses", () => {
  const order = ["!account.mayBuy ?", "account?.paused ?", 'account?.accessEnded && (tier.id === "free" || !checkoutOpen) ?', ': tier.id === "free" ? (', "joinWaitlist(tier.id as PaidTierId)", "subscribe(tier.id as PaidTierId)"].map((text) => plans.indexOf(text));
  assert.ok(order.every((at) => at > 0), String(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(plans, /account\.accessEnded \? "\/no-access" : "\/account\/settings"/, "Settings is closed to an ended account");
  assert.match(pricingPage, /resumePlan=\{checkoutOpen \|\| !account\?\.accessEnded \? picked : null\}/, "the waitlist doesn't resume for it either");
});
