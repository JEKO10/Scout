import "./globals.css";

import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";

import { appUrl } from "@/lib/appUrl";
import { SITE_DESCRIPTION, SITE_TITLE } from "@/lib/site/landing";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(appUrl()),
  title: {
    default: SITE_TITLE,
    template: "%s · Scout",
  },
  description: SITE_DESCRIPTION,
  applicationName: "Scout",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "Scout",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f7f9fc",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // next-themes (via NeonAuthUIProvider, on the pages that have it) sets the theme class/style before hydration
      suppressHydrationWarning
      // globals.css sets smooth scrolling; this lets Next turn it off during
      // route changes so navigation doesn't animate-scroll
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {/* One block inside the flex column, so a page's own width and margins behave as in normal flow.
            Day 86: the sign-in library's provider was here; it's now only where it's used (./providers) */}
        <div>{children}</div>
      </body>
    </html>
  );
}
