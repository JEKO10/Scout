"use client";

import { useEffect, useSyncExternalStore } from "react";

type Switches = { gate: boolean; ai: boolean };

const OFF: Switches = { gate: false, ai: false };
let current = OFF;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Off until the header says otherwise, so a page never asks for checks that aren't available */
export function useDraftCheckSwitches(): Switches {
  return useSyncExternalStore(subscribe, () => current, () => OFF);
}

/**
 * Day 69: the server's switches for the quality checks, handed to every draft
 * editor on the page from the one header they share. Renders nothing.
 */
export function DraftChecksSwitch({ gate, ai }: Switches) {
  useEffect(() => {
    if (current.gate === gate && current.ai === ai) return;
    current = { gate, ai };
    for (const listener of listeners) listener();
  }, [gate, ai]);
  return null;
}
