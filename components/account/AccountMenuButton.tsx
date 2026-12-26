"use client";

import { UserButton } from "@neondatabase/auth-ui";

import { Providers } from "@/app/providers";

/** The account menu itself. Loaded by AccountMenu, never imported directly: it brings the whole sign-in library */
export default function AccountMenuButton() {
  return (
    <Providers>
      <UserButton
        // Explicit: the default changed upstream; this keeps avatar + name + email
        size="default"
        align="end"
        additionalLinks={[
          { href: "/dashboard", label: "Dashboard" },
          { href: "/account/settings", label: "Scout settings" },
        ]}
      />
    </Providers>
  );
}
