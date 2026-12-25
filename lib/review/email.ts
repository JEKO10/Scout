// Day 73: the weekly review as an email. Pure: it builds the message, it
// doesn't send it (lib/email/provider.ts has no provider yet).
import { activityRows, ENGAGEMENT_NOTE, engagementRows, focusTitle, type ReviewRow, type WeeklyReview } from "./week";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const heading = (title: string) => `<h2 style="font-size:16px;margin:24px 0 8px">${escapeHtml(title)}</h2>`;
const link = (href: string, label: string) => `<a href="${escapeHtml(href)}" style="color:#1d4ed8">${escapeHtml(label)}</a>`;
const cell = "border-top:1px solid #e5e5e5;padding:8px 0";

function table(rows: ReviewRow[]): string {
  const lines = rows.map((row) => {
    const note = row.note ? `<br><span style="font-size:12px;color:#555">${escapeHtml(row.note)}</span>` : "";
    return `<tr><td style="${cell};font-size:14px">${escapeHtml(row.label)}${note}</td><td align="right" style="${cell};font-size:18px;font-weight:bold">${escapeHtml(row.value)}</td></tr>`;
  });
  return lines.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${lines.join("")}</table>` : "";
}

/** `unsubscribeUrl` is required: a weekly email can't be written without a way out of it */
export function weeklyReviewEmail(
  review: WeeklyReview,
  { appUrl, unsubscribeUrl }: { appUrl: string; unsubscribeUrl: string },
): { subject: string; text: string; html: string } {
  const { week, engagement, focus } = review;
  const activity = activityRows(review);
  const onX = engagementRows(engagement);
  const note = ENGAGEMENT_NOTE[engagement.status];
  const next = focusTitle(week.which);
  const reviewUrl = `${appUrl}/review?week=${week.which}`;
  const subject = `Your week on X: ${week.label}`;

  const line = (row: ReviewRow) => `- ${row.label}: ${row.value}${row.note ? ` (${row.note})` : ""}`;
  const text = [
    subject,
    ["What you did", ...activity.map(line)].join("\n"),
    ["How your posts did", ...onX.map(line), note].join("\n"),
    [next, ...focus.map((f, i) => `${i + 1}. ${f.title}. ${f.why}\n   ${appUrl}${f.href}`)].join("\n"),
    `See it in Scout: ${reviewUrl}`,
    `Stop these emails: ${unsubscribeUrl}`,
  ].join("\n\n");

  const steps = focus.map(
    (f) => `<li style="margin-bottom:12px"><strong>${escapeHtml(f.title)}</strong><br>${escapeHtml(f.why)}<br>${link(`${appUrl}${f.href}`, f.action)}</li>`,
  );
  const html = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>`,
    `<body style="margin:0;padding:16px;background:#fff;color:#111;font-family:Arial,sans-serif"><div style="max-width:560px;margin:0 auto">`,
    `<h1 style="font-size:20px;margin:0">${escapeHtml(subject)}</h1>`,
    heading("What you did"),
    table(activity),
    heading("How your posts did"),
    table(onX),
    `<p style="font-size:13px;color:#555">${escapeHtml(note)}</p>`,
    heading(next),
    `<ol style="margin:0;padding-left:20px;font-size:14px">${steps.join("")}</ol>`,
    `<p style="font-size:14px;margin:24px 0">${link(reviewUrl, "See it in Scout")}</p>`,
    `<p style="font-size:13px">${link(unsubscribeUrl, "Stop these emails")}</p>`,
    `</div></body></html>`,
  ].join("\n");
  return { subject, text, html };
}
