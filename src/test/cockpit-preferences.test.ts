import { mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultPreferences, panelStatus, personalityInstruction, preferencePatch, PreferenceStore } from '../desktop/preferences.cjs';

const defaults = defaultPreferences({
  model: 'gemini-fixture', key: 'fixture-key', voice: 'Kore', captions: false, personality: 'Environment instructions.',
});

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

function failReplacement(file: string) {
  const original = vi.mocked(rename).getMockImplementation()!;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === file) {
      vi.mocked(rename).mockImplementation(original);
      throw new Error('Fixture replacement failure');
    }
    await original(from, to);
  });
}

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'jarvis-preferences-test-'));
  const file = path.join(directory, 'preferences.json');
  return { file, store: new PreferenceStore(file, defaults) };
}

describe('Cockpit preferences', () => {
  it('rejects a stale writer after another loaded store commits', async () => {
    const { file, store } = await fixture();
    const competitor = new PreferenceStore(file, defaults);
    await Promise.all([store.load(), competitor.load()]);
    await store.save({ appearance: 'eclipse' });
    await expect(competitor.save({ voice: 'Aoede' })).rejects.toThrow('changed on disk');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.current).toEqual({ ...defaults, appearance: 'eclipse' });
  });

  it('allows only one writer to commit when both loaded the same generation', async () => {
    const { file, store } = await fixture();
    const competitor = new PreferenceStore(file, defaults);
    await Promise.all([store.load(), competitor.load()]);
    const results = await Promise.allSettled([
      store.save({ appearance: 'eclipse' }),
      competitor.save({ voice: 'Aoede' }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.current).toEqual(results[0].status === 'fulfilled'
      ? { ...defaults, appearance: 'eclipse' } : { ...defaults, voice: 'Aoede' });
  });

  it('recovers the only successful save after primary corruption', async () => {
    const { file, store } = await fixture();
    await store.load();
    await store.save({ appearance: 'eclipse' });
    await writeFile(file, '{incomplete');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.current.appearance).toBe('eclipse');
  });

  it.each(['corrupt', 'missing'])('recovers defaults after Reset when the primary is %s', async condition => {
    const { file, store } = await fixture();
    await store.load();
    await store.save({
      personality: 'custom',
      instructions: 'Discarded fixture instructions.',
      microphone: { id: 'old-input', label: 'Old input' },
    });
    await store.save(null);
    if (condition === 'missing') await rename(file, file + '.before-test');
    else await writeFile(file, '{incomplete');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.current).toEqual(defaults);
  });

  it('rejects explicitly undefined preference values and accepts omitted fields', () => {
    expect(preferencePatch.safeParse({ appearance: 'eclipse', voice: undefined }).success).toBe(false);
    expect(preferencePatch.parse({ appearance: 'eclipse' })).toEqual({ appearance: 'eclipse' });
  });

  it('uses environment defaults and restores only explicit choices on restart', async () => {
    const { file, store } = await fixture();
    await store.load();
    expect(store.warning).toBe(false);
    expect(store.current).toEqual(expect.objectContaining({ voice: 'Kore', appearance: 'aura', captions: false }));
    expect(personalityInstruction(store.current)).toBe('Environment instructions.');
    await Promise.all([
      store.save({ appearance: 'eclipse', motion: 'enabled' }),
      store.save({ microphone: { id: 'headset-1', label: 'Headset' }, companionPinned: true }),
      store.save({ voice: 'Aoede', personality: 'concise', captions: true }),
    ]);
    const reopened = new PreferenceStore(file, { ...defaults, quality: 'low' });
    await reopened.load();
    expect(reopened.current).toEqual(expect.objectContaining({
      appearance: 'eclipse', motion: 'enabled', quality: 'low', voice: 'Aoede', captions: true, companionPinned: true,
      microphone: { id: 'headset-1', label: 'Headset' },
    }));
    expect(personalityInstruction(reopened.current)).toContain('directly and briefly');
    const saved = await readFile(file, 'utf8');
    expect(saved).not.toContain('fixture-key');
    expect(saved).not.toContain('Environment instructions.');
    await reopened.save(null);
    expect(reopened.current).toEqual({ ...defaults, quality: 'low' });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, preferences: {} });
  });

  it('recovers defaults from malformed files and retains valid fields in a partially invalid file', async () => {
    const { store, file } = await fixture();
    await writeFile(file, '{incomplete');
    await store.load();
    expect(store.warning).toBe(true);
    expect(store.current).toEqual(defaults);
    expect(await readFile(file, 'utf8')).toBe('{incomplete');
    await writeFile(file, JSON.stringify({
      version: 1, preferences: { voice: 'invalid', appearance: 'eclipse', unexpected: true },
    }));
    await store.load();
    expect(store.warning).toBe(true);
    expect(store.current).toEqual({ ...defaults, appearance: 'eclipse' });
  });

  it('preserves acknowledged state when the atomic replacement fails', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    failReplacement(file);
    await expect(store.save({ appearance: 'eclipse' })).rejects.toThrow('Could not save preferences');
    expect(store.current.appearance).toBe('phantom');
    await writeFile(file, '{incomplete');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.warning).toBe(true);
    expect(reopened.current.appearance).toBe('phantom');
    expect((await readdir(path.dirname(file))).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('keeps the previously valid backup and warns if mirroring the committed primary fails', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    const backup = await readFile(file + '.bak', 'utf8');
    failReplacement(file + '.bak');
    await store.save({ appearance: 'eclipse' });
    expect(store.warning).toBe(true);
    expect(store.current.appearance).toBe('eclipse');
    expect(await readFile(file + '.bak', 'utf8')).toBe(backup);
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.current.appearance).toBe('eclipse');
    expect(reopened.warning).toBe(false);
    expect(await readFile(file + '.bak', 'utf8')).toBe(await readFile(file, 'utf8'));
  });

  it('rejects Reset before replacing the primary if the backup cannot be replaced', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    const primary = await readFile(file, 'utf8');
    failReplacement(file + '.bak');
    await expect(store.save(null)).rejects.toThrow('Could not save preferences');
    expect(store.current.appearance).toBe('phantom');
    expect(await readFile(file, 'utf8')).toBe(primary);
    await store.save({ appearance: 'stark' });
    expect(store.current.appearance).toBe('stark');
  });

  it('preserves the sole valid backup if Reset cannot restore the primary first', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    await rename(file, file + '.before-test');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    const backup = await readFile(file + '.bak', 'utf8');
    failReplacement(file);
    await expect(reopened.save(null)).rejects.toThrow('Could not save preferences');
    expect(await readFile(file + '.bak', 'utf8')).toBe(backup);
    expect(reopened.current.appearance).toBe('phantom');
    await reopened.save(null);
    await reopened.save(null);
    await writeFile(file, '{incomplete');
    const recovered = new PreferenceStore(file, defaults);
    await recovered.load();
    expect(recovered.current).toEqual(defaults);
  });

  it('restores the backup if the final Reset primary replacement fails', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    failReplacement(file);
    await expect(store.save(null)).rejects.toThrow('Could not save preferences');
    expect(store.current.appearance).toBe('phantom');
    await writeFile(file, '{incomplete');
    const recovered = new PreferenceStore(file, defaults);
    await recovered.load();
    expect(recovered.current.appearance).toBe('phantom');
  });

  it.each(['malformed JSON', 'invalid fields', 'missing primary'])('recovers the latest validated backup after %s', async condition => {
    const { file, store } = await fixture();
    await writeFile(file, JSON.stringify({ version: 1, preferences: { appearance: 'phantom' } }));
    await store.load();
    expect(await readFile(file + '.bak', 'utf8')).toBe(await readFile(file, 'utf8') + '\n');
    await store.save({ appearance: 'eclipse' });
    if (condition === 'missing primary') await rename(file, file + '.before-test');
    else await writeFile(file, condition === 'malformed JSON' ? '{incomplete' : '{"version":1,"preferences":{"appearance":"eclipse","voice":"invalid"}}');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.warning).toBe(true);
    expect(reopened.current).toEqual({ ...defaults, appearance: 'eclipse' });
    await reopened.save({ motion: 'reduced' });
    expect(reopened.warning).toBe(false);
    expect(JSON.parse(await readFile(file, 'utf8')).preferences).toEqual({ appearance: 'eclipse', motion: 'reduced' });
  });

  it('uses defaults when neither copy is valid', async () => {
    const { file, store } = await fixture();
    await writeFile(file, '{incomplete');
    await writeFile(file + '.bak', '{"version":2,"preferences":{"appearance":"eclipse"}}');
    await store.load();
    expect(store.warning).toBe(true);
    expect(store.current).toEqual(defaults);
  });

  it('rejects unsupported modes, oversized text and unlisted IPC fields', () => {
    for (const patch of [{ quality: 'fallback' }, { instructions: 'x'.repeat(401) },
      { microphone: { id: '', label: 'Mic' } }, { key: 'credential' }, { companionPinned: 1 }]) {
      expect(preferencePatch.safeParse(patch).success).toBe(false);
    }
    expect(panelStatus.safeParse({ microphones: [], pcm: [0] }).success).toBe(false);
  });

  it('accepts microphone loss accounting in panel diagnostics and rejects invalid counts', () => {
    const diagnostic = { queuedMs: 0, peakQueuedMs: 0, peakReservedBytes: 0, reservedBytes: 0, underruns: 0, longestGapMs: 0,
      queuedUnderruns: 0, lateAudioUnderruns: 0, droppedChunks: 0, droppedMicFrames: 2, overflowTurns: 0, manualInterruptions: 0,
      capturedMicFrames: 40, sentMicFrames: 30, rejectedMicFrames: 1, suppressedMicFrames: 1, flushedMicFrames: 6, pendingMicFrames: 0 };
    expect(panelStatus.safeParse({ microphones: [], diagnostic }).success).toBe(true);
    expect(panelStatus.safeParse({ microphones: [], diagnostic: { ...diagnostic, rejectedMicFrames: -1 } }).success).toBe(false);
    expect(panelStatus.safeParse({ microphones: [], diagnostic: { ...diagnostic, pendingMicFrames: -1 } }).success).toBe(false);
    const { flushedMicFrames: _omitted, ...missing } = diagnostic;
    expect(panelStatus.safeParse({ microphones: [], diagnostic: missing }).success).toBe(false);
  });
});
