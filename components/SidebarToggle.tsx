"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

const OPEN = "data-nav-open";
const close = () => document.body.removeAttribute(OPEN);

/** The open state lives on <body>: links in the server-rendered sidebar and the backdrop change it too */
function watchBody(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { attributes: true, attributeFilter: [OPEN] });
  return () => observer.disconnect();
}

/**
 * Opens and closes the sidebar on small screens. Day 85: opening moves focus
 * into the menu, Escape closes it and returns here, and moving on with Tab
 * closes it, so it never covers what has focus.
 */
export function SidebarToggle() {
  const button = useRef<HTMLButtonElement>(null);
  const open = useSyncExternalStore(
    watchBody,
    () => document.body.hasAttribute(OPEN),
    () => false,
  );

  useEffect(() => {
    if (!open) return;
    const sidebar = document.getElementById("app-sidebar");
    sidebar?.querySelector("a")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      button.current?.focus();
    };
    const onFocus = (event: FocusEvent) => {
      if (!sidebar?.contains(event.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  return (
    <button
      ref={button}
      type="button"
      className="sidebar-toggle"
      aria-label="Menu"
      aria-expanded={open}
      aria-controls="app-sidebar"
      onClick={() => document.body.toggleAttribute(OPEN)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
  );
}

/** Click outside the open drawer closes it */
export function SidebarBackdrop() {
  return <div className="sidebar-backdrop" aria-hidden="true" onClick={close} />;
}
