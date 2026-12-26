// Day 85: accessibility of the core flow, held to the code. No database and no
// browser: colours are computed from globals.css, the rest is read from source.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const source = (path: string) => readFileSync(path, "utf8");
const css = source("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");

type Rgb = [number, number, number];
type Rule = { selector: string; body: Record<string, string> };

/** Innermost blocks: every style rule, also those inside @media (keyframe steps are left out) */
const rules: Rule[] = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({
    selector: selector.trim().replace(/\s+/g, " "),
    body: Object.fromEntries(
      body
        .split(";")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()]),
    ),
  }))
  .filter(({ selector }) => !/^(from|to|\d+%)/.test(selector));

const tokens = rules.find((rule) => rule.selector.endsWith(":root"))!.body;

/** A colour as seen on `under`; null for what isn't one flat colour (gradients, inherit) */
function rgb(value: string, under: Rgb = [255, 255, 255]): Rgb | null {
  const text = value.replace(/!important/, "").trim();
  const token = /^var\((--[\w-]+)(?:,.*)?\)$/.exec(text);
  if (token) return tokens[token[1]] ? rgb(tokens[token[1]], under) : null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as Rgb;
  }
  const parts = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+)%)?\)$/.exec(text);
  if (!parts) return null;
  const alpha = parts[4] === undefined ? 1 : Number(parts[4]) / 100;
  return [1, 2, 3].map((i) => Number(parts[i]) * alpha + under[i - 1] * (1 - alpha)) as Rgb;
}

const luminance = (color: Rgb) => {
  const [r, g, b] = color.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** Text whose background is set by another rule: what it really sits on */
const SITS_ON: Record<string, string> = {
  ".feed-filter[aria-current=\"page\"] span": "var(--blue)",
  ".app-nav-link[data-active] svg": "var(--blue-light)",
  // The landing page's dark closing section: a gradient, its white text checked on the lightest end
  ".mk-final": "var(--blue)",
  ".mk-final h2": "var(--navy)",
  ".mk-final-copy > p": "var(--navy)",
  ".mk-final-points": "var(--navy)",
  ".mk-final-points li::before": "var(--navy)",
};

test("contrast is computed the way WCAG does", () => {
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  assert.ok(Math.abs(contrast([0x77, 0x77, 0x77], [255, 255, 255]) - 4.48) < 0.01);
});

// Not seen here: a background from a parent's rule (unless it's in SITS_ON) and `opacity`
test("every text colour in globals.css reads at 4.5:1 on its own rule's background, or on white, the page and the surface", () => {
  const failing: string[] = [];
  const unread: string[] = [];
  let checked = 0;
  for (const { selector, body } of rules) {
    if (!body.color) continue;
    const own = SITS_ON[selector] ?? body.background ?? body["background-color"];
    // Without a background of its own: on the white card, the page and the soft surface
    const grounds = own && !/^(none|transparent)$/.test(own) ? [own] : ["#ffffff", "var(--background)", "var(--surface)"];
    for (const ground of grounds) {
      const under = rgb(ground);
      const text = under && rgb(body.color, under);
      if (!under || !text) {
        if (!/^(inherit|currentcolor|transparent)$/i.test(body.color)) unread.push(`${selector}: ${body.color} on ${ground}`);
        continue;
      }
      checked++;
      const ratio = contrast(text, under);
      if (ratio < 4.5) failing.push(`${selector}: ${body.color} on ${ground} = ${ratio.toFixed(2)}`);
    }
  }
  assert.ok(checked > 500, `only ${checked} pairs were read`);
  assert.deepEqual([...new Set(failing)], []);
  assert.deepEqual([...new Set(unread)], []);
});

test("the muted and coloured text tokens also read on the light tints", () => {
  for (const token of ["--muted-ink", "--green-text", "--red-text", "--blue-text"]) {
    for (const ground of ["var(--blue-light)", "var(--secondary)", "rgb(0 0 0 / 5%)"]) {
      const ratio = contrast(rgb(`var(${token})`)!, rgb(ground)!);
      assert.ok(ratio >= 4.5, `${token} on ${ground} = ${ratio.toFixed(2)}`);
    }
  }
});

test("whatever hides the browser's focus outline shows its own", () => {
  const removed = rules.filter(({ body }) => body.outline === "none").map(({ selector }) => selector);
  const shown = (selector: string) =>
    rules.some(
      ({ selector: other, body }) =>
        other.split(", ").some((part) => part.startsWith(selector.replace(/:focus(-visible)?$/, "")) && /:focus/.test(part)) &&
        (/^2px solid/.test(body.outline ?? "") || /^0 0 0 3px/.test(body["box-shadow"] ?? "")),
    );
  assert.ok(removed.length > 0);
  assert.deepEqual(removed.filter((selector) => !shown(selector)), []);
});

test("motion stops for people who ask for less of it", () => {
  // assert.ok, not match: a failure would print the whole stylesheet
  assert.ok(/prefers-reduced-motion: reduce\)\s*\{\s*html\s*\{\s*scroll-behavior: auto/.test(css), "smooth scrolling stops");
  assert.ok(css.includes("animation-duration: 0.01ms !important"), "animations stop");
  assert.ok(css.includes("animation-delay: 0s !important"), "nothing waits hidden for a delay");
});

/** The screens a tester goes through: onboarding, Home, Opportunities, Watchlist, Studio, settings, pricing */
const CORE = [
  ...["onboarding", "inbox", "opportunities", "watchlist", "content", "settings", "account", "billing", "pricing", "feedback", "notifications", "drafts", "quality", "ui"].flatMap((dir) =>
    readdirSync(join("components", dir))
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => join("components", dir, file)),
  ),
  ...["AppHeader", "AppNav", "SidebarToggle", "XHandleField", "BrainList", "ProfileForm", "ReplyPreferencesForm", "NotificationSettings", "AutoScoutSettings", "OpportunitySensitivityForm", "XConnectionSettings", "AnalyzeBrainButton", "SyncXButton", "TeachScout"].map((name) =>
    join("components", `${name}.tsx`),
  ),
];

/** Opening tags of `name`, with the text before each one */
function tags(text: string, name: string): { tag: string; before: string }[] {
  return [...text.matchAll(new RegExp(`<${name}\\b`, "g"))].map((match) => {
    // To the ">" that closes the tag: not one inside {…} (arrow functions, comparisons)
    let depth = 0;
    let end = match.index;
    for (; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}") depth--;
      else if (text[end] === ">" && depth === 0) break;
    }
    return { tag: text.slice(match.index, end + 1), before: text.slice(0, match.index) };
  });
}

