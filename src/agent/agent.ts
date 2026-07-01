// ---------------------------------------------------------------------------
// Agent orchestrator. Routes an admin message to one of:
//   - schedule   : evaluate a scheduling request through safety gates
//   - scan       : review conversations and surface opportunities (no action)
//   - approval_response : act on an admin's approval/rejection
//   - help       : usage guidance
//
// The scheduling path runs a fixed sequence of gates. It only books directly
// when every gate passes AND the intent is a direct "schedule". Anything
// unclear or risky becomes a Slack approval request instead.
// ---------------------------------------------------------------------------

import { CONFIG, formatLocal, refDate, toLocalIso } from '../config.js';
import { store } from '../store/dataStore.js';
import { resolveClient, resolveTherapist } from '../resolve/resolver.js';
import { classifyCommand, extractFromAdminCommand, parseTime } from './nlu.js';
import { extractWithLLM } from './llm.js';
import { scanConversations } from './scanner.js';
import {
  blockedConflict, clientConflict, findDuplicate, suggestAlternatives,
  therapistConflict, withinWorkingHours,
} from '../scheduling.js';
import { buildApprovalRequest, buildScheduledNotification } from '../slack/slack.js';
import type {
  AgentResult, Client, ExtractedDetails, Gate, PendingApproval, SlackMessage,
  Source, Therapist,
} from '../types.js';
import * as chrono from 'chrono-node';

const DUR = CONFIG.defaultDurationMinutes;

export async function processMessage(text: string): Promise<AgentResult> {
  const command = classifyCommand(text);
  switch (command) {
    case 'approval_response': return handleApprovalResponse(text);
    case 'scan': return handleScan(text);
    case 'schedule': return handleSchedule(text);
    default: return helpResult();
  }
}

// --- Extraction merge -------------------------------------------------------

async function extract(text: string): Promise<ExtractedDetails> {
  const base = extractFromAdminCommand(text);
  const llm = await extractWithLLM(text);
  if (!llm) return base;
  // Trust the LLM for intent/names, keep chrono's concrete local time.
  return {
    clientName: llm.clientName ?? base.clientName,
    therapistName: llm.therapistName ?? base.therapistName,
    whenPhrase: base.whenPhrase ?? llm.whenPhrase,
    startLocal: base.startLocal,
    intent: llm.intent ?? base.intent,
    confidence: Math.max(base.confidence, llm.confidence),
    engine: 'llm',
  };
}

// --- Schedule path ----------------------------------------------------------

function gate(key: string, label: string, status: Gate['status'], detail: string): Gate {
  return { key, label, status, detail };
}

