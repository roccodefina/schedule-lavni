// ---------------------------------------------------------------------------
// Express server. Serves the chat UI and exposes the agent API.
// ---------------------------------------------------------------------------

import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CONFIG } from './config.js';
import { processMessage } from './agent/agent.js';
import { store } from './store/dataStore.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, '..', 'public')));

app.post('/api/message', async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text) return res.status(400).json({ error: 'Missing "text".' });
  try {
    const result = await processMessage(text);
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Agent error', detail: String(err) });
  }
});

app.get('/api/state', (_req, res) => {
  res.json({
    now: CONFIG.mockNow,
    llm: Boolean(CONFIG.anthropicApiKey),
    clients: store.clients,
    therapists: store.therapists,
    appointments: store.listAppointments(),
    blockedSlots: store.blockedSlots,
    approvals: store.listApprovals(),
    audit: store.getAudit(),
  });
});

app.listen(CONFIG.port, () => {
  console.log(`\nLavni Scheduling Assistant running at http://localhost:${CONFIG.port}`);
  console.log(`Mock "now": ${CONFIG.mockNow} (America/New_York)`);
  console.log(`NLU engine: ${CONFIG.anthropicApiKey ? 'LLM (Claude) with rules fallback' : 'deterministic rules'}\n`);
});
