import { formatRelative } from "@/lib/format";
import type { LearnedItem, LearningProfile } from "@/lib/scout/learning";
import { RELEARN_EVERY } from "@/services/learning/learnFromHistory";

import { ThatsWrongButton, UpdateLearningButton } from "./LearningControls";

/** "What Scout has learned", each conclusion with its evidence and a way to correct it. */
export function LearnedPanel({
  learning,
  interactionCount,
  paused = false,
}: {
  learning: LearningProfile | null;
  interactionCount: number;
  /** Day 50: personalization is off in Settings */
  paused?: boolean;
}) {
  const sinceUpdate = interactionCount - (learning?.interactionsAtUpdate ?? 0);

  return (
    <section className="learned-panel" aria-labelledby="learned-title">
      <header>
        <div>
          <p className="eyebrow">
            {paused
              ? "Paused in Settings"
              : learning
              ? `Updated ${formatRelative(new Date(learning.updatedAt))} · ${sinceUpdate} new interactions since (auto-updates every ${RELEARN_EVERY})`
              : "Nothing learned yet"}
          </p>
          <h2 id="learned-title">What Scout has learned</h2>
        </div>
        {!paused && <UpdateLearningButton />}
      </header>

      {paused ? (
        <p className="memory-note">
          Personalization is off, so Scout isn&apos;t using or updating what it learned, and what you do now won&apos;t be learned from later. Your own rules below still apply. Turn it back on
          in Settings, under “What Scout has learned”.
        </p>
      ) : learning ? (
        <div className="learned-grid">
          <LearnedGroup
            title="Writing"
            items={[
              learning.preferredReplyLength,
              learning.variantPreference,
              ...learning.stylePreferences,
              ...learning.styleAvoidances.map((item) => ({ ...item, label: `Avoids: ${item.label}` })),
            ]}
          />
          <LearnedGroup
            title="Topics"
            items={[
              ...learning.preferredTopics.map((item) => ({ ...item, label: `↑ ${item.label}` })),
              ...learning.avoidedTopics.map((item) => ({ ...item, label: `↓ ${item.label}` })),
            ]}
          />
          <LearnedGroup title="People" items={learning.preferredAccounts} />
          <LearnedGroup
            title="Arguments to stop repeating"
            items={learning.overusedAngles.map((item) => ({ ...item, label: `“${item.label}”` }))}
          />
        </div>
      ) : (
        <p className="memory-note">
          Scout learns from repeated behavior: edit, copy, regenerate and skip a few
          replies, then update learning.
        </p>
      )}
    </section>
  );
}

function LearnedGroup({
  title,
  items,
}: {
  title: string;
  items: (LearnedItem | null)[];
}) {
  const present = items.filter((item): item is LearnedItem => item !== null);
  return (
    <div className="learned-group">
      <h3>{title}</h3>
      {present.length ? (
        <ul>
          {present.map((item) => (
            <li key={item.key} data-strength={item.strength}>
              <div>
                <strong>{item.label}</strong>
                <span>
                  {item.evidence} · {item.strength}
                </span>
              </div>
              <ThatsWrongButton itemKey={item.key} label={item.label} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="memory-note">No repeated pattern yet.</p>
      )}
    </div>
  );
}
