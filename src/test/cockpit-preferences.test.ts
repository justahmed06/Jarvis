import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultPreferences, panelStatus, personalityInstruction, preferencePatch, PreferenceStore } from '../desktop/preferences.cjs';

const defaults = defaultPreferences({
  model: 'gemini-fixture', key: 'fixture-key', voice: 'Kore', captions: false, personality: 'Environment instructions.',
});

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'jarvis-preferences-test-'));
  const file = path.join(directory, 'preferences.json');
  return { file, store: new PreferenceStore(file, defaults) };
}

describe('Cockpit preferences', () => {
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
    await mkdir(file);
    await expect(store.save({ appearance: 'eclipse' })).rejects.toThrow('Could not save preferences');
    expect(store.current).toEqual(defaults);
  });

  it('rejects unsupported modes, oversized text and unlisted IPC fields', () => {
    for (const patch of [{ quality: 'fallback' }, { instructions: 'x'.repeat(401) },
      { microphone: { id: '', label: 'Mic' } }, { key: 'credential' }, { companionPinned: 1 }]) {
      expect(preferencePatch.safeParse(patch).success).toBe(false);
    }
    expect(panelStatus.safeParse({ microphones: [], pcm: [0] }).success).toBe(false);
  });
});
