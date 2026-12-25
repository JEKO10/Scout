import "server-only";

// Day 73: where email will leave Scout, once the owner picks a service (gate
// G6). Until then there is no provider: nothing is sent, and nothing in the
// app calls sendEmail.

export type EmailMessage = { to: string; subject: string; text: string; html: string };

export interface EmailProvider {
  name: string;
  /** Throws when the service refuses or doesn't answer */
  send(message: EmailMessage): Promise<void>;
}

/** The service in use: none. A provider is added here, behind its own setting, after G6. */
export function activeEmailProvider(): EmailProvider | null {
  return null;
}

export type EmailResult = { sent: true } | { sent: false; reason: "no_provider" };

export async function sendEmail(message: EmailMessage, provider = activeEmailProvider()): Promise<EmailResult> {
  if (!provider) return { sent: false, reason: "no_provider" };
  await provider.send(message);
  return { sent: true };
}
