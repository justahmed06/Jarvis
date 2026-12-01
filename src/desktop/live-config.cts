import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';

export function readLiveConfig() {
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
  return { model, key: key === 'your_gemini_api_key_here' ? '' : key };
}
