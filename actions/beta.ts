"use server";

import { headers } from "next/headers";

import type { BetaRequestResult } from "@/lib/beta/request";
import { clientIpFrom, requestBetaAccess } from "@/services/beta/requestAccess";

/** The public "Request beta access" form. No sign-in, so it's rate limited instead */
export async function requestBetaAccessAction(_previous: BetaRequestResult, form: FormData): Promise<BetaRequestResult> {
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value.slice(0, 2_000) : undefined;
  };
  const values = { email: text("email") ?? "", xHandle: text("xHandle") ?? "", useCase: text("useCase") ?? "" };
  const result = await requestBetaAccess(values, { ip: clientIpFrom(await headers()), honeypot: text("website") });
  return result.status === "error" ? { ...result, values } : result;
}
