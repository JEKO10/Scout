import Link from "next/link";
import type { ReactNode } from "react";

import { registrationOpen } from "@/lib/auth/registration";

import { Providers } from "../providers";

/**
 * Day 77: once anyone can create an account, the terms they agree to are one
 * click away on every sign-in page. The sentence itself is in the sign-up form
 * (app/providers.tsx), whose own text can't hold links.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Providers>{children}</Providers>
      {registrationOpen() && (
        <p className="auth-legal">
          <Link href="/terms">Terms of Service</Link> · <Link href="/privacy">Privacy Policy</Link>
        </p>
      )}
    </>
  );
}
