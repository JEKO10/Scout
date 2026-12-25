import { countInvitations, getTesterRows } from "@/db/queries/betaOverview";
import { isMissingSchemaError } from "@/db/schemaErrors";
import {
  activation,
  blockerOf,
  type Cohort,
  cohorts,
  durationText,
  firstUsefulText,
  isQuiet,
  lastSeen,
  ofText,
  QUIET_DAYS,
  retention,
  timeToUseful,
  topBlockers,
  totals,
} from "@/lib/beta/overview";
import { BETA_GRANT_RETENTION_DAYS } from "@/lib/compliance/retention";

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
  const everyone: Cohort = { week: "Everyone", testers: testers.length, retention: retention(testers, now), useful };
  const blockers = topBlockers(testers, now);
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
    [String(testers.filter((t) => isQuiet(t, now)).length), `Gone quiet: no visit for ${QUIET_DAYS} days or more`],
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
                  <th>Activation</th>
                  <th title="Got this far, or further">Testers</th>
                  <th title="Got this far and no further">Stopped here</th>
                </tr>
              </thead>
              <tbody>
                {activation(testers).map(({ label, count, stopped }) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{ofText(count, testers.length)}</td>
                    <td>{stopped || "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Joined in the week of</th>
                  <th>Testers</th>
                  {everyone.retention.map(({ day }) => (
                    <th key={day} title={`Came back on day ${day} after joining, of those whose day ${day} is over and who still had access`}>
                      Day {day}
                    </th>
                  ))}
                  <th title="Reached a first useful recommendation. Newer weeks have had less time for it.">First useful</th>
                  <th>Median time to it</th>
                </tr>
              </thead>
              <tbody>
                {[...cohorts(testers, now), everyone].map((cohort) => (
                  <tr key={cohort.week}>
                    <td>{cohort.week}</td>
                    <td>{cohort.testers}</td>
                    {cohort.retention.map(({ day, returned, eligible }) => (
                      <td key={day}>{ofText(returned, eligible)}</td>
                    ))}
                    <td>{ofText(cohort.useful.reached, cohort.useful.total)}</td>
                    <td>{durationText(cohort.useful.medianMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {blockers.length === 0 ? (
            <p className="memory-note">Nothing is blocking anyone.</p>
          ) : (
            <div className="analytics-table-wrap">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Top blockers</th>
                    <th>Testers</th>
                    <th title={`Of them, still have access but no visit for ${QUIET_DAYS} days or more`}>Gone quiet</th>
                  </tr>
                </thead>
                <tbody>
                  {blockers.map(({ blocker, count, quiet }) => (
                    <tr key={blocker}>
                      <td>{blocker}</td>
                      <td>{count}</td>
                      <td>{quiet || "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Tester</th>
                  <th>Joined</th>
                  <th title="UTC days with a signed-in visit">Days active</th>
                  <th>Last seen</th>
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
                    <td>{lastSeen(t)}</td>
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
        Counted from stored records since each tester joined; days are UTC. Deleted accounts are missing, and so are testers whose access ended more than{" "}
        {BETA_GRANT_RETENTION_DAYS} days ago, so old weeks can look better than they were. Spend is what Scout&apos;s ledger counted, X and OpenAI together, including
        requests whose outcome is unknown. Your X and OpenAI bills are the truth.
      </p>
    </section>
  );
}
