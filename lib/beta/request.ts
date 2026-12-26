// Day 48: the private beta request form's rules, shared by the server (which
// enforces them) and the form (which explains them). No account is created
// and nobody is approved automatically: a request is a row an operator reads.
import { z } from "zod";

import { USE_CASE_MAX } from "./limits";

/** Characters that never belong in a short free-text field (newlines and tabs stay) */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** An empty optional field is the same as a missing one */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

export const betaRequestSchema = z.object({
  email: z
    .string({ error: "Enter your email address." })
    .trim()
    .toLowerCase()
    .max(254, "That email address is too long.")
    .pipe(z.email({ error: "Enter a valid email address." })),
  xHandle: optional(
    z
      .string()
      .trim()
      // "@name", "name" or a profile link all mean the same handle
      .transform((value) =>
        value
          .replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "")
          .replace(/^@/, "")
          .replace(/[/?#].*$/, ""),
      )
      .pipe(z.string().regex(/^[A-Za-z0-9_]{1,15}$/, "An X handle has up to 15 letters, numbers or underscores.")),
  ),
  useCase: optional(
    z
      .string()
      .transform((value) => value.replace(CONTROL, "").trim())
      .pipe(z.string().max(USE_CASE_MAX, `Keep it under ${USE_CASE_MAX} characters.`)),
  ),
});

export type BetaRequestInput = z.input<typeof betaRequestSchema>;

export type BetaRequestResult =
  | { status: "idle" }
  | { status: "success"; message: string }
  | {
      status: "error";
      message: string;
      field?: "email" | "xHandle" | "useCase";
      /** What was typed, so the form can show it again (React resets a submitted form) */
      values?: { email: string; xHandle: string; useCase: string };
    };

/**
 * The same answer whether the email was new or already on the list, so the
 * form can't be used to find out who asked for access.
 */
export const BETA_SUCCESS_MESSAGE =
  "Thanks, your request is in. Scout is in private beta: we'll email you if a spot opens up. We won't send anything else.";

export const BETA_MESSAGES = {
  rateLimited: "Too many requests from your network. Please try again in an hour.",
  busy: "We're getting a lot of requests right now. Please try again later.",
  unavailable: "Requests can't be accepted right now. Please try again later.",
} as const;

/** Per window: generous for a person, tight for a script */
export const BETA_LIMITS = {
  /** From one network (keyed hash of the IP address) per hour */
  perIpPerHour: 5,
  /** For one email address per day */
  perEmailPerDay: 3,
  /** From everyone together per hour: bounds what a flood can write */
  globalPerHour: 200,
} as const;
