import type { ReactNode } from "react";

import { Providers } from "../providers";

/** Day 86: Settings shows the sign-in library's own cards */
export default function AccountLayout({ children }: { children: ReactNode }) {
  return <Providers>{children}</Providers>;
}
