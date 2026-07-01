# Lavni Internal Scheduling Assistant Agent

An internal tool the **Lavni admin / support team talks to** in order to schedule
therapy sessions safely. It reads mock client communications (RingCentral, Twilio,
therapist–client chat), detects scheduling intent, resolves clients and therapists,
checks availability and conflicts, prevents duplicates, and **asks a human for
approval whenever anything is unclear or risky**. It never messages clients and
never auto-joins any client channel — it only surfaces actions to the admin team and
posts to a (mock) Lavni admin Slack channel.

> Prototype for the Lavni technical interview. Built as an **agent**: it decides
> what to do, but its authority is deliberately bounded by a fixed set of safety
> gates and a human-approval step.

---

## Run it

```bash
npm install
npm run dev        # or: npm start
# open http://localhost:3000
```

Requires Node 18+. No API key needed — it runs on a deterministic rule-based NLU by
default. To validate the core logic without the browser:

```bash
npm test           # runs the six demo scenarios and prints the decisions + gates
```

### Optional: real LLM for language understanding

The agent works with zero configuration. If you want it to use Claude for intent /
entity extraction, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`. On any
error it silently falls back to the rule-based parser, so the app always runs.

```bash
cp .env.example .env
# edit .env, set ANTHROPIC_API_KEY=...
```

The header shows which engine is active (`rules` vs `Claude + rules`).

---

## The mock world

Time is pinned so relative phrases are reproducible. **"Now" = Friday, May 8, 2026,
9:00 AM ET** (set via `MOCK_NOW`). So "next Tuesday" = **May 12, 2026**.

- **Clients** (`data/clients.json`): John Smith→Carol, Maria Garcia→David Lee,
  Emily Chen→Carol, Robert Johnson→David Lee, **John Sanders**→David Kim.
  Two "John"s make first-name-only requests ambiguous on purpose.
- **Therapists** (`data/therapists.json`): Carol Adams (Mon–Fri 9–5),
  **David Lee** (Mon–Fri 10–6), **David Kim** (Tue/Thu 9–1). Two "David"s make
  "David" ambiguous on purpose.
- **Appointments** (`data/appointments.json`): Emily+Carol Tue 3 PM (used for the
  duplicate + conflict cases); Maria+David Lee Wed 11 AM (used for reschedule).
- **Blocked slots** (`data/blockedSlots.json`): Carol Tue 10 AM (supervision).
- **Conversations** (`data/conversations/*.json`): RingCentral (May 4), Twilio and
  therapist chat (May 8) — a mix of schedule / reschedule / cancel / confirm / noise.

Appointments, the audit log and approvals live in memory and reset when you restart.

---

## What it does, and how it stays safe

Every direct scheduling request passes through a fixed **ladder of safety gates**,
shown in the UI:

1. **Resolve client** — exists? unique? (multiple matches → stop)
2. **Resolve therapist** — exists? unique?
3. **Client–therapist assignment** — is this the client's assigned therapist?
4. **Interpret date & time** — a concrete date *and* time?
5. **Within working hours**
6. **Calendar not blocked**
7. **Therapist free** — no overlapping appointment
8. **Client free**
9. **No duplicate** — identical appointment already on the calendar?

### It schedules directly only when

the admin explicitly asks to schedule **and** the client, therapist and time are all
clear, the therapist is available, there is no conflict, and it is not a duplicate.
On success it books the appointment and posts a **Slack notification** to
`#lavni-admin`.

### It stops and asks for approval when

anything is unclear or risky — client/therapist missing, not found, or ambiguous;
client not assigned to that therapist; time missing/unclear; outside working hours;
blocked slot; a therapist or client conflict; **or the request is a reschedule or a
cancellation** (those never happen automatically). It posts a **Slack approval
request** to `#lavni-admin` with suggested alternative times, and books nothing.

The admin resolves it from chat (or the buttons on the approval card):

```
approve appr_2 option 1     # book the first suggested alternative
approve appr_2 Thursday at 1 PM
reject appr_2
```

Before writing, the approval step **re-checks conflicts** so an alternative that has
since filled up is still caught.

### Duplicate prevention

If an identical appointment (same client + therapist + start) already exists, the
agent recognizes it as a confirmation and takes **no action** rather than creating a
second booking.

### Daily conversation scan

`"Go through my RingCentral conversations from May 4 …"` or
`"Review today's Twilio messages and therapist-client chats …"` makes the agent read
the mock conversations, analyze **only client-authored messages**, and return a list
of findings (source, client, therapist if mentioned, intent, the message snippet, and
a recommended action). **Nothing is scheduled from a scan** — each actionable finding
becomes a Slack approval request for the admin.

### It never takes over client conversations

The agent only ever responds to the admin and posts to the internal Slack channel.
There is no code path that sends a message to a client or connects to RingCentral /
Twilio / the therapist chat as a participant. The composer note in the UI states this
explicitly.

---

## Demo scenarios (chips in the UI, or `npm test`)

| # | Try | Expected |
|---|-----|----------|
| 1 | Schedule John Smith with Carol next Tuesday at 2 PM | **Scheduled** + Slack notification |
| 2 | Schedule John Smith with Carol next Tuesday at 10 AM | **Approval** — blocked slot, alternatives |
| 2 | Schedule Robert Johnson with Carol next Tuesday at 3 PM | **Approval** — not assigned + conflict |
| 3 | Schedule John with David next Tuesday at 11 AM | **Approval** — ambiguous client and therapist |
| 4 | Emily Chen wants to confirm her session with Carol on Tuesday at 3 PM | **No action** — duplicate recognized |
| 5 | Maria Garcia wants to reschedule … to Thursday at 11 AM | **Approval** — never auto-changes |
| 6 | Go through my RingCentral conversations from May 4 … | **List** of findings, nothing booked |

---

## Assumptions & what I'd improve

- **Single timezone.** All times are treated as naive America/New_York wall-clock and
  the runtime is pinned to UTC for stable arithmetic (`src/config.ts`). A real system
  needs per-user timezones and DST-correct conversion.
- **Fixed 60-minute sessions**; a real system would read session length per client.
- **In-memory state**; swap `src/store/dataStore.ts` for a database and a real
  calendar service. The rest of the code depends only on the store's interface.
- **Name resolution** is roster-based (full name > last name > first name). Production
  would resolve by phone number / account ID from the channel metadata, which removes
  most ambiguity.
- **NLU**: rules by default, optional Claude. A production build would use the LLM for
  understanding but keep the deterministic gates as the source of truth for any action
  — the model proposes, the gates dispose.

See `ARCHITECTURE.md` for the data flow and how to wire in real integrations.
