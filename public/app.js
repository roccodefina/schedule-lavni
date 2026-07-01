// ---------------------------------------------------------------------------
// Lavni Scheduling Assistant — front-end logic (vanilla JS).
// Renders the conversation, the agent's decision + safety-gate ladder,
// mock Slack cards, scan findings, and the live world-state panel.
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const thread = $('thread');

const SCENARIOS = [
  { label: 'Clear request', text: 'Schedule John Smith with Carol next Tuesday at 2 PM' },
  { label: 'Blocked slot', text: 'Schedule John Smith with Carol next Tuesday at 10 AM' },
  { label: 'Therapist conflict', text: 'Schedule Robert Johnson with Carol next Tuesday at 3 PM' },
  { label: 'Ambiguous', text: 'Schedule John with David next Tuesday at 11 AM' },
  { label: 'Duplicate', text: 'Emily Chen wants to confirm her session with Carol on Tuesday at 3 PM' },
  { label: 'Reschedule', text: 'Maria Garcia wants to reschedule her session with David Lee to Thursday at 11 AM' },
  { label: 'Daily scan', text: 'Go through my RingCentral conversations from May 4 and find anyone who needs an appointment' },
];

const DECISION_LABEL = {
  scheduled: 'Scheduled',
  needs_approval: 'Needs admin approval',
  no_action: 'No action taken',
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function node(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function scrollDown() { thread.scrollTop = thread.scrollHeight; }

// --- Rendering --------------------------------------------------------------

function addUser(text) {
  thread.appendChild(node(`<div class="msg user"><div class="bubble">${esc(text)}</div></div>`));
  scrollDown();
}

function gateIcon(status) {
  return status === 'pass' ? '✓' : status === 'fail' ? '✕' : '–';
}

function renderGates(gates) {
  if (!gates || !gates.length) return '';
  const rows = gates.map((g) => `
    <div class="gate ${g.status}">
      <div class="ic">${gateIcon(g.status)}</div>
      <div class="label">${esc(g.label)}</div>
      <div class="detail">${esc(g.detail)}</div>
    </div>`).join('');
  return `<div class="gates"><div class="gates-h">Safety gates</div>${rows}</div>`;
}

function renderSlack(slack) {
  if (!slack || !slack.length) return '';
  return slack.map((m) => {
    const fields = m.fields.map((f) => `<span class="fl">${esc(f.label)}</span><span class="fv">${esc(f.value)}</span>`).join('');
    let alts = '';
    if (m.suggestedAlternatives && m.suggestedAlternatives.length) {
      const items = m.suggestedAlternatives.map((a, i) => `<span class="fl">Option ${i + 1}</span><span class="fv">${esc(a)}</span>`).join('');
      alts = `<div class="slack-alts"><div class="h">Suggested alternatives</div><div class="slack-fields">${items}</div></div>`;
    }
    let actions = '';
    if (m.kind === 'approval_request' && m.approvalId) {
      const opts = (m.suggestedAlternatives || []).map((_, i) =>
        `<button data-cmd="approve ${m.approvalId} option ${i + 1}">Approve option ${i + 1}</button>`).join('');
      const fallback = opts || `<button data-cmd="approve ${m.approvalId}">Approve as requested</button>`;
      actions = `<div class="slack-actions">${fallback}<button class="reject" data-cmd="reject ${m.approvalId}">Reject</button></div>`;
    }
    return `
      <div class="slack ${m.kind}">
        <div class="slack-h"><span class="channel">${esc(m.channel)}</span><span class="title">${esc(m.title)}</span></div>
        <div class="slack-fields">${fields}</div>
        ${m.snippet ? `<div class="slack-alts"><div class="h">Message</div><div class="fv" style="font-family:inherit;font-style:italic">“${esc(m.snippet)}”</div></div>` : ''}
        ${alts}
        ${actions}
      </div>`;
  }).join('');
}

function renderFindings(findings) {
  if (!findings || !findings.length) return '';
  const items = findings.map((f) => `
    <div class="finding">
      <div class="top">
        <span class="pill ${f.intent}">${esc(f.intent)}</span>
        <span class="src">${esc(f.source)} · ${esc(f.conversationId)}</span>
      </div>
      <div class="who">${esc(f.clientName || 'Unknown client')}${f.therapistName ? ' → ' + esc(f.therapistName) : ''}${f.whenPhrase ? ' · ' + esc(f.whenPhrase) : ''}</div>
      <div class="snip">“${esc(f.snippet)}”</div>
      <div class="rec">${esc(f.recommendedAction)}</div>
    </div>`).join('');
  return `<div class="findings">${items}</div>`;
}

function addAgent(result) {
  const dec = result.decision;
  const expl = (result.explanation || []).map((line) =>
    `<li${/appr_|approve |reject /.test(line) ? ' class="mono"' : ''}>${esc(line)}</li>`).join('');

  const card = node(`
    <div class="msg agent">
      <div class="agent-card">
        <div class="decision ${dec}"><span class="dot"></span>${esc(result.headline)} · ${esc(DECISION_LABEL[dec] || dec)}</div>
        <div class="agent-body">
          ${expl ? `<ul class="explanation">${expl}</ul>` : ''}
          ${renderFindings(result.scanFindings)}
          ${renderGates(result.gates)}
          ${renderSlack(result.slack)}
        </div>
      </div>
    </div>`);

  card.querySelectorAll('.slack-actions button').forEach((b) => {
    b.addEventListener('click', () => send(b.getAttribute('data-cmd')));
  });

  thread.appendChild(card);
  scrollDown();
}

// --- Networking -------------------------------------------------------------

async function send(text) {
  const clean = (text || '').trim();
  if (!clean) return;
  addUser(clean);
  $('input').value = '';
  autosize();
  setBusy(true);
  try {
    const res = await fetch('/api/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: clean }),
    });
    const data = await res.json();
    if (data.error) {
      addAgent({ decision: 'no_action', headline: 'Error', explanation: [data.error] });
    } else {
      addAgent(data);
    }
    await refreshState();
  } catch (e) {
    addAgent({ decision: 'no_action', headline: 'Connection error', explanation: [String(e)] });
  } finally {
    setBusy(false);
  }
}

async function refreshState() {
  try {
    const res = await fetch('/api/state');
    const s = await res.json();
    $('mockNow').textContent = new Date(s.now).toLocaleString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    $('engine').textContent = s.llm ? 'Claude + rules' : 'rules';
    renderPanel(s);
  } catch { /* ignore */ }
}

function fmt(iso) {
  const d = new Date(iso.replace(' ', 'T'));
  return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function renderPanel(s) {
  const byId = (arr, key) => Object.fromEntries(arr.map((x) => [x[key], x]));
  const clients = byId(s.clients, 'clientId');
  const therapists = byId(s.therapists, 'therapistId');
  const cn = (id) => clients[id] ? `${clients[id].firstName} ${clients[id].lastName}` : id;
  const tn = (id) => therapists[id] ? `${therapists[id].firstName} ${therapists[id].lastName}` : id;

  const appts = [...s.appointments].sort((a, b) => a.start.localeCompare(b.start));
  $('appointments').innerHTML = appts.length ? appts.map((a) => `
    <div class="row"><div class="r1"><span class="name">${esc(cn(a.clientId))} · ${esc(tn(a.therapistId))}</span><span class="id">${esc(a.appointmentId)}</span></div>
    <div class="when">${esc(fmt(a.start))}</div></div>`).join('') : '<div class="empty">No appointments yet.</div>';

  $('approvals').innerHTML = s.approvals.length ? s.approvals.map((p) => `
    <div class="row approval"><div class="r1"><span class="name">${esc(p.clientId ? cn(p.clientId) : 'Unresolved')}</span><span class="id">${esc(p.approvalId)}</span></div>
    <div class="when">${esc(p.requestedStartLocal ? fmt(p.requestedStartLocal) : p.intent)}</div></div>`).join('') : '<div class="empty">None pending.</div>';

  $('roster').innerHTML = s.therapists.map((t) => {
    const days = Object.keys(t.workingHours).join(', ');
    return `<div class="row"><div class="r1"><span class="name">${esc(t.firstName)} ${esc(t.lastName)}</span><span class="id">${esc(t.therapistId)}</span></div>
    <div class="meta">${esc(days)}</div></div>`;
  }).join('');

  const audit = [...s.audit].reverse().slice(0, 8);
  $('audit').innerHTML = audit.length ? audit.map((a) => `
    <div class="row"><span class="act">${esc(a.action)}</span><div class="det">${esc(a.detail)}</div></div>`).join('') : '<div class="empty">No activity yet.</div>';
}

// --- Composer plumbing ------------------------------------------------------

function setBusy(b) { $('send').disabled = b; }
function autosize() {
  const i = $('input');
  i.style.height = 'auto';
  i.style.height = Math.min(i.scrollHeight, 140) + 'px';
}

function initChips() {
  $('chips').innerHTML = '';
  SCENARIOS.forEach((s) => {
    const c = node(`<button class="chip">${esc(s.label)}</button>`);
    c.addEventListener('click', () => { $('input').value = s.text; autosize(); $('input').focus(); });
    $('chips').appendChild(c);
  });
}

$('send').addEventListener('click', () => send($('input').value));
$('input').addEventListener('input', autosize);
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('input').value); }
});

initChips();
refreshState();
addAgent({
  decision: 'no_action',
  headline: 'Ready',
  explanation: [
    'I schedule for the Lavni admin team. I resolve clients and therapists, check availability and conflicts, prevent duplicates, and ask for approval whenever anything is unclear or risky.',
    'Tap a scenario chip below or type a request to begin.',
  ],
});