async function handleSchedule(text: string): Promise<AgentResult> {
  const extracted = await extract(text);
  const gates: Gate[] = [];
  const blockers: string[] = [];

  // Gate 1 — resolve client
  let client: Client | undefined;
  if (!extracted.clientName) {
    gates.push(gate('resolve_client', 'Resolve client', 'fail', 'No client name found in the request.'));
    blockers.push('the client name is missing');
  } else {
    const r = resolveClient(extracted.clientName);
    if (r.status === 'ok') {
      client = r.matches[0];
      gates.push(gate('resolve_client', 'Resolve client', 'pass', `Matched ${client.firstName} ${client.lastName} (${client.clientId}).`));
    } else if (r.status === 'not_found') {
      gates.push(gate('resolve_client', 'Resolve client', 'fail', `No client matches "${extracted.clientName}".`));
      blockers.push(`the client "${extracted.clientName}" does not exist`);
    } else {
      const names = r.matches.map((c) => `${c.firstName} ${c.lastName}`).join(', ');
      gates.push(gate('resolve_client', 'Resolve client', 'fail', `Multiple clients match "${extracted.clientName}": ${names}.`));
      blockers.push(`there are multiple matching clients for "${extracted.clientName}" (${names})`);
    }
  }

  // Gate 2 — resolve therapist
  let therapist: Therapist | undefined;
  if (!extracted.therapistName) {
    gates.push(gate('resolve_therapist', 'Resolve therapist', 'fail', 'No therapist name found in the request.'));
    blockers.push('the therapist name is missing');
  } else {
    const r = resolveTherapist(extracted.therapistName);
    if (r.status === 'ok') {
      therapist = r.matches[0];
      gates.push(gate('resolve_therapist', 'Resolve therapist', 'pass', `Matched ${therapist.firstName} ${therapist.lastName} (${therapist.therapistId}).`));
    } else if (r.status === 'not_found') {
      gates.push(gate('resolve_therapist', 'Resolve therapist', 'fail', `No therapist matches "${extracted.therapistName}".`));
      blockers.push(`the therapist "${extracted.therapistName}" does not exist`);
    } else {
      const names = r.matches.map((t) => `${t.firstName} ${t.lastName}`).join(', ');
      gates.push(gate('resolve_therapist', 'Resolve therapist', 'fail', `Multiple therapists match "${extracted.therapistName}": ${names}.`));
      blockers.push(`there are multiple matching therapists for "${extracted.therapistName}" (${names})`);
    }
  }

  // Gate 3 — assignment
  if (client && therapist) {
    if (client.assignedTherapistId === therapist.therapistId) {
      gates.push(gate('assignment', 'Client–therapist assignment', 'pass', 'Requested therapist is the client\'s assigned therapist.'));
    } else {
      const assigned = store.therapistDisplayName(client.assignedTherapistId);
      gates.push(gate('assignment', 'Client–therapist assignment', 'fail', `${client.firstName} is assigned to ${assigned}, not ${therapist.firstName} ${therapist.lastName}.`));
      blockers.push(`${client.firstName} ${client.lastName} is assigned to ${assigned}, not the requested therapist`);
    }
  } else {
    gates.push(gate('assignment', 'Client–therapist assignment', 'skipped', 'Skipped until client and therapist resolve.'));
  }

  // Gate 4 — date/time
  const startLocal = extracted.startLocal;
  if (startLocal) {
    gates.push(gate('parse_time', 'Interpret date & time', 'pass', `${extracted.whenPhrase ?? ''} → ${formatLocal(startLocal)}.`));
  } else {
    gates.push(gate('parse_time', 'Interpret date & time', 'fail', extracted.whenPhrase ? `Understood "${extracted.whenPhrase}" but no specific time.` : 'No usable date/time found.'));
    blockers.push('the requested date or time is missing or unclear');
  }

  // Availability gates (need therapist + startLocal)
  let duplicate = undefined as ReturnType<typeof findDuplicate>;
  if (therapist && startLocal) {
    // Gate 5 — working hours
    if (withinWorkingHours(therapist, startLocal, DUR)) {
      gates.push(gate('working_hours', 'Within working hours', 'pass', 'Requested time is within the therapist\'s working hours.'));
    } else {
      gates.push(gate('working_hours', 'Within working hours', 'fail', `${therapist.firstName} is not working at that time.`));
      blockers.push(`${therapist.firstName} ${therapist.lastName} is outside working hours at that time`);
    }
    // Gate 6 — blocked slot
    const blk = blockedConflict(therapist.therapistId, startLocal, DUR);
    if (blk) {
      gates.push(gate('blocked_slot', 'Calendar not blocked', 'fail', `Blocked: ${blk.reason}.`));
      blockers.push(`the therapist's calendar is blocked (${blk.reason})`);
    } else {
      gates.push(gate('blocked_slot', 'Calendar not blocked', 'pass', 'No blocked slot at that time.'));
    }
    // Gate 7 — therapist conflict
    const tc = therapistConflict(therapist.therapistId, startLocal, DUR);
    if (tc) {
      gates.push(gate('therapist_conflict', 'Therapist free', 'fail', `${therapist.firstName} already has ${store.clientDisplayName(tc.clientId)} at that time (${tc.appointmentId}).`));
      blockers.push(`${therapist.firstName} ${therapist.lastName} already has another client scheduled during this time`);
    } else {
      gates.push(gate('therapist_conflict', 'Therapist free', 'pass', 'No conflicting appointment for the therapist.'));
    }
    // Gate 8 — client conflict
    if (client) {
      const cc = clientConflict(client.clientId, startLocal, DUR);
      if (cc && !(therapist && cc.therapistId === therapist.therapistId && cc.start === startLocal)) {
        gates.push(gate('client_conflict', 'Client free', 'fail', `${client.firstName} already has an appointment at that time (${cc.appointmentId}).`));
        blockers.push(`${client.firstName} ${client.lastName} already has an appointment at that time`);
      } else {
        gates.push(gate('client_conflict', 'Client free', 'pass', 'No conflicting appointment for the client.'));
      }
      // Gate 9 — duplicate
      duplicate = therapist ? findDuplicate(client.clientId, therapist.therapistId, startLocal) : undefined;
      if (duplicate) {
        gates.push(gate('duplicate_check', 'No duplicate', 'fail', `An identical appointment already exists (${duplicate.appointmentId}).`));
      } else {
        gates.push(gate('duplicate_check', 'No duplicate', 'pass', 'No existing appointment matches this request.'));
      }
    }
  } else {
    ['working_hours', 'blocked_slot', 'therapist_conflict', 'client_conflict', 'duplicate_check'].forEach((k) =>
      gates.push(gate(k, k.replace(/_/g, ' '), 'skipped', 'Skipped until therapist and time resolve.')),
    );
  }

  const source: Source = 'admin';
  const snippet = text;

  // --- Decision ---
  // Duplicate wins: recognise the existing appointment, create nothing.
  if (duplicate) {
    return {
      command: 'schedule', decision: 'no_action', gates, extracted,
      headline: 'Appointment already exists — no duplicate created',
      explanation: [
        `${store.clientDisplayName(duplicate.clientId)} already has an appointment with ${store.therapistDisplayName(duplicate.therapistId)} on ${formatLocal(duplicate.start)} (${duplicate.appointmentId}).`,
        'This looks like a confirmation of an existing appointment, so I did not create a new one.',
      ],
    };
  }

  // Reschedule / cancel always require approval.
  if (extracted.intent === 'reschedule' || extracted.intent === 'cancel') {
    const existing = client ? clientConflictAny(client.clientId) : undefined;
    const reason = extracted.intent === 'reschedule'
      ? 'Client requested a reschedule — changes to existing appointments need admin approval.'
      : 'Client requested a cancellation — cancellations need admin approval.';
    return needsApproval({
      gates, extracted, source, snippet, reason,
      client, therapist, startLocal,
      alternatives: therapist && startLocal ? suggestAlternatives(therapist.therapistId, startLocal, DUR) : [],
      extraExplanation: existing
        ? [`Found an existing appointment to act on: ${existing.appointmentId} on ${formatLocal(existing.start)}.`]
        : ['No matching existing appointment was found — please verify before changing anything.'],
    });
  }

  // Any blocker -> approval.
  if (blockers.length > 0) {
    return needsApproval({
      gates, extracted, source, snippet,
      reason: capitalize(blockers.join('; ')) + '.',
      client, therapist, startLocal,
      alternatives: therapist && startLocal ? suggestAlternatives(therapist.therapistId, startLocal, DUR) : [],
    });
  }

  // Confirm intent with no matching appointment -> verify, don't auto-book.
  if (extracted.intent === 'confirm') {
    return needsApproval({
      gates, extracted, source, snippet,
      reason: 'Message reads as a confirmation, but no matching appointment exists. Please verify before booking.',
      client, therapist, startLocal,
      alternatives: [],
    });
  }

  // All clear + explicit schedule -> book directly.
  const appt = store.addAppointment({
    clientId: client!.clientId,
    therapistId: therapist!.therapistId,
    start: startLocal!,
    durationMinutes: DUR,
    status: 'scheduled',
    source,
  });
  store.audit({ actor: 'assistant', action: 'appointment_scheduled', detail: `${appt.clientId} + ${appt.therapistId} @ ${appt.start}`, refId: appt.appointmentId });
  const slack = buildScheduledNotification(appt, source, false, snippet);

  return {
    command: 'schedule', decision: 'scheduled', gates, extracted, appointment: appt, slack: [slack],
    headline: 'Appointment scheduled',
    explanation: [
      `Booked ${store.clientDisplayName(appt.clientId)} with ${store.therapistDisplayName(appt.therapistId)} on ${formatLocal(appt.start)}.`,
      `Appointment ID: ${appt.appointmentId}. A notification was posted to the Lavni admin Slack channel.`,
    ],
  };
}

