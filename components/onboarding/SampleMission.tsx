import { SAMPLE_MISSION, SAMPLE_MISSION_LABEL, SAMPLE_MISSION_NOTE } from "@/lib/onboarding/sampleMission";

/** Day 68: what a mission looks like, before the first real scan. Text only: no buttons, no links. */
export function SampleMission() {
  return (
    <section className="sample-mission" aria-labelledby="sample-mission-title">
      <p className="sample-mission-tag">{SAMPLE_MISSION_LABEL}</p>
      <h2 id="sample-mission-title">What a daily mission looks like</h2>
      <p className="sample-mission-note">{SAMPLE_MISSION_NOTE} Yours is built from the accounts you watch.</p>
      <ul>
        {SAMPLE_MISSION.map((item) => (
          <li key={item.lane}>
            <p className="brief-lane">
              {SAMPLE_MISSION_LABEL} · {item.lane}
            </p>
            <p className="brief-item-title">{item.title}</p>
            {item.post && (
              <p className="brief-context">
                {item.post.author}: &ldquo;{item.post.text}&rdquo;
              </p>
            )}
            <p className="brief-why">
              <span>Why it matters:</span> {item.why}
            </p>
            <blockquote>{item.draft}</blockquote>
          </li>
        ))}
      </ul>
    </section>
  );
}
