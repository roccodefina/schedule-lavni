// ---------------------------------------------------------------------------
// Scenario harness. Runs the agent through the six required demo scenarios
// directly (no HTTP) and prints the decisions + gates. Run with `npm test`.
// ---------------------------------------------------------------------------

import { processMessage } from '../src/agent/agent.js';
import type { AgentResult } from '../src/types.js';

const line = '─'.repeat(78);

function show(title: string, r: AgentResult) {
  console.log(`\n${line}\n▶  ${title}`);
  console.log(`   decision : ${r.decision.toUpperCase()}  —  ${r.headline}`);
  r.explanation?.forEach((e) => console.log(`   · ${e}`));
  if (r.gates) {
    console.log('   gates:');
    for (const g of r.gates) {
      const mark = g.status === 'pass' ? '✓' : g.status === 'fail' ? '✕' : '–';
      console.log(`     [${mark}] ${g.label.padEnd(28)} ${g.detail}`);
    }
  }
  if (r.scanFindings?.length) {
    console.log('   findings:');
    for (const f of r.scanFindings) {
      console.log(`     • (${f.intent}) ${f.clientName ?? '?'}${f.therapistName ? ' → ' + f.therapistName : ''} [${f.source}/${f.conversationId}]`);
      console.log(`       "${f.snippet}"`);
    }
  }
  if (r.slack?.length) {
    r.slack.forEach((m) => console.log(`   slack → ${m.channel}: ${m.title}${m.approvalId ? ` (${m.approvalId})` : ''}`));
  }
}

async function run() {
  const steps: [string, string][] = [
    ['Scenario 1 — Clear request (should SCHEDULE)', 'Schedule John Smith with Carol next Tuesday at 2 PM'],
    ['Scenario 2a — Blocked slot (should NEED APPROVAL)', 'Schedule John Smith with Carol next Tuesday at 10 AM'],
    ['Scenario 2b — Therapist conflict + not assigned (should NEED APPROVAL)', 'Schedule Robert Johnson with Carol next Tuesday at 3 PM'],
    ['Scenario 3 — Ambiguous client & therapist (should NEED APPROVAL)', 'Schedule John with David next Tuesday at 11 AM'],
    ['Scenario 4 — Duplicate / confirmation (should take NO ACTION)', 'Emily Chen wants to confirm her session with Carol on Tuesday at 3 PM'],
    ['Scenario 5 — Reschedule (should NEED APPROVAL, no auto-change)', 'Maria Garcia wants to reschedule her session with David Lee to Thursday at 11 AM'],
    ['Scenario 6 — Daily scan (should list, NO scheduling)', 'Go through my RingCentral conversations from May 4 and find anyone who needs an appointment'],
    ['Scenario 6b — Scan today across Twilio + chats', "Review today's Twilio messages and therapist-client chats and tell me who may need scheduling help"],
  ];

  for (const [title, text] of steps) {
    show(title, await processMessage(text));
  }

  // Approval follow-through: approve the first pending approval (from scenario 2b).
  console.log(`\n${line}\n▶  Approval follow-through`);
  const approve = await processMessage('approve appr_1 option 1');
  show('Admin approves appr_1 option 1', approve);

  console.log(`\n${line}\nDone.\n`);
}

run().catch((e) => { console.error(e); process.exit(1); });