function clientConflictAny(clientId: string) {
  return store.listAppointments().find((a) => a.clientId === clientId);
}

interface ApprovalArgs {
  gates: Gate[];
  extracted: ExtractedDetails;
  source: Source;
  snippet: string;
  reason: string;
  client?: Client;
  therapist?: Therapist;
  startLocal?: string;
  alternatives: string[];
  extraExplanation?: string[];
}

function needsApproval(a: ApprovalArgs): AgentResult {
  const approval: PendingApproval = store.addApproval({
    reason: a.reason,
    clientId: a.client?.clientId,
    therapistId: a.therapist?.therapistId,
    requestedStartLocal: a.startLocal,
    durationMinutes: DUR,
    source: a.source,
    snippet: a.snippet,
    suggestedAlternatives: a.alternatives,
    intent: a.extracted.intent,
  });
  store.audit({ actor: 'assistant', action: 'approval_requested', detail: a.reason, refId: approval.approvalId });
  const slack = buildApprovalRequest(approval);

  const explanation = [
    `I could not safely schedule this: ${a.reason}`,
    'I did not book anything. A Slack approval request was posted to the Lavni admin channel.',
  ];
  if (a.extraExplanation) explanation.push(...a.extraExplanation);
  if (a.alternatives.length) {
    explanation.push('Suggested alternatives: ' + a.alternatives.map(formatLocal).join('; ') + '.');
    explanation.push(`Reply e.g. "approve ${approval.approvalId} option 1" to book, or "reject ${approval.approvalId}".`);
  } else {
    explanation.push(`Reply e.g. "approve ${approval.approvalId} <time>" once resolved, or "reject ${approval.approvalId}".`);
  }

  return {
    command: 'schedule', decision: 'needs_approval', gates: a.gates, extracted: a.extracted,
    approvalId: approval.approvalId, slack: [slack],
    headline: 'Needs admin approval',
    explanation,
  };
}