test("every field in the core flow has a label", () => {
  const unlabelled: string[] = [];
  let fields = 0;
  for (const file of CORE) {
    const text = source(file);
    for (const name of ["input", "textarea", "select"]) {
      for (const { tag, before } of tags(text, name)) {
        if (/type="hidden"/.test(tag)) continue;
        fields++;
        const wrapped = before.lastIndexOf("<label") > before.lastIndexOf("</label>");
        const id = /\bid=(\{[^}]*\}+|"[^"]*")/.exec(tag)?.[1];
        const pointedAt = id !== undefined && text.includes(`htmlFor=${id}`);
        if (!wrapped && !pointedAt && !/aria-label(ledby)?=/.test(tag)) unlabelled.push(`${file}: ${tag.slice(0, 80)}`);
      }
    }
  }
  assert.ok(fields > 40, `only ${fields} fields were read`);
  assert.deepEqual(unlabelled, []);
});

test("a result is announced: its live region is on the page before the text", () => {
  // `{message && <p role="status">…` puts the region and its text in together, which screen readers often skip
  // (nor in a ternary). Not covered: Home cards that are replaced whole; there focus moves only with INBOX_SPEED_ENABLED on
  const late = CORE.filter((file) => /(&&|\?|:)\s*\(?\s*<[a-z]\w*\b[^<>]*(role="status"|aria-live=)/.test(source(file)));
  assert.deepEqual(late, []);
  assert.match(source("components/ui/LiveRegion.tsx"), /role="status"/);
  // Taken out of the layout while empty, never out of the accessibility tree
  assert.equal(rules.find(({ selector }) => selector === ".live-region:empty")?.body.position, "absolute");
});

test("the closed phone menu can't be reached with Tab, and the button says if it's open", () => {
  const closed = rules.find(({ selector, body }) => selector.endsWith(".app-sidebar") && body.transform === "translateX(-105%)");
  assert.equal(closed?.body.visibility, "hidden");
  const open = rules.find(({ selector, body }) => selector === "body[data-nav-open] .app-sidebar" && body.transform === "none");
  assert.equal(open?.body.visibility, "visible");
  const toggle = source("components/SidebarToggle.tsx");
  assert.match(toggle, /aria-expanded=\{open\}/);
  assert.match(toggle, /Escape/);
});

test("every app page starts with a way past the menu", () => {
  const header = source("components/AppHeader.tsx");
  const skip = header.indexOf('href="#content"');
  assert.ok(skip > 0 && skip < header.indexOf("<aside"), "the skip link comes first");
  assert.ok(header.indexOf('id="content"') > header.indexOf("</header>"), "it lands after the header");
  assert.match(source("components/AppNav.tsx"), /aria-current=/);
});
