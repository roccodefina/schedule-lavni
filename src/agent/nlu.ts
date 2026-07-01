// ---------------------------------------------------------------------------
// Deterministic NLU: command classification, intent detection, entity + time
// extraction. chrono-node handles natural-language date/time. This layer is
// the default; the LLM layer (llm.ts) can override extraction when configured.
// ---------------------------------------------------------------------------

import * as chrono from 'chrono-node';
import { refDate, toLocalIso } from '../config.js';
import { store } from '../store/dataStore.js';
import type { Command, ExtractedDetails, Intent } from '../types.js';

interface Named { firstName: string; lastName: string }

/** Find the most specific mention of a roster person in free text. */
function findMention(text: string, people: Named[]): string | undefined {
  const lt = ' ' + text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
  for (const p of people) {
    if (lt.includes(` ${p.firstName.toLowerCase()} ${p.lastName.toLowerCase()} `)) {
      return `${p.firstName} ${p.lastName}`;
    }
  }
  for (const p of people) {
    if (lt.includes(` ${p.lastName.toLowerCase()} `)) return p.lastName;
  }
  for (const p of people) {
    if (lt.includes(` ${p.firstName.toLowerCase()} `)) return p.firstName;
  }
  return undefined;
}

const SCAN_HINTS = [
  'go through', 'review', 'scan', 'look through', 'look at', 'find anyone',
  'who needs', 'who may need', 'anyone who', 'go over',
];
const SOURCE_HINTS = ['ringcentral', 'twilio', 'chat', 'conversation', 'message', 'transcript'];
const SCHEDULE_VERBS = ['schedule', 'book', 'set up', 'set-up', 'put ', 'add '];

export function classifyCommand(text: string): Command {
  const t = text.toLowerCase();
  if (/\bappr_\d+\b/.test(t) || /^\s*(approve|reject|deny)\b/.test(t)) {
    return 'approval_response';
  }
  const looksScan = SCAN_HINTS.some((h) => t.includes(h)) && SOURCE_HINTS.some((h) => t.includes(h));
  if (looksScan) return 'scan';
  if (SCHEDULE_VERBS.some((v) => t.includes(v)) || detectIntent(text) !== 'none') {
    return 'schedule';
  }
  return 'help';
}

export function detectIntent(text: string): Intent {
  const t = text.toLowerCase();
  if (/\bcancel(l?ed|ling)?\b/.test(t) || /\bcan'?t (make|attend|come)\b/.test(t) || /\bwon'?t be able\b/.test(t)) {
    return 'cancel';
  }
  if (/\breschedul|move (it|my|the)|change (the |my )?(time|appointment|session)|push (it|back)|different time|another time\b/.test(t)) {
    return 'reschedule';
  }
  if (/\bconfirm(ed|ing)?\b|that works|works for me|\byes[, ]/.test(t)) {
    return 'confirm';
  }
  if (SCHEDULE_VERBS.some((v) => t.includes(v)) || /\b(another|extra|new) session\b|\bmeet with\b|set up a\b/.test(t)) {
    return 'schedule';
  }
  return 'none';
}

export interface ParsedTime {
  whenPhrase?: string;
  startLocal?: string;
  hasTime: boolean;
  hasDate: boolean;
}

export function parseTime(text: string): ParsedTime {
  const results = chrono.parse(text, refDate(), { forwardDate: true });
  if (results.length === 0) return { hasTime: false, hasDate: false };
  const r = results[0];
  const hasTime = r.start.isCertain('hour');
  const hasDate = r.start.isCertain('day') || r.start.isCertain('weekday') || r.start.isCertain('month');
  return {
    whenPhrase: r.text,
    startLocal: toLocalIso(r.start.date()),
    hasTime,
    hasDate,
  };
}

/** Extract scheduling details from an admin message using the roster + chrono. */
export function extractFromAdminCommand(text: string): ExtractedDetails {
  const intent = detectIntent(text);
  const time = parseTime(text);

  const clientName = findMention(text, store.clients);
  const therapistName = findMention(text, store.therapists);

  // Confidence heuristic.
  let confidence = 0.4;
  if (clientName) confidence += 0.2;
  if (therapistName) confidence += 0.15;
  if (time.hasDate) confidence += 0.15;
  if (time.hasTime) confidence += 0.1;

  return {
    clientName,
    therapistName,
    whenPhrase: time.whenPhrase,
    startLocal: time.hasTime ? time.startLocal : undefined,
    intent: intent === 'none' ? 'schedule' : intent,
    confidence: Math.min(confidence, 0.95),
    engine: 'rules',
  };
}
