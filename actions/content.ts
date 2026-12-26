"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { getDraft } from "@/db/queries/content";
import { requireProfile } from "@/lib/auth/session";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { track } from "@/services/analytics/track";
import { planDraft, savePublishedUrl, setArchived, unplanDraft } from "@/services/content/calendar";
import { generateHooks, type hooksInputSchema } from "@/services/content/hooks";
import { repurpose, type repurposeInputSchema } from "@/services/content/repurpose";
import {
  confirmPublished,
  createDraft,
  duplicateDraft,
  type editSchema,
  generateIdeas,
  type ideasInputSchema,
  regenerateDraft,
  removeDraft,
  reviewDraft,
  rewritePost,
  saveDraftEdits,
  type writeInputSchema,
} from "@/services/content/studio";
import { type videoInputSchema, writeVideoScript } from "@/services/content/video";
import { TOO_MANY, withinUserLimit } from "@/services/security/userLimits";

// Content Studio: every action runs for the signed-in user; the service checks
// ownership, budget and pacing again. AI runs only on these explicit requests.

const idSchema = z.uuid();
const failed = { ok: false as const, message: "Something went wrong. Try again in a moment." };

async function safely<T>(run: () => Promise<T>): Promise<T | typeof failed> {
  try {
    return await run();
  } catch (error) {
    // Day 66b3: never the draft text a failed query carries
    console.error("Content Studio failed", safeErrorMessage(error));
    return failed;
  }
}

export async function generateIdeasAction(input: z.input<typeof ideasInputSchema>) {
  const { profile } = await requireProfile();
  return safely(() => generateIdeas(profile, input));
}

/** Day 78: opening lines for a topic or a trend (off unless HOOK_GENERATOR_ENABLED) */
export async function generateHooksAction(input: z.input<typeof hooksInputSchema>) {
  const { profile } = await requireProfile();
  return safely(() => generateHooks(profile, input));
}

/** P2: the user's own text or draft as X drafts or a caption (off unless CONTENT_REPURPOSING_ENABLED) */
export async function repurposeAction(input: z.input<typeof repurposeInputSchema>) {
  const { profile } = await requireProfile();
  const result = await safely(() => repurpose(profile, input));
  // The new drafts appear in the list beside the form
  if (result.ok && result.target !== "caption") refresh();
  return result;
}

/** P3: a short video's script and storyboard, shown and never saved (off unless VIDEO_SCRIPT_ENABLED) */
export async function videoScriptAction(input: z.input<typeof videoInputSchema>) {
  const { profile } = await requireProfile();
  return safely(() => writeVideoScript(profile, input));
}

export async function createDraftAction(input: z.input<typeof writeInputSchema>) {
  const { profile } = await requireProfile();
  return safely(() => createDraft(profile, input));
}

export async function regenerateDraftAction(draftId: string, pattern?: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  // Day 60.1: the structure the user chose, validated in the service
  const result = await safely(() => regenerateDraft(profile, draftId, { pattern }));
  if (result.ok) refresh();
  return result;
}

export async function rewritePostAction(draftId: string, index: number, action: string, tone?: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  return safely(() => rewritePost(profile, draftId, Number(index), action, tone));
}

export async function reviewDraftAction(draftId: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  return safely(() => reviewDraft(profile, draftId));
}

export async function saveDraftAction(draftId: string, input: z.input<typeof editSchema>) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await safely(() => saveDraftEdits(profile, draftId, input));
  if (result.ok) refresh();
  return result;
}

export async function duplicateDraftAction(draftId: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  if (!(await withinUserLimit("new_rows", profile.id))) return { ok: false as const, message: TOO_MANY };
  return duplicateDraft(profile, draftId);
}

export async function deleteDraftAction(draftId: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await removeDraft(profile, draftId);
  if (result.ok) refresh();
  return result;
}

export async function confirmPublishedAction(draftId: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await confirmPublished(profile, draftId);
  if (result.ok) refresh();
  return result;
}

/** Copied or opened on X: recorded as exactly that, never as published */
export async function contentHandoffAction(draftId: string, kind: "copied" | "opened"): Promise<void> {
  if (!idSchema.safeParse(draftId).success || (kind !== "copied" && kind !== "opened")) return;
  const { profile } = await requireProfile();
  if (await getDraft(profile.id, draftId)) {
    await track(kind === "copied" ? "content_copied" : "content_opened_on_x", { profileId: profile.id });
  }
}

// ---- Day 32 Content Calendar ---------------------------------------------------

export async function planDraftAction(
  draftId: string,
  input: { date: string; time: string; timeZone: string; goal?: string; note?: string },
) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await planDraft(profile, draftId, input as Parameters<typeof planDraft>[2]);
  if (result.ok) refresh();
  return result;
}

export async function unplanDraftAction(draftId: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await unplanDraft(profile, draftId);
  if (result.ok) refresh();
  return result;
}

export async function archiveDraftAction(draftId: string, archived: boolean) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await setArchived(profile, draftId, Boolean(archived));
  if (result.ok) refresh();
  return result;
}

export async function savePublishedUrlAction(draftId: string, url: string) {
  if (!idSchema.safeParse(draftId).success) return { ok: false as const, message: "Draft not found." };
  const { profile } = await requireProfile();
  const result = await savePublishedUrl(profile, draftId, String(url ?? ""));
  if (result.ok) refresh();
  return result;
}
