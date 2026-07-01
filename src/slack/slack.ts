// ---------------------------------------------------------------------------
// Mock Slack layer. Produces structured messages for the Lavni admin channel.
// No real Slack connection — messages are returned to the caller (rendered in
// the web UI) and also printed to the server console so the flow is visible.
// ---------------------------------------------------------------------------

import { formatLocal } from '../config.js';
import { store } from '../store/dataStore.js';
import type { Appointment, PendingApproval, SlackMessage, Source } from '../types.js';

const CHANNEL = '#lavni-admin';

function sourceLabel(s: Source): string {
  return {
    ringcentral: 'RingCentral',
    twilio: 'Twilio',
    therapist_chat: 'Therapist/Client Chat',
    portal: 'Lavni Portal',
    admin: 'Admin (direct request)',
  }[s];
}

export function buildScheduledNotification(
  appt: Appointment,
  source: Source,
  viaApproval: boolean,
  snippet?: string,
): SlackMessage {
  const msg: SlackMessage = {
    channel: CHANNEL,
    kind: 'notification',
    title: 'New appointment scheduled by Lavni Scheduling Assistant',
    fields: [
      { label: 'Client', value: store.clientDisplayName(appt.clientId) },
      { label: 'Therapist', value: store.therapistDisplayName(appt.therapistId) },
      { label: 'Appointment', value: formatLocal(appt.start) },
      { label: 'Source', value: sourceLabel(source) },
      { label: 'Status', value: viaApproval ? 'Scheduled after admin approval' : 'Scheduled directly' },
      { label: 'Appointment ID', value: appt.appointmentId },
      { label: 'Timestamp', value: new Date().toISOString() },
    ],
    snippet,
  };
  console.log(renderForConsole(msg));
  return msg;
}

export function buildApprovalRequest(approval: PendingApproval): SlackMessage {
  const fields: SlackMessage['fields'] = [];
  if (approval.clientId) fields.push({ label: 'Client', value: store.clientDisplayName(approval.clientId) });
  if (approval.therapistId) fields.push({ label: 'Therapist', value: store.therapistDisplayName(approval.therapistId) });
  if (approval.requestedStartLocal) fields.push({ label: 'Requested time', value: formatLocal(approval.requestedStartLocal) });
  fields.push({ label: 'Source', value: sourceLabel(approval.source) });
  fields.push({ label: 'Issue', value: approval.reason });
  fields.push({ label: 'Approval ID', value: approval.approvalId });

  const msg: SlackMessage = {
    channel: CHANNEL,
    kind: 'approval_request',
    title: 'Scheduling approval needed',
    fields,
    snippet: approval.snippet,
    suggestedAlternatives: approval.suggestedAlternatives.map(formatLocal),
    approvalId: approval.approvalId,
  };
  console.log(renderForConsole(msg));
  return msg;
}

function renderForConsole(msg: SlackMessage): string {
  const lines = [
    '',
    `[SLACK -> ${msg.channel}] ${msg.title}`,
    ...msg.fields.map((f) => `  ${f.label}: ${f.value}`),
  ];
  if (msg.snippet) lines.push(`  Message: "${msg.snippet}"`);
  if (msg.suggestedAlternatives?.length) {
    lines.push('  Suggested alternatives:');
    msg.suggestedAlternatives.forEach((a, i) => lines.push(`    ${i + 1}. ${a}`));
  }
  return lines.join('\n');
}
