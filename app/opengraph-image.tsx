import { ImageResponse } from "next/og";

import { registrationOpen } from "@/lib/auth/registration";

// The social sharing card for every page without its own image
export const alt = "Scout — The X conversations worth joining, with replies in your voice.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#ffffff",
          padding: "72px 80px",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 16,
              background: "#2563ff",
              color: "#ffffff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 38,
              fontWeight: 700,
            }}
          >
            S
          </div>
          <div style={{ fontSize: 40, fontWeight: 700, color: "#111111" }}>Scout</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 76, fontWeight: 700, color: "#101011", letterSpacing: -3, lineHeight: 1.02 }}>
            The X conversations worth joining, with replies in your voice.
          </div>
          <div style={{ fontSize: 30, color: "#6e6e73", lineHeight: 1.35 }}>
            Scout reads the accounts and topics you choose and drafts the replies. You make the decisions.
          </div>
        </div>
        {/* One string: the image renderer refuses a div with several children that isn't flex */}
        <div style={{ fontSize: 24, color: "#6e6e73" }}>{`${registrationOpen() ? "Open beta" : "Private beta"} · for X`}</div>
      </div>
    ),
    size,
  );
}
