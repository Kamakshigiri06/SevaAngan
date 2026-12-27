import { GoogleGenAI } from '@google/genai';

// Dedicated module-scope clients for Gemini STT (v1beta) and translation (Interactions API)
let audioAiClient: GoogleGenAI | null = null;
let translateAiClient: GoogleGenAI | null = null;

function getAudioAi(): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!audioAiClient) {
    audioAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return audioAiClient;
}

function getTranslateAi(): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!translateAiClient) {
    translateAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return translateAiClient;
}

export interface VoiceStatus {
  provider: 'gemini' | 'none';
  geminiConfigured: boolean;
  mode: 'gemini-translate' | 'keyboard-only';
  models: {
    transcribe: string;
    translate: string;
  };
}

export async function getVoiceStatus(): Promise<VoiceStatus> {
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);
  return {
    provider: geminiConfigured ? 'gemini' : 'none',
    geminiConfigured,
    mode: geminiConfigured ? 'gemini-translate' : 'keyboard-only',
    models: {
      transcribe: 'gemini-3.5-transcribe',
      translate: 'gemini-helium',
    },
  };
}

export interface TranscriptionResult {
  text: string;
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
  targetLang: 'hi' | 'en';
  translated: boolean;
  provider: 'gemini-translate' | 'gemini-3.5-transcribe';
  model: string;
  offlineCapable: boolean;
  lang: string;
}

async function translateTranscriptWithGemini(
  originalText: string,
  targetLang: 'hi' | 'en'
): Promise<{ detectedLanguage: string; translatedText: string }> {
  const ai = getTranslateAi();
  if (!ai || !originalText.trim()) {
    return { detectedLanguage: 'Unknown', translatedText: originalText.trim() };
  }

  const targetName = targetLang === 'hi' ? 'simple, clear Hindi (Devanagari script)' : 'simple, clear English';
  const prompt = [
    `You are translating a short voice input from an Anganwadi worker in India.`,
    `Target language: ${targetName}.`,
    `Rules:`,
    `- Detect the spoken language (e.g., Hindi, English, Hinglish, Marathi, Tamil, Telugu, Bengali, Gujarati, Punjabi, etc.).`,
    `- Translate the meaning accurately into ${targetName}.`,
    `- Keep child names, weights (kg, grams), heights (cm), numbers, and dates accurate.`,
    `- Keep attendance words clear ("present"/"absent" in English, "उपस्थित"/"अनुपस्थित" in Hindi).`,
    `- If the input is already completely in the target language, keep it clean and natural.`,
    `- Do not add commentary or extra explanations.`,
    `Input transcript: "${originalText.replace(/"/g, '\\"')}"`,
  ].join('\n');

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    generation_config: { thinking_level: 'minimal' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          detectedLanguage: {
            type: 'string',
            description: 'Short name of the detected spoken language, e.g. Hindi, English, Hinglish, Marathi.',
          },
          translatedText: {
            type: 'string',
            description: 'Clean translated text in the requested target language.',
          },
        },
        required: ['detectedLanguage', 'translatedText'],
      },
    },
    store: false,
  });

  const rawJson = (interaction.output_text || '').trim();
  if (!rawJson) {
    return { detectedLanguage: 'Unknown', translatedText: originalText.trim() };
  }
  const parsed = JSON.parse(rawJson) as { detectedLanguage?: string; translatedText?: string };
  return {
    detectedLanguage: (parsed.detectedLanguage || 'Unknown').trim(),
    translatedText: (parsed.translatedText || originalText).trim(),
  };
}

export async function transcribeAudioClip(params: {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  lang: 'hi' | 'en';
  targetLang?: 'hi' | 'en';
  translate?: boolean;
}): Promise<TranscriptionResult> {
  const targetLang: 'hi' | 'en' =
    params.targetLang === 'en' || params.targetLang === 'hi' ? params.targetLang : params.lang;
  const shouldTranslate = params.translate !== false;

  const audioAi = getAudioAi();
  if (!audioAi) {
    throw new Error(
      'Speech-to-text is not configured. Check your Gemini API key in Settings > Secrets, or use your phone keyboard mic.'
    );
  }

  const safeMime = /^audio\/(webm|wav|mp3|mpeg|ogg|mp4|m4a|flac)/i.test(params.mimeType)
    ? params.mimeType.split(';')[0]
    : 'audio/webm';

  const transcribePrompt =
    'Transcribe this spoken Anganwadi worker audio clip verbatim in its original spoken language and script (preserve names, numbers, weights in kg/grams, heights in cm, and attendance words). Output only the transcript text.';

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: params.buffer.toString('base64'),
        mime_type: safeMime,
      },
      {
        type: 'text',
        text: transcribePrompt,
      },
    ],
    store: false,
  });

  const originalText = (interaction.output_text || '').trim();
  if (!originalText) {
    return {
      text: '',
      originalText: '',
      translatedText: '',
      detectedLanguage: 'Unknown',
      targetLang,
      translated: false,
      provider: shouldTranslate ? 'gemini-translate' : 'gemini-3.5-transcribe',
      model: shouldTranslate ? 'gemini-3.5-transcribe + gemini-helium' : 'gemini-3.5-transcribe',
      offlineCapable: false,
      lang: targetLang,
    };
  }

  if (!shouldTranslate) {
    return {
      text: originalText,
      originalText,
      translatedText: originalText,
      detectedLanguage: 'Original',
      targetLang,
      translated: false,
      provider: 'gemini-3.5-transcribe',
      model: 'gemini-3.5-transcribe',
      offlineCapable: false,
      lang: targetLang,
    };
  }

  const tx = await translateTranscriptWithGemini(originalText, targetLang);
  const didTranslate = tx.translatedText.toLowerCase() !== originalText.toLowerCase();

  return {
    text: tx.translatedText,
    originalText,
    translatedText: tx.translatedText,
    detectedLanguage: tx.detectedLanguage,
    targetLang,
    translated: didTranslate,
    provider: 'gemini-translate',
    model: 'gemini-3.5-transcribe + gemini-helium',
    offlineCapable: false,
    lang: targetLang,
  };
}
