// Day 68: the first run after onboarding, as a checklist (Scout Brain →
// watchlist → first scan → first approved reply). Every step is read from
// what's stored, so nothing has to be kept in sync. Pure: no I/O.

import { cardAnchor } from "@/lib/briefing/briefing";
import type { InboxItem } from "@/lib/inbox/types";

export type FirstRunFacts = {
  hasBrain: boolean;
  activeAccounts: number;
  /** A scan has completed at least once, whatever it found */
  scanned: boolean;
  /** The newest scan's status, or null when there was none */
  lastScan: "pending" | "running" | "completed" | "failed" | null;
  /** Why the newest scan's posts weren't scored, or null */
  notScored: string | null;
  /** A reply was approved on Home, or opened on X or copied */
  approvedReply: boolean;
};

/** What the reply step can point at: a card on Home, the feed, or nothing yet */
export type ReplyTarget = { kind: "reply" | "conversation"; key: string } | { kind: "feed" } | null;

export type FirstRunAction = { kind: "scan" } | { kind: "link"; href: string; label: string };

export type FirstRunStep = {
  id: "brain" | "watchlist" | "scan" | "reply";
  title: string;
  detail: string;
  /** One step is current at a time; only it has an action */
  state: "done" | "current" | "later";
  action: FirstRunAction | null;
};

/** The best card on Home to reply from: a written reply first, never one Scout advises against */
export function replyTarget(items: Pick<InboxItem, "key" | "type" | "hold">[]): ReplyTarget {
  const open = items.filter((item) => !item.hold);
  const card = open.find((item) => item.type === "reply") ?? open.find((item) => item.type === "conversation");
  return card ? { kind: card.type === "reply" ? "reply" : "conversation", key: card.key } : null;
}

/** The checklist, or null once the first reply is approved: it never comes back after that */
export function firstRunSteps(facts: FirstRunFacts, target: ReplyTarget): FirstRunStep[] | null {
  if (facts.approvedReply) return null;
  const steps: { id: FirstRunStep["id"]; title: string; detail: string; done: boolean; action: FirstRunAction }[] = [
    {
      id: "brain",
      title: "Build your Scout Brain",
      detail: facts.hasBrain ? "Scout knows your topics, goals and voice." : "Scout needs your topics, goals and voice before it can pick anything for you.",
      done: facts.hasBrain,
      action: { kind: "link", href: "/dashboard/overview#brain-title", label: "Open your Brain" },
    },
    {
      id: "watchlist",
      title: "Choose accounts to watch",
      detail:
        facts.activeAccounts > 0
          ? `Scout watches ${facts.activeAccounts} ${facts.activeAccounts === 1 ? "account" : "accounts"}.`
          : "Pick people whose conversations you want to join. 10 to 20 is a good start.",
      done: facts.activeAccounts > 0,
      action: { kind: "link", href: "/watchlist", label: "Add accounts" },
    },
    { id: "scan", title: "Run your first scan", detail: scanDetail(facts), done: facts.scanned, action: { kind: "scan" } },
    { id: "reply", title: "Approve your first reply", ...replyStep(facts, target), done: false },
  ];
  const current = steps.findIndex((step) => !step.done);
  return steps.map(({ done, action, ...step }, index) => ({
    ...step,
    state: done ? "done" : index === current ? "current" : "later",
    action: index === current ? action : null,
  }));
}

function scanDetail({ scanned, lastScan }: FirstRunFacts): string {
  if (scanned) return "Scout has scanned your watchlist.";
  if (lastScan === "running" || lastScan === "pending") return "A scan is running. Refresh this page in a moment to see what it found.";
  if (lastScan === "failed") return "The last scan didn't finish. You can try again.";
  return "Scout reads your accounts' recent posts and scores them for you. It usually takes under a minute.";
}

function replyStep(facts: FirstRunFacts, target: ReplyTarget): { detail: string; action: FirstRunAction } {
  if (target?.kind === "reply") {
    return {
      detail: "A reply is written. Edit it if you like, then approve it. You post it on X yourself.",
      action: { kind: "link", href: `#${cardAnchor(target.key)}`, label: "Review the reply" },
    };
  }
  if (target?.kind === "conversation") {
    return {
      detail: "Scout found a conversation for you. Ask for a draft, edit it, then approve it. You post it on X yourself.",
      action: { kind: "link", href: `#${cardAnchor(target.key)}`, label: "View the conversation" },
    };
  }
  if (target?.kind === "feed") {
    return {
      detail: "Matches from your scans are in Opportunities. Pick one, generate a reply and open it on X.",
      action: { kind: "link", href: "/opportunities", label: "Open Opportunities" },
    };
  }
  if (facts.scanned && facts.notScored) {
    return {
      detail: `The last scan's posts aren't scored yet. ${facts.notScored}`,
      action: { kind: "link", href: "/watchlist", label: "See recent scans" },
    };
  }
  return {
    detail: facts.scanned
      ? "No match is waiting right now. Scout only shows posts worth your time, so adding a few active accounts helps most."
      : "Scout drafts it in your voice. You edit, approve and post it yourself.",
    action: { kind: "link", href: "/watchlist", label: "Add more accounts" },
  };
}
