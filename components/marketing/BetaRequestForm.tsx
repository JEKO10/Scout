"use client";

import Link from "next/link";
import { useActionState } from "react";

import { requestBetaAccessAction } from "@/actions/beta";
import { sendEvent } from "@/components/analytics/Track";
import { USE_CASE_MAX } from "@/lib/beta/limits";
import type { BetaRequestResult } from "@/lib/beta/request";

const IDLE: BetaRequestResult = { status: "idle" };

/** Day 48: the private beta request. A request reviewed by hand, never an account */
export function BetaRequestForm() {
  const [state, action, pending] = useActionState(requestBetaAccessAction, IDLE);

  if (state.status === "success") {
    return (
      <div className="mk-beta-done" role="status">
        <span className="mk-beta-done-icon" aria-hidden="true">
          ✓
        </span>
        <p>{state.message}</p>
      </div>
    );
  }

  const error = state.status === "error" ? state : null;
  const values = error?.values;
  const invalid = (field: "email" | "xHandle" | "useCase") => (error?.field === field ? true : undefined);

  return (
    <form key={JSON.stringify(values ?? null)} className="mk-beta-form" action={action} onSubmit={() => sendEvent("beta_request_submitted")}>
      <div className="mk-beta-field">
        <label htmlFor="beta-email">
          Email <span className="mk-beta-required">(required)</span>
        </label>
        <input
          id="beta-email"
          name="email"
          type="email"
          className="field-control"
          autoComplete="email"
          inputMode="email"
          maxLength={254}
          required
          placeholder="you@company.com"
          defaultValue={values?.email}
          aria-invalid={invalid("email")}
          aria-describedby={invalid("email") && "beta-error"}
        />
      </div>
      <div className="mk-beta-field">
        <label htmlFor="beta-handle">
          X handle <span className="mk-beta-optional">(optional)</span>
        </label>
        <div className="mk-beta-handle">
          <span aria-hidden="true">@</span>
          <input
            id="beta-handle"
            name="xHandle"
            type="text"
            className="field-control"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={60}
            placeholder="yourhandle"
            defaultValue={values?.xHandle}
            aria-invalid={invalid("xHandle")}
            aria-describedby={invalid("xHandle") && "beta-error"}
          />
        </div>
      </div>
      <div className="mk-beta-field">
        <label htmlFor="beta-use">
          What would you use Scout for? <span className="mk-beta-optional">(optional)</span>
        </label>
        <textarea
          id="beta-use"
          name="useCase"
          className="field-control"
          rows={3}
          maxLength={USE_CASE_MAX}
          placeholder="For example: finding conversations about developer tools, and posting more consistently."
          defaultValue={values?.useCase}
          aria-invalid={invalid("useCase")}
          aria-describedby={invalid("useCase") && "beta-error"}
        />
      </div>
      {/* Left empty by people; bots that fill every field are ignored */}
      <div className="mk-beta-trap" aria-hidden="true">
        <label htmlFor="beta-website">Website</label>
        <input id="beta-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      {error && (
        <p id="beta-error" className="form-message mk-beta-error" data-status="error" role="alert">
          {error.message}
        </p>
      )}
      <button type="submit" className="primary-button mk-big mk-beta-submit" disabled={pending} aria-busy={pending}>
        {pending ? "Sending…" : "Request Beta Access"}
      </button>
      <p className="mk-beta-note">
        No account is created and nothing is charged. We use your email only to reply about beta access. See the{" "}
        <Link href="/privacy#beta-requests">Privacy Policy</Link>.
      </p>
    </form>
  );
}
