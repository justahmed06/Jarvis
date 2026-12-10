import { mkdtemp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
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
    await store.save({ appearance: 'phantom' });
    await rename(file, file + '.before-test');
    await mkdir(file);
    await expect(store.save({ appearance: 'eclipse' })).rejects.toThrow('Could not save preferences');
    expect(store.current.appearance).toBe('phantom');
    const reopened = new PreferenceStore(file, defaults);
    await reopened.load();
    expect(reopened.warning).toBe(true);
    expect(reopened.current.appearance).toBe('phantom');
    expect((await readdir(path.dirname(file))).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('rejects a save when the backup cannot be replaced and leaves the primary intact', async () => {
    const { file, store } = await fixture();
    await store.save({ appearance: 'phantom' });
    const primary = await readFile(file, 'utf8');
    await rename(file + '.bak', file + '.bak.before-test');
    await mkdir(file + '.bak');
    await expect(store.save({ appearance: 'eclipse' })).rejects.toThrow('Could not save preferences');
    expect(store.current.appearance).toBe('phantom');
    expect(await readFile(file, 'utf8')).toBe(primary);
    await rename(file + '.bak', file + '.blocked');
    await store.save({ appearance: 'stark' });
    expect(store.current.appearance).toBe('stark');
  });

  it.each(['malformed JSON', 'invalid fields', 'missing primary'])('recovers the preceding validated backup after %s', async condition => {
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
    expect(reopened.current).toEqual({ ...defaults, appearance: 'phantom' });
    await reopened.save({ motion: 'reduced' });
    expect(reopened.warning).toBe(false);
    expect(JSON.parse(await readFile(file, 'utf8')).preferences).toEqual({ appearance: 'phantom', motion: 'reduced' });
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
});
