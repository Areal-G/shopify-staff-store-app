// Emails to staff. Every email is written to the outbox table (EmailMessage) and logged in the audit log;
// a sender then delivers what is queued. The app ships without an email provider (no paid service), so the
// default sender leaves emails queued and says so. To send for real, implement EmailSender with your
// provider and register it with setEmailSender at startup.

import type { EmailKind, Employee, Shop } from '@prisma/client';
import { Prisma } from '@prisma/client';
import prisma from '../db.server';
import { formatMinorPlain } from '../../shared/money';
import { personName } from '../lib/format';
import { audit } from './audit.server';
import { isDemoMode } from './demo.server';

export interface OutgoingEmail {
  to: string;
  subject: string;
  body: string;
}

export interface EmailSender {
  /** A short name for the audit log ("Postmark"). */
  name: string;
  send(email: OutgoingEmail): Promise<void>;
}

let sender: EmailSender | null = null;

/** Plugs in a real email provider. Without one, emails stay in the outbox. */
export function setEmailSender(next: EmailSender | null): void {
  sender = next;
}

/** How a queued email reads in the audit log when nothing can send it. */
export function queuedNote(): string {
  return isDemoMode() ? 'Email queued (not sent in demo)' : 'Email queued (no email provider set up)';
}

const KIND_LABEL: Record<EmailKind, string> = {
  LOW_BALANCE: 'low-balance email',
  NEW_PERIOD: 'new-period email',
  WELCOME: 'welcome email',
};

/**
 * Puts one email in the outbox, once per dedupe key (the same low balance in the same period is never
 * emailed twice), and tries to send it. Returns false when it was already queued or the person has no email.
 */
export async function queueEmail(
  shop: Pick<Shop, 'domain'>,
  employee: Pick<Employee, 'id' | 'email' | 'firstName' | 'lastName'>,
  kind: EmailKind,
  dedupeKey: string,
  content: { subject: string; body: string },
): Promise<boolean> {
  if (!employee.email) return false;
  let id: string;
  try {
    id = await prisma.$transaction(async (tx) => {
      const message = await tx.emailMessage.create({
        data: {
          shopDomain: shop.domain,
          employeeId: employee.id,
          to: employee.email ?? '',
          kind,
          subject: content.subject,
          body: content.body,
          dedupeKey,
        },
      });
      await audit(tx, shop.domain, {
        actor: 'system:email',
        action: 'email.queued',
        subjectType: 'employee',
        subjectId: employee.id,
        summary: `${queuedNote()}: ${KIND_LABEL[kind]} to ${personName(employee)}`,
        detail: { emailId: message.id, kind, subject: content.subject },
      });
      return message.id;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
    throw error;
  }
  await deliver(id);
  return true;
}

/** Sends one queued email with the configured sender. Without a sender it stays queued. */
export async function deliver(id: string): Promise<void> {
  if (!sender) return;
  const message = await prisma.emailMessage.findUnique({ where: { id } });
  if (!message || message.status !== 'QUEUED') return;
  try {
    await sender.send({ to: message.to, subject: message.subject, body: message.body });
    await prisma.emailMessage.update({ where: { id }, data: { status: 'SENT', sentAt: new Date() } });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    await prisma.emailMessage.update({ where: { id }, data: { status: 'FAILED', error: text.slice(0, 300) } });
  }
}

export function lowBalanceEmail(name: string, leftCents: number, currency: string, storeName: string) {
  return {
    subject: `You have ${formatMinorPlain(leftCents, currency)} left to spend`,
    body:
      `Hi ${name},\n\nYou have ${formatMinorPlain(leftCents, currency)} left of your staff allowance at ${storeName}. ` +
      `It starts again at the next reset.\n`,
  };
}

export function newPeriodEmail(name: string, amountCents: number, currency: string, storeName: string) {
  return {
    subject: `Your staff allowance is back to ${formatMinorPlain(amountCents, currency)}`,
    body: `Hi ${name},\n\nA new period has started: you have ${formatMinorPlain(amountCents, currency)} to spend at ${storeName}.\n`,
  };
}

export function welcomeEmail(name: string, storeName: string, storeUrl: string) {
  return {
    subject: `Your staff store at ${storeName}`,
    body: `Hi ${name},\n\nYou can now shop the staff store at ${storeUrl}. Sign in with this email to see your allowance.\n`,
  };
}
