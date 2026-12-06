import Link from "next/link";

import { TaskLauncher } from "@/components/autopilot/TaskLauncher";
import { READINESS_LABEL, type SpecialistRole, type SpecialistStage, type TeamView } from "@/lib/autopilot/team";
import type { TaskOption } from "@/services/autopilot/tasks";

// Day 53 "Your Scout Team": the plan seen through Scout's specialist roles.
// Server-rendered from derived state: no client code, no polling, nothing
// running in the background. Every link opens an existing Scout page.

function Go({ href, label, external, primary = false }: { href: string; label: string; external: boolean; primary?: boolean }) {
  const className = primary ? "primary-button" : "secondary-button";
  return external ? (
    <a href={href} className={className}>
      {label}
    </a>
  ) : (
    <Link href={href} className={className}>
      {label}
    </Link>
  );
}

function Stage({ stage, roleNames, option }: { stage: SpecialistStage; roleNames: Map<string, string>; option?: TaskOption }) {
  const uses = stage.dependsOn.map((role) => roleNames.get(role)).filter(Boolean);
  const showAction = stage.action && (stage.status === "ready" || stage.status === "waiting_for_user" || stage.status === "unavailable");
  return (
    <li className="team-stage" data-status={stage.status}>
      <div className="team-stage-head">
        <h4>{stage.label}</h4>
        <span className="ap-status" data-status={stage.status}>
          {READINESS_LABEL[stage.status]}
        </span>
      </div>
      <p className="team-objective">{stage.objective}</p>
      <p className="team-summary">{stage.summary}</p>
      {stage.evidence.length > 0 && (
        <ul className="ap-facts">
          {stage.evidence.slice(0, 3).map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      )}
      {stage.status === "blocked" && stage.blockedBy && roleNames.get(stage.blockedBy) && (
        <p className="ap-muted team-small">Waits on: {roleNames.get(stage.blockedBy)}</p>
      )}
      {uses.length > 0 && stage.status !== "blocked" && <p className="ap-muted team-small">Builds on: {uses.join(", ")}</p>}
      {showAction && stage.action && (
        <div className="team-stage-action">
          <Go href={stage.action.href} label={stage.action.label} external={stage.action.external} />
        </div>
      )}
      {option && <div className="team-stage-action">{<TaskLauncher option={option} />}</div>}
    </li>
  );
}

export function ScoutTeam({ team, options = {} }: { team: TeamView; options?: Partial<Record<SpecialistRole, TaskOption>> }) {
  const roleNames = new Map(team.stages.map((s) => [s.role, s.label]));
  const next = team.chief.next;
  return (
    <section className="team" aria-labelledby="team-title">
      <h3 id="team-title" className="ap-timeline-title">
        Your Scout Team
      </h3>
      <div className="team-chief">
        <p className="ap-eyebrow">Chief of Staff · Recommended next action</p>
        <p className="team-chief-message">{team.chief.message}</p>
        {next && (
          <div className="team-stage-action">
            <Go href={next.href} label={next.label} external={next.external} primary />
          </div>
        )}
      </div>
      <ul className="team-stages">
        {team.stages.map((stage) => (
          <Stage key={stage.id} stage={stage} roleNames={roleNames} option={options[stage.role]} />
        ))}
      </ul>
      <p className="ap-muted ap-small">
        These specialists are roles over Scout&apos;s existing tools, not separate AIs working in the background. Nothing runs, posts or replies on
        its own: a task runs only when you confirm it in its preview, once, and never starts another.
      </p>
    </section>
  );
}
