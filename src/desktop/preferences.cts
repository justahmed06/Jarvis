import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  actions: z.boolean(),
}).partial().refine(patch => Object.values(patch).every(value => value !== undefined), 'Omit fields that are unchanged');
const fileSchema = z.strictObject({ version: z.literal(1), preferences: z.unknown() });
const metric = z.number().finite().nonnegative();
export const panelStatus = z.strictObject({
  microphones: z.array(microphone).max(32),
  diagnostic: z.strictObject({
    playbackLatencyMs: metric.optional(),
    queuedMs: metric, peakQueuedMs: metric, peakReservedBytes: metric, reservedBytes: metric,
    underruns: metric, longestGapMs: metric, queuedUnderruns: metric, lateAudioUnderruns: metric,
    droppedChunks: metric, droppedMicFrames: metric, overflowTurns: metric, manualInterruptions: metric,
    capturedMicFrames: metric, sentMicFrames: metric, rejectedMicFrames: metric, suppressedMicFrames: metric, flushedMicFrames: metric,
    pendingMicFrames: metric,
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
    actions: false,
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

// null represents a missing file. An unreadable file must never be treated as empty.
type FileContents = string | null | undefined;
type Copies = { primary: FileContents; backup: FileContents };
const pendingWrites = new Map<string, Promise<void>>();

async function read(file: string): Promise<FileContents> {
  try { return await readFile(file, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined; }
}

function decode(contents: FileContents): unknown {
  if (typeof contents !== 'string') return;
  try { return fileSchema.parse(JSON.parse(contents)).preferences; }
  catch { return; }
}

export class PreferenceStore {
  private overrides: Partial<Preferences> = {};
  private readonly file: string;
  private readonly backup: string;
  private observed?: Copies;
  warning = false;

  constructor(file: string, private readonly defaults: Preferences) {
    this.file = path.resolve(file);
    this.backup = this.file + '.bak';
  }

  get current(): Preferences { return { ...this.defaults, ...this.overrides }; }

  private serialize(work: () => Promise<void>): Promise<void> {
    const operation = (pendingWrites.get(this.file) ?? Promise.resolve()).then(work);
    const settled = operation.catch(() => {});
    pendingWrites.set(this.file, settled);
    void settled.then(() => {
      if (pendingWrites.get(this.file) === settled) pendingWrites.delete(this.file);
    });
    return operation;
  }

  private async readCopies(): Promise<Copies> {
    const [primary, backup] = await Promise.all([read(this.file), read(this.backup)]);
    return { primary, backup };
  }

  load() { return this.serialize(async () => { await this.loadCopies(); }); }

  private async loadCopies() {
    const copies = this.observed = await this.readCopies();
    const primary = decode(copies.primary);
    const validated = preferencePatch.safeParse(primary);
    const backup = preferencePatch.safeParse(decode(copies.backup));
    this.warning = false;
    if (validated.success) {
      this.overrides = validated.data;
      if (!backup.success || JSON.stringify(backup.data) !== JSON.stringify(validated.data)) {
        try { copies.backup = await this.write(this.backup, validated.data); }
        catch { this.warning = true; }
      }
      return copies;
    }
    this.warning = copies.primary !== null || copies.backup !== null;
    this.overrides = backup.success ? backup.data : {};
    if (!backup.success && typeof primary === 'object' && primary !== null && !Array.isArray(primary)) {
      for (const [key, value] of Object.entries(primary)) {
        const field = preferencePatch.safeParse({ [key]: value });
        if (field.success) Object.assign(this.overrides, field.data);
      }
    }
    return copies;
  }

  private async write(file: string, preferences: Partial<Preferences>) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      const contents = JSON.stringify({ version: 1, preferences }) + '\n';
      await writeFile(temporary, contents, { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, file);
      return contents;
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }

  save(patch: Partial<Preferences> | null): Promise<void> {
    return this.serialize(async () => {
      const copies = this.observed ?? await this.loadCopies();
      const current = await this.readCopies();
      if (copies.primary !== current.primary || copies.backup !== current.backup) {
        throw new Error('Could not save preferences. Preferences changed on disk.');
      }
      if (copies.primary === undefined || copies.backup === undefined) throw new Error('Could not save preferences.');
      const preferences = patch === null ? {} : { ...this.overrides, ...patch };
      if (patch !== null && !this.warning && JSON.stringify(preferences) === JSON.stringify(this.overrides)) return;
      try {
        if (patch === null) await this.resetCopies(copies);
        else copies.primary = await this.write(this.file, preferences);
      } catch {
        throw new Error('Could not save preferences.');
      }
      this.overrides = preferences;
      this.warning = false;
      if (patch !== null) {
        // The primary has committed. Keep the existing backup if mirroring fails.
        try { copies.backup = await this.write(this.backup, preferences); }
        catch { this.warning = true; }
      }
    });
  }

  private async resetCopies(copies: Copies) {
    const backup = preferencePatch.safeParse(decode(copies.backup));
    // Put the recoverable generation in the primary before clearing the backup.
    if (backup.success && !preferencePatch.safeParse(decode(copies.primary)).success) {
      copies.primary = await this.write(this.file, backup.data);
    }
    copies.backup = await this.write(this.backup, {});
    try { copies.primary = await this.write(this.file, {}); }
    catch (error) {
      const primary = preferencePatch.safeParse(decode(copies.primary));
      if (primary.success) {
        try { copies.backup = await this.write(this.backup, primary.data); }
        catch { this.warning = true; }
      }
      throw error;
    }
  }
}