// --- Approval response ------------------------------------------------------

function handleApprovalResponse(text: string): AgentResult {
  const idMatch = text.match(/appr_\d+/);
  const pendings = store.listApprovals();
  const approval = idMatch ? store.getApproval(idMatch[0]) : (pendings.length === 1 ? pendings[0] : undefined);

  if (!approval) {
    return simple('help', 'no_action', 'No matching approval',
      idMatch ? [`I couldn't find pending approval ${idMatch[0]}. It may already be resolved.`]
              : ['Tell me which approval to act on, e.g. "approve appr_1 option 1".']);
  }

  if (/^\s*(reject|deny)\b/i.test(text)) {
    store.resolveApproval(approval.approvalId);
    store.audit({ actor: 'admin', action: 'approval_rejected', detail: approval.reason, refId: approval.approvalId });
    return simple('approval_response', 'no_action', 'Request rejected',
      [`Rejected ${approval.approvalId}. Nothing was scheduled.`]);
  }

  // Determine the chosen time.
  let start: string | undefined;
  const optMatch = text.match(/option\s+(\d+)/i);
  if (optMatch) {
    start = approval.suggestedAlternatives[Number(optMatch[1]) - 1];
  }
  if (!start) {
    const parsed = chrono.parse(text, refDate(), { forwardDate: true });
    if (parsed.length && parsed[0].start.isCertain('hour')) start = toLocalIso(parsed[0].start.date());
  }
  if (!start) start = approval.requestedStartLocal;

  if (!approval.clientId || !approval.therapistId || !start) {
    return simple('approval_response', 'needs_approval', 'Still missing details',
      ['I need a clear client, therapist and time to schedule. Please provide the missing piece.']);
  }

  // Re-check conflicts before writing.
  const tc = therapistConflict(approval.therapistId, start, approval.durationMinutes);
  if (tc) {
    return simple('approval_response', 'needs_approval', 'Chosen time still conflicts',
      [`${store.therapistDisplayName(approval.therapistId)} is still busy at ${formatLocal(start)} (${tc.appointmentId}). Pick another time.`]);
  }

  const appt = store.addAppointment({
    clientId: approval.clientId,
    therapistId: approval.therapistId,
    start,
    durationMinutes: approval.durationMinutes,
    status: 'scheduled',
    source: approval.source,
  });
  store.resolveApproval(approval.approvalId);
  store.audit({ actor: 'admin', action: 'appointment_scheduled_after_approval', detail: `${appt.clientId} + ${appt.therapistId} @ ${appt.start}`, refId: appt.appointmentId });
  const slack = buildScheduledNotification(appt, approval.source, true, approval.snippet);

  return {
    command: 'approval_response', decision: 'scheduled', appointment: appt, slack: [slack],
    headline: 'Approved and scheduled',
    explanation: [
      `Approved. ${store.clientDisplayName(appt.clientId)} is scheduled with ${store.therapistDisplayName(appt.therapistId)} on ${formatLocal(appt.start)}.`,
      `Appointment ID: ${appt.appointmentId}. A scheduling notification was sent to the Lavni admin Slack channel.`,
    ],
  };
}

