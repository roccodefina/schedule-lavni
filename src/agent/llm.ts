// ---------------------------------------------------------------------------
// Optional LLM layer. If ANTHROPIC_API_KEY is set, we ask Claude to extract
// scheduling intent + entities as strict JSON. Any failure returns null and
// the caller falls back to the deterministic rule-based parser, so the app
// always works with no key configured.
// ---------------------------------------------------------------------------

import { CONFIG } from '../config.js';
import type { ExtractedDetails, Intent } from '../types.js';

const SYSTEM = `You extract scheduling intent from a message written by a Lavni admin or found in a client communication.
Return ONLY a JSON object, no prose, no markdown fences, with this exact shape:
{"intent":"schedule|reschedule|confirm|cancel|needs_review|none","clientName":string|null,"therapistName":string|null,"whenPhrase":string|null,"confidence":number}
- intent: the scheduling action implied.
- clientName / therapistName: names as written, or null if not present.
- whenPhrase: the natural-language date/time phrase exactly as written (e.g. "next Tuesday at 2 PM"), or null.
- confidence: 0..1.`;

export async function extractWithLLM(text: string): Promise<ExtractedDetails | null> {
  if (!CONFIG.anthropicApiKey) return null;
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: CONFIG.anthropicApiKey });
    const res = await client.messages.create({
      model: CONFIG.anthropicModel,
      max_tokens: 400,
      system: SYSTEM,
      messages: [{ role: 'user', content: `Reference "now" is ${CONFIG.mockNow} (America/New_York).\nMessage:\n"""${text}"""` }],
    });
    const raw = res.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .replace(/```json|```/g, '')
      .trim();
    const parsed = JSON.parse(raw) as {
      intent: Intent; clientName: string | null; therapistName: string | null;
      whenPhrase: string | null; confidence: number;
    };
    return {
      intent: parsed.intent,
      clientName: parsed.clientName ?? undefined,
      therapistName: parsed.therapistName ?? undefined,
      whenPhrase: parsed.whenPhrase ?? undefined,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.6,
      engine: 'llm',
    };
  } catch {
    return null; // fall back to rules
  }
}
