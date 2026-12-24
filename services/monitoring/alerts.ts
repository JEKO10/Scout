import "server-only";

import { hitRateLimit } from "@/db/queries/betaRequests";
import { getInternalSlackTargets } from "@/db/queries/billing";
import { decryptToken } from "@/lib/crypto/tokens";
import { type AlertFacts, alertFacts, OPS_ALERTS, type OpsAlertKind } from "@/lib/monitoring/alerts";
import { postMessage } from "@/lib/slack/client";

const HOUR = 60 * 60 * 1000;
/** Slack messages an hour, whatever goes wrong; the log has every alert */
export const MAX_ALERTS_PER_HOUR = 10;

/** The cooldown window this moment falls in */
const windowStart = (now: Date, hours: number) => new Date(Math.floor(now.getTime() / (hours * HOUR)) * hours * HOUR);

/**
 * Day 66: something that runs Scout needs a human. Always logged with a
 * stable prefix (Vercel logs); posted to the internal accounts' Slack
 * channels once per kind and cooldown, so a failure that repeats every tick
 * is one message. Only codes and counts: see alertFacts. Never throws and
 * never changes what the caller does; with the database down it only logs
 * (an external uptime check on /api/health covers that).
 */
export async function opsAlert(kind: OpsAlertKind, facts: AlertFacts = {}, now = new Date()): Promise<"sent" | "logged"> {
  const { title, action, cooldownHours } = OPS_ALERTS[kind];
  const detail = alertFacts(facts);
  console.error(`[ops-alert] ${kind}${detail ? `: ${detail}` : ""}`);
  try {
    if ((await hitRateLimit(`ops:alert:${kind}`, windowStart(now, cooldownHours))) > 1) return "logged";
    if ((await hitRateLimit("ops:alerts", windowStart(now, 1))) > MAX_ALERTS_PER_HOUR) return "logged";
    const targets = await getInternalSlackTargets();
    const text = `*Scout ops · ${title}*${detail ? `\n${detail}` : ""}\n${action}`;
    const sent = await Promise.allSettled(
      targets.map((target) =>
        postMessage(decryptToken(target.encryptedBotToken), {
          channel: target.channelId,
          text: `Scout ops: ${title}`,
          blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
        }),
      ),
    );
    if (sent.some((s) => s.status === "fulfilled")) return "sent";
    if (sent.length) console.error(`[ops-alert] ${kind}: Slack delivery failed`);
  } catch {
    console.error(`[ops-alert] ${kind}: couldn't be delivered (database or Slack unavailable)`);
  }
  return "logged";
}