// --- Scan path --------------------------------------------------------------

function handleScan(text: string): AgentResult {
  const t = text.toLowerCase();
  const sources: Source[] = [];
  if (t.includes('ringcentral')) sources.push('ringcentral');
  if (t.includes('twilio')) sources.push('twilio');
  if (t.includes('chat') || t.includes('dashboard') || t.includes('therapist')) sources.push('therapist_chat');

  // Date: "today" -> mock now; otherwise chrono.
  let date: string | undefined;
  if (t.includes('today')) {
    date = CONFIG.mockNow.slice(0, 10);
  } else {
    const parsed = chrono.parse(text, refDate(), { forwardDate: false });
    if (parsed.length) date = toLocalIso(parsed[0].start.date()).slice(0, 10);
  }

  const findings = scanConversations({ sources: sources.length ? sources : undefined, date });

  // Turn actionable findings into Slack approval requests (nothing is booked).
  const slack: SlackMessage[] = [];
  for (const f of findings) {
    if (f.intent === 'confirm') continue;
    const c = f.clientName ? resolveClient(f.clientName) : undefined;
    const th = f.therapistName ? resolveTherapist(f.therapistName) : undefined;
    const when = f.whenPhrase ? parseTime(f.snippet) : undefined;
    const clientId = c?.status === 'ok' ? c.matches[0].clientId : undefined;
    const therapistId = th?.status === 'ok' ? th.matches[0].therapistId : undefined;
    const startLocal = when?.startLocal && when.hasTime ? when.startLocal : undefined;
    const approval = store.addApproval({
      reason: `Found while scanning ${f.source} conversations (${f.intent}). Requires admin confirmation before any action.`,
      clientId, therapistId, requestedStartLocal: startLocal, durationMinutes: DUR,
      source: f.source, snippet: f.snippet,
      suggestedAlternatives: therapistId && startLocal ? suggestAlternatives(therapistId, startLocal, DUR) : [],
      intent: f.intent,
    });
    slack.push(buildApprovalRequest(approval));
  }

  store.audit({ actor: 'assistant', action: 'conversation_scan', detail: `sources=${sources.join(',') || 'all'} date=${date ?? 'any'} findings=${findings.length}` });

  const explanation = findings.length
    ? [`Found ${findings.length} scheduling-related message(s). I did not schedule anything — each needs admin review.`]
    : ['No scheduling-related messages found for that filter.'];

  return {
    command: 'scan', decision: findings.length ? 'needs_approval' : 'no_action',
    headline: findings.length ? `Scan complete — ${findings.length} finding(s)` : 'Scan complete — nothing actionable',
    explanation, scanFindings: findings, slack: slack.length ? slack : undefined,
  };
}

// --- Helpers ----------------------------------------------------------------

function simple(command: AgentResult['command'], decision: AgentResult['decision'], headline: string, explanation: string[]): AgentResult {
  return { command, decision, headline, explanation };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function helpResult(): AgentResult {
  return simple('help', 'no_action', 'Lavni Scheduling Assistant', [
    'I help the admin/support team schedule safely. Try:',
    '• "Schedule John Smith with Carol next Tuesday at 2 PM"',
    '• "Go through my RingCentral conversations from May 4 and find anyone who needs an appointment"',
    '• "Review today\'s Twilio messages and therapist-client chats and tell me who may need scheduling help"',
    'I never message clients — I only surface actions and post to the Lavni admin Slack channel.',
  ]);
}
