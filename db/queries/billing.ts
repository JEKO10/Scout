import "server-only";

import { and, desc, eq, gte, inArray, lte, notInArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import db from "@/db";
import {
  type BillingSubscription,
  billingSubscriptionsTable,
  paddleWebhookEventsTable,
  profilesTable,
  slackConnectionsTable,
} from "@/db/schema";
import type { PlanId } from "@/lib/billing/plans";

export async function hasPaddleEvent(eventId: string): Promise<boolean> {
  const row = await db.query.paddleWebhookEventsTable.findFirst({ where: { eventId }, columns: { eventId: true } });
  return Boolean(row);
}

type EventValues = typeof paddleWebhookEventsTable.$inferInsert;

export async function recordPaddleEvent(values: EventValues): Promise<void> {
  // A concurrent retry of the same event may have recorded it first
  await db.insert(paddleWebhookEventsTable).values(values).onConflictDoNothing();
}

export async function getSubscriptionByPaddleId(paddleSubscriptionId: string): Promise<BillingSubscription | undefined> {
  return db.query.billingSubscriptionsTable.findFirst({ where: { paddleSubscriptionId } });
}

export async function getSubscriptionsForProfile(profileId: string): Promise<BillingSubscription[]> {
  return db.query.billingSubscriptionsTable.findMany({ where: { profileId } });
}

/** A subscription granting access created since a moment: the checkout page's confirmation */
export async function findGrantingSubscriptionSince(profileId: string, since: Date): Promise<BillingSubscription | undefined> {
  const [row] = await db
    .select()
    .from(billingSubscriptionsTable)
    .where(
      and(
        eq(billingSubscriptionsTable.profileId, profileId),
        inArray(billingSubscriptionsTable.status, ["active", "trialing", "past_due"]),
        gte(billingSubscriptionsTable.createdAt, since),
      ),
    )
    .limit(1);
  return row;
}

type SubscriptionValues = Omit<typeof billingSubscriptionsTable.$inferInsert, "id" | "createdAt" | "updatedAt">;

/**
 * One atomic write (a Neon batch runs as a single transaction): the
 * subscription's new state, the user's plan, and the event marked as handled.
 * If any part fails, none of it is kept and Paddle retries. An older state
 * never replaces a newer one, even if two arrive at once.
 *
 * Day 67: the plan is worked out here, from the subscriptions as stored,
 * while the profile row is locked. So webhooks handled at the same time wait
 * for each other and whichever finishes last leaves the right plan. It's the
 * best plan among subscriptions still granting access, Free when none does.
 * Returns the new plan if it changed, else null.
 */
export async function saveSubscriptionState({
  subscription,
  event,
}: {
  subscription: SubscriptionValues;
  event: EventValues | null;
}): Promise<PlanId | null> {
  // The owner is fixed at creation; later states only update the rest
  const changes: Partial<SubscriptionValues> = { ...subscription };
  delete changes.profileId;
  delete changes.paddleSubscriptionId;
  const { profileId } = subscription;
  // The plan enum is ordered by what a plan includes (free, starter, pro)
  const paidPlan = sql<PlanId>`coalesce((
    select b."plan" from "billing_subscriptions" b
    where b."profileId" = ${profileId} and b."status" in ('active', 'trialing', 'past_due') and b."plan" is not null
    order by b."plan" desc limit 1
  ), 'free')`;
  const recordEvent: BatchItem<"pg">[] = event ? [db.insert(paddleWebhookEventsTable).values(event).onConflictDoNothing()] : [];
  const [, , changed] = await db.batch([
    db.select({ id: profilesTable.id }).from(profilesTable).where(eq(profilesTable.id, profileId)).for("update"),
    db
      .insert(billingSubscriptionsTable)
      .values(subscription)
      .onConflictDoUpdate({
        target: billingSubscriptionsTable.paddleSubscriptionId,
        set: changes,
        setWhere: lte(billingSubscriptionsTable.lastEventAt, subscription.lastEventAt),
      }),
    db
      .update(profilesTable)
      .set({ plan: paidPlan })
      // Internal accounts are never changed by billing
      .where(and(eq(profilesTable.id, profileId), inArray(profilesTable.plan, ["free", "starter", "pro"]), sql`${profilesTable.plan} is distinct from ${paidPlan}`))
      .returning({ plan: profilesTable.plan }),
    ...recordEvent,
  ]);
  return changed[0]?.plan ?? null;
}

/** Where billing alerts go: the Slack channels connected by internal accounts */
export async function getInternalSlackTargets(): Promise<{ encryptedBotToken: string; channelId: string }[]> {
  const rows = await db
    .select({ encryptedBotToken: slackConnectionsTable.encryptedBotToken, channelId: slackConnectionsTable.channelId })
    .from(slackConnectionsTable)
    .innerJoin(profilesTable, eq(profilesTable.id, slackConnectionsTable.profileId))
    .where(and(eq(profilesTable.plan, "internal"), eq(slackConnectionsTable.status, "active")));
  return rows.filter((row): row is { encryptedBotToken: string; channelId: string } => Boolean(row.channelId));
}

/** Recent events that needed attention, for the internal dashboard */
export async function getBillingAlerts(limit = 20) {
  return db
    .select()
    .from(paddleWebhookEventsTable)
    .where(notInArray(paddleWebhookEventsTable.outcome, ["applied", "ignored", "stale", "duplicate"]))
    .orderBy(desc(paddleWebhookEventsTable.createdAt))
    .limit(limit);
}
