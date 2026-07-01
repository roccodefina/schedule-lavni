# Architecture

## Overview

The assistant is a single Node/TypeScript service. A thin Express layer exposes an
agent that turns an admin message into a **decision** plus side effects (a booking, a
mock Slack post, an approval request). All scheduling authority is funneled through
one place — `handleSchedule` in `src/agent/agent.ts` — so the safety rules can't be
bypassed by another code path.

```
Browser (public/)                Express (src/server.ts)
  chat UI  ────POST /api/message──▶  processMessage(text)
  state panel ◀──GET /api/state───   store snapshot
                                          │
                                          ▼
                                   Agent orchestrator (agent.ts)
                     ┌───────────────┬───────────┴───────────┬──────────────┐
                     ▼               ▼                       ▼              ▼
                classify         extract (NLU)            scheduling      slack (mock)
                command       rules ─┬─ optional LLM      checks +        notify /
                (nlu.ts)             │  (llm.ts)          gates           approval
                                 resolver                (scheduling.ts)  (slack.ts)
                                 (resolver.ts)                │
                                                              ▼
                                                     store (dataStore.ts)
                                                  clients · therapists · appts
                                                  blocks · conversations · audit
                                                  · pending approvals
```

## Request lifecycle

1. **Classify** the message: `approval_response` · `scan` · `schedule` · `help`
   (`classifyCommand`). Anything that reads as a scheduling intent routes to the
   schedule path even without the word "schedule".
2. **Extract** intent + entities (`extract`): the deterministic parser always runs;
   if an API key is present the LLM result is merged in (LLM for intent/names, chrono
   for the concrete local time), with graceful fallback on any error.
3. **Resolve** client and therapist against the roster (`resolver.ts`) → `ok` /
   `not_found` / `ambiguous`.
4. **Evaluate the gates** in a fixed order, collecting a `Gate[]` (pass/fail/skipped)
   and a list of blockers. The gate list is returned to the UI and rendered as the
   decision ladder.
5. **Decide**:
   - duplicate found → `no_action`
   - reschedule / cancel → `needs_approval` (never automatic)
   - any blocker → `needs_approval`
   - confirm with no matching appointment → `needs_approval`
   - otherwise → **schedule** and post a Slack notification
6. **Side effects**: write to the store, append an audit entry, produce Slack
   message(s), and return an `AgentResult`.

## Availability & conflict model (`scheduling.ts`)

- **Working hours**: per-therapist per-weekday windows; the whole session must fit.
- **Blocked slots** and **appointments** are checked with a half-open interval
  overlap (`[start, start+duration)`), so back-to-back sessions don't false-positive.
- **Duplicate** = same client + therapist + start time on an active appointment.
- **Alternatives**: free 60-minute slots on the requested day and the next five
  working days, ranked by closeness to the requested time.

## Calendar write & approval flow

Writes happen in exactly two places: a direct schedule (all gates pass) and an
approval follow-through. The approval step re-runs the therapist-conflict check
immediately before writing, so a slot that filled up between the request and the
approval is still rejected (last-write-wins safety).

Pending approvals are stored keyed by id (`appr_N`) with the resolved client/therapist,
the requested time, suggested alternatives, the source, and the original snippet. The
admin picks a time by option number, by natural language, or accepts as requested.

## Slack flow (mock)

`slack.ts` builds structured messages for `#lavni-admin` and also prints them to the
server console. Two kinds:

- **notification** — emitted on every successful booking (direct or post-approval),
  tagged with whether it was direct or after approval.
- **approval_request** — emitted whenever the agent can't safely act, including from
  scans; carries the issue, suggested alternatives, and the approval id.

Swapping in real Slack means replacing the two `build*` functions with Slack Web API
calls (`chat.postMessage`, Block Kit + interactive buttons for approve/reject). The
rest of the agent is unchanged.

## Audit logging

Every consequential step (`appointment_scheduled`, `approval_requested`,
`approval_rejected`, `appointment_scheduled_after_approval`, `conversation_scan`) is
appended to an in-memory audit log, surfaced in the UI panel. In production this is an
append-only store — important for a HIPAA context where you must be able to show who
scheduled what and when.

## Error handling

- LLM failures degrade to rules (never crash the request).
- The API returns structured `{ error }` and the UI renders it as an agent message.
- Unresolved entities become gate failures and approval requests rather than guesses —
  the agent prefers to ask over to act.

## Security / HIPAA notes (prototype scope)

This prototype uses fake data and no PHI. A production version would need:
encryption in transit and at rest; authenticated admin identity on every request (the
audit log records an actor but does not yet authenticate it); least-privilege access to
each channel's API; PHI kept out of logs and out of any LLM prompt (or via a BAA-covered
model); and retention/deletion policies. The LLM boundary matters most: today the agent
can run with **no external calls at all**, which is the safest default for PHI.

## Wiring in real integrations

The code depends on interfaces, not vendors:

- **RingCentral / Twilio / therapist chat** → replace the JSON in
  `data/conversations/` with adapters that pull messages via each API and normalize
  them into the `Conversation` shape. The scanner is source-agnostic.
- **Clients / therapists / calendar** → replace `dataStore.ts` with a DB + calendar
  service (e.g. Google Calendar / internal EHR). Keep the method signatures
  (`listAppointments`, `addAppointment`, `getClient`, …) and nothing else changes.
- **Scheduling** stays as the single source of truth for whether an action is safe,
  regardless of how the request arrived or how it was understood.

## File map

```
src/
  server.ts            Express app + API
  config.ts            mock clock + naive-local time helpers
  types.ts             domain + agent types
  store/dataStore.ts   in-memory data, appts, approvals, audit
  resolve/resolver.ts  client/therapist name resolution
  agent/
    nlu.ts             command classification, intent, entity + time extraction
    llm.ts             optional Claude layer (graceful fallback)
    scanner.ts         conversation review (no side effects)
    agent.ts           orchestrator + safety gates + decision
  scheduling.ts        working hours, conflicts, duplicates, alternatives
  slack/slack.ts       mock Slack notifications + approval requests
public/                chat UI (index.html, styles.css, app.js)
data/                  mock clients, therapists, appointments, blocks, conversations
test/scenarios.ts      six-scenario harness (npm test)
```
