"use client";

import { NeonAuthUIProvider } from "@neondatabase/auth-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth/client";
import { sameSitePath } from "@/lib/auth/redirect";
import { registrationOpen } from "@/lib/auth/registration";

export function Providers({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  return (
    <NeonAuthUIProvider
      authClient={authClient}
      // The library follows ?redirectTo= unchecked after sign-in; everything it navigates to is a path here
      navigate={(href) => router.push(sameSitePath(href))}
      replace={(href) => router.replace(sameSitePath(href))}
      onSessionChange={() => router.refresh()}
      redirectTo="/dashboard"
      avatar
      // Registration paused in Neon Auth: no sign-up form or link (lib/auth/registration.ts)
      signUp={registrationOpen() ? undefined : false}
      Link={Link}
    >
      {children}
    </NeonAuthUIProvider>
  );
}
