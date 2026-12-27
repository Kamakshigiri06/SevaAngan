import { GoogleGenAI } from '@google/genai';

let sharedAi: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAi;
}

export interface ParsedAiEntry {
  weights: Array<{ id: string; kg: number; cm: number | null }>;
  present_default: 'present' | 'absent' | null;
  absent: string[];
  present: string[];
}

export interface ChildPromptInfo {
  id: string;
  nameHi: string;
  nameEn: string;
  sex: 'M' | 'F';
  ageMonths: number;
  lastWeightKg: number | null;
  lastWeightDate: string | null;
  status: string;
  absentLast5: number;
  visitedLast7: boolean;
}

async function callAnthropic(system: string, user: string): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not configured on the server.');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
      max_tokens: 512,
      system,
      messages: [{ role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Anthropic API error ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
  return (data.content || [])
    .filter((c) => c.type === 'text' && c.text)
    .map((c) => c.text)
    .join('\n')
    .trim();
}

export function getAiProviderName(): 'gemini' | 'anthropic' | 'none' {
  const preferred = (process.env.AI_PROVIDER || 'gemini').toLowerCase();
  if (preferred === 'anthropic' && process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  return 'none';
}

export async function parseEntryWithAI(
  text: string,
  children: Array<{ id: string; nameHi: string; nameEn: string }>
): Promise<{ result: ParsedAiEntry; provider: string }> {
  const provider = getAiProviderName();
  if (provider === 'none') {
    throw new Error('No AI provider key configured on server. Simple rules still work offline.');
  }

  const list = children.map((c) => `${c.id}: ${c.nameEn} / ${c.nameHi}`).join('\n');
  const system =
    'You help an Anganwadi worker in India convert a short Hindi, English, or mixed voice/text note into structured JSON. Use ONLY child ids from the provided list. Never invent values not present in the message.';
  const prompt = `Children (id: English / Hindi):\n${list}\n\nMessage:\n"""${text}"""\n\nReturn ONLY JSON matching:\n{"weights":[{"id":"<child-id>","kg":13.0,"cm":null}],"present_default":null,"absent":[],"present":[]}\nRules: weights.kg is body weight in kg (spoken words like "तेरह पॉइंट पाँच" -> 13.5). If the message says rest/everyone present or absent, set present_default to "present" or "absent", otherwise null.`;

  const validIds = new Set(children.map((c) => c.id));

  let rawJson = '';
  if (provider === 'anthropic') {
    rawJson = await callAnthropic(system, prompt);
    const start = rawJson.indexOf('{');
    const end = rawJson.lastIndexOf('}');
    if (start >= 0 && end > start) rawJson = rawJson.slice(start, end + 1);
  } else {
    const ai = getGeminiClient()!;
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: system,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            weights: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  kg: { type: 'number' },
                  cm: { type: ['number', 'null'] },
                },
                required: ['id', 'kg'],
              },
            },
            present_default: { type: ['string', 'null'] },
            absent: { type: 'array', items: { type: 'string' } },
            present: { type: 'array', items: { type: 'string' } },
          },
          required: ['weights', 'present_default', 'absent', 'present'],
        },
      },
    });
    rawJson = (interaction.output_text || '').trim();
  }

  const parsed = JSON.parse(rawJson) as Partial<ParsedAiEntry>;
  const safe: ParsedAiEntry = {
    weights: (Array.isArray(parsed.weights) ? parsed.weights : [])
      .filter((w) => w && validIds.has(String(w.id)) && typeof w.kg === 'number' && !Number.isNaN(w.kg))
      .map((w) => ({
        id: String(w.id),
        kg: Math.round(w.kg * 10) / 10,
        cm: typeof w.cm === 'number' && !Number.isNaN(w.cm) ? w.cm : null,
      })),
    present_default:
      parsed.present_default === 'present' || parsed.present_default === 'absent'
        ? parsed.present_default
        : null,
    absent: (Array.isArray(parsed.absent) ? parsed.absent : []).map(String).filter((id) => validIds.has(id)),
    present: (Array.isArray(parsed.present) ? parsed.present : []).map(String).filter((id) => validIds.has(id)),
  };

  return { result: safe, provider };
}

export async function askAssistantWithAI(
  question: string,
  children: ChildPromptInfo[],
  lang: 'hi' | 'en'
): Promise<{ answer: string; provider: string }> {
  const provider = getAiProviderName();
  if (provider === 'none') {
    throw new Error('AI assistant is not configured on the server.');
  }

  const lines = children
    .map(
      (c) =>
        `${c.nameEn} (${c.nameHi}), ${c.sex === 'M' ? 'boy' : 'girl'}, ${c.ageMonths} months, last weight: ${
          c.lastWeightKg !== null ? `${c.lastWeightKg.toFixed(1)} kg on ${c.lastWeightDate}` : 'not weighed'
        }, status: ${c.status}, absent ${c.absentLast5} of last 5 days, home visit in last 7 days: ${
          c.visitedLast7 ? 'yes' : 'no'
        }`
    )
    .join('\n');

  const system = [
    'You are SevaAngan Assistant for Anganwadi workers in India who may have limited schooling.',
    'Answer in the language of the question (if Hindi, write Hindi in Devanagari; if English, simple English).',
    'Keep the answer to short, calm, practical sentences — at most 7 lines.',
    'Use ONLY the centre data provided below for facts about children. NEVER invent numbers or names.',
    'NEVER diagnose diseases and NEVER give medicine doses.',
    'Give practical Anganwadi-level steps (feeding, take-home ration, handwashing, clean water, re-weighing, home visit).',
    'For any severely underweight child, illness, persistent weight drop, or unclear situation, ALWAYS advise informing the Supervisor or ANM and referring to the health centre.',
  ].join(' ');

  const prompt = `Centre data today (preferred UI language: ${lang}):\n${lines || 'No children registered yet.'}\n\nQuestion: ${question}`;

  if (provider === 'anthropic') {
    const answer = await callAnthropic(system, prompt);
    return { answer, provider: 'anthropic' };
  }

  const ai = getGeminiClient()!;
  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: system,
    input: prompt,
    store: false,
  });

  return { answer: (interaction.output_text || '').trim(), provider: 'gemini' };
}
