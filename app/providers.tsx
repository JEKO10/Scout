"use client";

import { NeonAuthUIProvider } from "@neondatabase/auth-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext } from "react";

import { authClient } from "@/lib/auth/client";
import { sameSitePath } from "@/lib/auth/redirect";
import { registrationOpen } from "@/lib/auth/registration";

const Provided = createContext(false);

/**
 * What the sign-in library's components need around them. Day 86: only where
 * they are used (app/auth, app/account, the account menu), never in the root
 * layout: the library is most of a page's JavaScript, and the public pages
 * use none of it. Inside another one it adds nothing (Settings has both the
 * account menu and the library's own cards), so messages show once.
 */
export function Providers({ children }: { children: React.ReactNode }) {
  return useContext(Provided) ? children : <AuthProvider>{children}</AuthProvider>;
}

function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  return (
    <NeonAuthUIProvider
      authClient={authClient}
      // Scout has a light design only; following the system would switch it on after the page is already shown
      defaultTheme="light"
      // The library follows ?redirectTo= unchecked after sign-in; everything it navigates to is a path here
      navigate={(href) => router.push(sameSitePath(href))}
      replace={(href) => router.replace(sameSitePath(href))}
      onSessionChange={() => router.refresh()}
      redirectTo="/dashboard"
      avatar
      // Registration paused in Neon Auth: no sign-up form or link (lib/auth/registration.ts)
      signUp={registrationOpen() ? undefined : false}
      // Plain text only; the links are under the form (app/auth/layout.tsx)
      localization={{ SIGN_UP_DESCRIPTION: "By creating an account, you agree to Scout's Terms of Service and Privacy Policy." }}
      Link={Link}
    >
      <Provided value={true}>{children}</Provided>
    </NeonAuthUIProvider>
  );
}
