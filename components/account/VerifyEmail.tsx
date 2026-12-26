"use client";

import { useActionState } from "react";

import { resendVerificationAction } from "@/actions/account";
import { LiveRegion } from "@/components/ui/LiveRegion";

/** Sends the sign-in server's verification email again, to the signed-in user's own address */
export function VerifyEmail() {
  const [message, send, pending] = useActionState(resendVerificationAction, null);
  return (
    <form action={send}>
      <button type="submit" className="primary-button" disabled={pending}>
        {pending ? "Sending…" : "Send the verification email"}
      </button>
      <LiveRegion>{message && <p>{message}</p>}</LiveRegion>
    </form>
  );
}
