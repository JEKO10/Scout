import { countInvitations, getTesterRows } from "@/db/queries/betaOverview";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { activation, blockerOf, commonBlockers, durationText, firstUsefulText, ofText, retention, timeToUseful, totals } from "@/lib/beta/overview";

const usd = (value: number) => `$${value.toFixed(2)}`;

/** Day 66, internal accounts only: how the private beta is going, as counts. No emails, handles or text. */
export async function BetaOverview() {
  let data: [Awaited<ReturnType<typeof countInvitations>>, Awaited<ReturnType<typeof getTesterRows>>];
  try {
    data = await Promise.all([countInvitations(), getTesterRows()]);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    return <p className="memory-note">Beta overview: migration beta_grants is pending.</p>;
  }
  const [invitations, testers] = data;
  const sum = totals(testers);
  const useful = timeToUseful(testers);
  const now = new Date();
  const metrics: [string, string][] = [
    [String(invitations.open), "Invited, not signed up"],
    [String(invitations.accepted), "Active testers"],
    [`${sum.scansCompleted} / ${sum.scansFailed}`, "Scans: completed / failed"],
    [ofText(sum.scansEmpty, sum.scansCompleted), "Scans that found nothing"],
    [ofText(sum.used, sum.recommendations), "Recommendations used"],
    [durationText(useful.medianMs), `Median time to first useful recommendation (${useful.reached} of ${useful.total} got there)`],
    [ofText(sum.approved, sum.approved + sum.declined), "Approved of decided"],
    [usd(sum.spentUsd), "API spend this month"],
    [String(sum.refused), "Hit their allowance"],
  ];
  return (
    <section className="memory-section" aria-labelledby="beta-overview-title">
      <p className="eyebrow">Beta</p>
      <h2 id="beta-overview-title">Private beta</h2>
      <section className="metrics-strip" aria-label="Private beta">
        {metrics.map(([value, label]) => (
          <div key={label} className="metric">
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </section>
      {invitations.expired + invitations.revoked > 0 && (
        <p className="memory-note">
          Ended invitations: {invitations.expired} expired, {invitations.revoked} revoked.
        </p>
      )}
      {testers.length === 0 ? (
        <p className="memory-note">No tester has accepted an invitation yet.</p>
      ) : (
        <>
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Testers</th>
                </tr>
              </thead>
              <tbody>
                {activation(testers).map(({ label, count }) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{count}</td>
                  </tr>
                ))}
                {retention(testers, now).map(({ day, returned, eligible }) => (
                  <tr key={day}>
                    <td>Came back on day {day}</td>
                    <td>{ofText(returned, eligible)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="memory-note">
            {commonBlockers(testers)
              .map(({ blocker, count }) => `${blocker}: ${count}`)
              .join(" · ") || "Nothing is blocking anyone."}
          </p>
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Tester</th>
                  <th>Joined</th>
                  <th title="UTC days with a signed-in visit">Days active</th>
                  <th title="Completed / failed">Scans</th>
                  <th title="Used / found">Recommendations</th>
                  <th title="From joining to the first conversation they saved, or whose reply they approved, copied or opened on X">First useful</th>
                  <th title="Approved / declined">Decisions</th>
                  <th>Spend this month</th>
                  <th>In the way</th>
                </tr>
              </thead>
              <tbody>
                {testers.map((t) => (
                  <tr key={t.profileId}>
                    <td>{t.profileId.slice(0, 8)}</td>
                    <td>{t.acceptedAt.toISOString().slice(0, 10)}</td>
                    <td>{t.activeDays.length}</td>
                    <td>
                      {t.scansCompleted} / {t.scansFailed}
                    </td>
                    <td>
                      {t.recommendationsUsed} / {t.recommendations}
                    </td>
                    <td>{firstUsefulText(t)}</td>
                    <td>
                      {t.approved} / {t.declined}
                    </td>
                    <td>{usd(t.spentMicros / 1_000_000)}</td>
                    <td>{blockerOf(t) ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="memory-note">
        Counted from stored records since each tester joined; days are UTC. Spend is what Scout&apos;s ledger counted, X and OpenAI together, including
        requests whose outcome is unknown. Your X and OpenAI bills are the truth.
      </p>
    </section>
  );
}
