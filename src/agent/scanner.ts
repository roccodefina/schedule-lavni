// ---------------------------------------------------------------------------
// Conversation scanner. Reviews mock conversations and surfaces scheduling
// opportunities WITHOUT taking action. Everything found via a scan requires
// admin approval before anything is scheduled (per the workflow rules).
// ---------------------------------------------------------------------------

import { store } from '../store/dataStore.js';
import { detectIntent, parseTime } from './nlu.js';
import { resolveClient } from '../resolve/resolver.js';
import type { Conversation, Intent, ScanFinding, Source } from '../types.js';

export interface ScanFilter {
  sources?: Source[];
  date?: string; // YYYY-MM-DD
}

function clientParticipant(convo: Conversation): string | undefined {
  for (const p of convo.participants) {
    if (resolveClient(p).status === 'ok') return p;
  }
  // Fallback: first participant that isn't an obvious Lavni/system name.
  return convo.participants.find((p) => !/lavni|support|reminder/i.test(p));
}

function recommend(intent: Intent): string {
  switch (intent) {
    case 'schedule': return 'Client is asking to book a session. Confirm therapist/time, then approve to schedule.';
    case 'reschedule': return 'Client wants to move an appointment. Locate the existing one and approve a new time.';
    case 'cancel': return 'Client is asking to cancel. Confirm and cancel the existing appointment on approval.';
    case 'confirm': return 'Client is confirming an existing appointment. Verify no new booking is needed.';
    default: return 'Possible scheduling-related message. Needs human review.';
  }
}

export function scanConversations(filter: ScanFilter): ScanFinding[] {
  const findings: ScanFinding[] = [];

  for (const convo of store.conversations) {
    if (filter.sources && !filter.sources.includes(convo.source)) continue;
    if (filter.date && convo.date !== filter.date) continue;

    const clientName = clientParticipant(convo);
    // Only analyse messages authored by the client (not Lavni/system/therapist).
    const clientMessages = convo.messages.filter(
      (m) => clientName && m.from.toLowerCase() === clientName.toLowerCase(),
    );
    const text = clientMessages.map((m) => m.text).join(' ');
    if (!text) continue;

    const intent = detectIntent(text);
    if (intent === 'none') continue;

    const time = parseTime(text);
    const therapistName = findTherapistMention(text) ?? findTherapistMention(convo.participants.join(' '));
    const snippet = clientMessages[clientMessages.length - 1].text;

    findings.push({
      conversationId: convo.conversationId,
      source: convo.source,
      clientName,
      therapistName,
      intent,
      whenPhrase: time.whenPhrase,
      snippet,
      recommendedAction: recommend(intent),
      needsApproval: true,
    });
  }

  return findings;
}

function findTherapistMention(text: string): string | undefined {
  const lt = ' ' + text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
  for (const t of store.therapists) {
    if (lt.includes(` ${t.firstName.toLowerCase()} ${t.lastName.toLowerCase()} `)) return `${t.firstName} ${t.lastName}`;
  }
  for (const t of store.therapists) {
    if (lt.includes(` ${t.lastName.toLowerCase()} `)) return t.lastName;
  }
  for (const t of store.therapists) {
    if (lt.includes(` ${t.firstName.toLowerCase()} `)) return t.firstName;
  }
  return undefined;
}
