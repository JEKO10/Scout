"use client";

import dynamic from "next/dynamic";
import Link from "next/link";

/** If the menu's code can't be loaded (offline, a new release meanwhile), the page stays usable */
function AccountLink() {
  return (
    <Link href="/account/settings" className="secondary-button">
      Account
    </Link>
  );
}

/**
 * Day 86: the account menu, loaded after the page itself. The sign-in library
 * behind it is larger than the rest of a page's JavaScript, and the menu can
 * only show who is signed in once the browser has asked anyway.
 */
export const AccountMenu = dynamic(() => import("./AccountMenuButton").catch(() => ({ default: AccountLink })), {
  ssr: false,
  loading: () => <span className="account-menu-placeholder" aria-hidden="true" />,
});
