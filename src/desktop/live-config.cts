import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';
import { PERSONALITY_LIMIT, voices } from './preference-types.js';

export const LIVE_VOICES = voices;
export const DEFAULT_PERSONALITY = 'You are Jarvis, a composed, articulate assistant with dry, understated wit. When speaking English, use a measured British accent. Be concise by default and finish requested lists and explanations.';

export interface LiveConfig {
  model: string;
  key: string;
  voice?: string;
  personality: string;
  captions?: boolean;
}

export function readLiveConfig(): LiveConfig {
  let file: Record<string, string> = {};
  try {
    file = parse(readFileSync(process.env.JARVIS_DESKTOP_ENV_FILE || '.env'));
  } catch {
    // The app can still open when the local configuration file is missing.
  }
  const configured = (process.env.GEMINI_LIVE_MODEL || file.GEMINI_LIVE_MODEL || 'gemini-3.8-live').trim();
  const model = /^gemini-[a-z0-9.-]{1,100}$/.test(configured) ? configured : '';
  const key = (process.env.GEMINI_LIVE_API_KEY || file.GEMINI_LIVE_API_KEY
    || file.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();
  const requestedVoice = (process.env.GEMINI_LIVE_VOICE || file.GEMINI_LIVE_VOICE || 'Charon').trim().toLowerCase();
  const voice = LIVE_VOICES.find((name) => name.toLowerCase() === requestedVoice);
  const personality = (process.env.JARVIS_VOICE_PERSONALITY || file.JARVIS_VOICE_PERSONALITY || '').trim().slice(0, PERSONALITY_LIMIT)
    || DEFAULT_PERSONALITY;
  const captions = (process.env.JARVIS_LIVE_CAPTIONS ?? file.JARVIS_LIVE_CAPTIONS)?.trim() !== '0';
  return { model, captions, key: key === 'your_gemini_api_key_here' ? '' : key, voice, personality };
}
