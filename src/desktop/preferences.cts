import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { DEFAULT_PERSONALITY, type LiveConfig } from './live-config.cjs';
import { appearances, motions, personalities, PERSONALITY_LIMIT, qualities, voices, type Preferences } from './preference-types.js';

const microphone = z.strictObject({ id: z.string().min(1).max(128), label: z.string().min(1).max(200) });
export const preferencePatch = z.strictObject({
  appearance: z.enum(appearances),
  motion: z.enum(motions),
  quality: z.enum(qualities),
  voice: z.enum(voices),
  personality: z.enum(personalities),
  instructions: z.string().max(PERSONALITY_LIMIT),
  microphone: microphone.nullable(),
  captions: z.boolean(),
  companionPinned: z.boolean(),
  companionExpanded: z.boolean(),
}).partial();
const fileSchema = z.strictObject({ version: z.literal(1), preferences: z.unknown() });
const metric = z.number().finite().nonnegative();
export const panelStatus = z.strictObject({
  microphones: z.array(microphone).max(32),
  diagnostic: z.strictObject({
    playbackLatencyMs: metric.optional(),
    queuedMs: metric, peakQueuedMs: metric, peakReservedBytes: metric, reservedBytes: metric,
    underruns: metric, longestGapMs: metric, queuedUnderruns: metric, lateAudioUnderruns: metric,
    droppedChunks: metric, droppedMicFrames: metric, overflowTurns: metric, manualInterruptions: metric,
  }).optional(),
  visual: z.strictObject({
    backend: z.enum(['canvas', 'webgl', 'unavailable']),
    tier: z.number().int().min(0).max(2),
    motion: z.enum(['active', 'reduced', 'dormant', 'hidden']),
  }).optional(),
});

export function defaultPreferences(config: LiveConfig): Preferences {
  const custom = config.personality !== DEFAULT_PERSONALITY && Boolean(config.personality);
  return {
    appearance: 'aura', motion: 'system', quality: 'auto',
    voice: voices.find(voice => voice === config.voice) ?? 'Charon',
    personality: custom ? 'custom' : 'jarvis', instructions: custom ? config.personality : '',
    microphone: null, captions: config.captions !== false, companionPinned: false, companionExpanded: false,
  };
}

export function personalityInstruction(preferences: Preferences): string {
  switch (preferences.personality) {
    case 'concise': return 'You are Jarvis. Answer directly and briefly. Finish requested lists and explanations.';
    case 'conversational': return 'You are Jarvis, a warm and conversational assistant. Use natural spoken phrasing and finish requested lists and explanations.';
    case 'custom': return preferences.instructions.trim() || DEFAULT_PERSONALITY;
    case 'jarvis': return DEFAULT_PERSONALITY;
  }
}

export class PreferenceStore {
  private overrides: Partial<Preferences> = {};
  private lastKnownGood?: Partial<Preferences>;
  private readonly backup: string;
  private pending = Promise.resolve();
  warning = false;

  constructor(private readonly file: string, private readonly defaults: Preferences) {
    this.backup = file + '.bak';
  }

  get current(): Preferences { return { ...this.defaults, ...this.overrides }; }

  async load() {
    this.overrides = {};
    this.lastKnownGood = undefined;
    this.warning = false;
    let primaryMissing = false;
    try {
      const { preferences } = fileSchema.parse(JSON.parse(await readFile(this.file, 'utf8')));
      const parsed = preferencePatch.safeParse(preferences);
      if (parsed.success) {
        this.overrides = this.lastKnownGood = parsed.data;
        try { await this.readBackup(); }
        catch {
          try { await this.write(this.backup, parsed.data); }
          catch { this.warning = true; }
        }
        return;
      }
      // Retain valid fields as a fallback if there is no usable backup.
      if (typeof preferences === 'object' && preferences !== null && !Array.isArray(preferences)) {
        for (const [key, value] of Object.entries(preferences)) {
          const field = preferencePatch.safeParse({ [key]: value });
          if (field.success) Object.assign(this.overrides, field.data);
        }
      }
      this.warning = true;
    } catch (error) {
      primaryMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      this.warning = !primaryMissing;
    }
    try {
      this.overrides = this.lastKnownGood = await this.readBackup();
      this.warning = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warning = true;
    }
  }

  private async readBackup() {
    const { preferences } = fileSchema.parse(JSON.parse(await readFile(this.backup, 'utf8')));
    return preferencePatch.parse(preferences);
  }

  private async write(file: string, preferences: Partial<Preferences>) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, preferences }) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, file);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }

  save(patch: Partial<Preferences> | null): Promise<void> {
    const operation = this.pending.then(async () => {
      const preferences = patch === null ? {} : { ...this.overrides, ...patch };
      if (patch !== null && !this.warning && JSON.stringify(preferences) === JSON.stringify(this.overrides)) return;
      try {
        // Keep the preceding validated snapshot before committing the new primary.
        await this.write(this.backup, this.lastKnownGood ?? {});
        await this.write(this.file, preferences);
      } catch {
        throw new Error('Could not save preferences.');
      }
      this.overrides = this.lastKnownGood = preferences;
      this.warning = false;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}
