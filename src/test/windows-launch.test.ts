import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APP_IDS, CATALOG, catalogEntry, launchEnvironment, parseElevation, parseTasklist, resolveLaunch, rootOf, sameTarget,
  type LaunchFileSystem,
} from '../desktop/windows-launch.cjs';

// Operation Execution: fixed identities, no arguments, sanitized environment, evidence parsing (AC-E4, AC-E7, AC-E10).
const env = {
  SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\Fixture\\AppData\\Local', Path: 'C:\\Windows\\System32', TEMP: 'C:\\Temp',
  GEMINI_LIVE_API_KEY: 'secret-key', GEMINI_API_KEY: 'other-secret', JARVIS_DESKTOP_ENV_FILE: 'D:\\x\\.env',
  ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require evil.js', npm_config_cache: 'x', ELECTRON_ENABLE_LOGGING: '1',
};
function files(existing: Record<string, 'file' | 'link' | 'dir' | { real: string }>): LaunchFileSystem {
  const find = (file: string) => Object.entries(existing).find(([name]) => name.toLowerCase() === file.toLowerCase())?.[1];
  return {
    async lstat(file) {
      const kind = find(file);
      if (!kind) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { isFile: () => kind !== 'dir', isSymbolicLink: () => kind === 'link' };
    },
    async realpath(file) {
      const kind = find(file);
      return typeof kind === 'object' ? kind.real : file;
    },
  };
}

describe('application catalog', () => {
  it('holds exactly the eight approved applications, frozen, with no argument fields', () => {
    expect(CATALOG.map(entry => entry.id)).toEqual([...APP_IDS]);
    expect(APP_IDS).toEqual(['notepad', 'calculator', 'paint', 'snipping_tool', 'settings', 'edge', 'chrome', 'vscode']);
    expect(Object.isFrozen(CATALOG)).toBe(true);
    expect(Object.isFrozen(catalogEntry('chrome').launch)).toBe(true);
    for (const entry of CATALOG) {
      expect(Object.keys(entry).sort()).toEqual(['id', 'image', 'kind', 'label', 'launch']);
      expect(entry.image).toMatch(/^[A-Za-z0-9_.-]+\.exe$/);
    }
    // No shell, script host, terminal or auto-elevating binary anywhere in the catalog.
    expect(JSON.stringify(CATALOG)).not.toMatch(/cmd\.exe|powershell|pwsh|wscript|cscript|mshta|wt\.exe|taskmgr|regedit|mmc|control\.exe|runas/i);
  });

  it('keeps only standard Windows variables for launched applications (AC-E4, T8)', () => {
    const kept = launchEnvironment(env);
    expect(Object.keys(kept).sort()).toEqual(['LOCALAPPDATA', 'Path', 'ProgramFiles', 'ProgramFiles(x86)', 'SystemRoot', 'TEMP']);
    expect(JSON.stringify(kept)).not.toMatch(/secret|ELECTRON|NODE_OPTIONS|JARVIS|npm_/);
  });

  it('accepts only absolute local drive roots', () => {
    expect(rootOf(env, 'SystemRoot')).toBe('C:\\Windows');
    expect(rootOf({ SYSTEMROOT: 'C:\\Windows\\' }, 'SystemRoot')).toBe('C:\\Windows');
    for (const value of ['\\\\server\\share', 'Windows', '..\\Windows', 'C:\\Windows\\..\\Users', '\\\\?\\C:\\Windows', 'C:\\Win"dows', '', '  ']) {
      expect(rootOf({ SystemRoot: value }, 'SystemRoot'), value).toBeNull();
    }
  });

  it('resolves executables to fixed paths with no arguments and Store apps to explorer plus one constant AUMID', async () => {
    const fs = files({ 'C:\\Windows\\System32\\notepad.exe': 'file', 'C:\\Windows\\explorer.exe': 'file',
      'C:\\Users\\Fixture\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe': 'file' });
    expect(await resolveLaunch(catalogEntry('notepad'), env, fs)).toEqual({ app: 'notepad', file: 'C:\\Windows\\System32\\notepad.exe', args: [], location: 'C:\\Windows\\System32\\notepad.exe' });
    expect(await resolveLaunch(catalogEntry('paint'), env, fs)).toEqual({ app: 'paint', file: 'C:\\Windows\\explorer.exe',
      args: ['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App'], location: 'Microsoft Store app Microsoft.Paint_8wekyb3d8bbwe!App' });
    expect((await resolveLaunch(catalogEntry('vscode'), env, fs))?.file).toBe('C:\\Users\\Fixture\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe');
    expect(await resolveLaunch(catalogEntry('chrome'), env, fs)).toBeNull();
  });

  it('prefers candidates in their fixed order', async () => {
    const fs = files({ 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe': 'file', 'C:\\Users\\Fixture\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe': 'file' });
    expect((await resolveLaunch(catalogEntry('chrome'), env, fs))?.file).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  });

  it('refuses links, junction redirection, directories and missing files (T6)', async () => {
    const notepad = 'C:\\Windows\\System32\\notepad.exe';
    expect(await resolveLaunch(catalogEntry('notepad'), env, files({ [notepad]: 'link' }))).toBeNull();
    expect(await resolveLaunch(catalogEntry('notepad'), env, files({ [notepad]: { real: 'D:\\planted\\notepad.exe' } }))).toBeNull();
    expect(await resolveLaunch(catalogEntry('notepad'), env, files({ [notepad]: 'dir' }))).toBeNull();
    expect(await resolveLaunch(catalogEntry('notepad'), env, files({}))).toBeNull();
    expect(await resolveLaunch(catalogEntry('paint'), env, files({ 'C:\\Windows\\explorer.exe': 'link' }))).toBeNull();
    expect(await resolveLaunch(catalogEntry('notepad'), { ...env, SystemRoot: '\\\\attacker\\share' }, files({ '\\\\attacker\\share\\System32\\notepad.exe': 'file' }))).toBeNull();
  });

  it('compares targets exactly', () => {
    const a = { app: 'notepad' as const, file: 'C:\\Windows\\System32\\notepad.exe', args: [], location: '' };
    expect(sameTarget(a, { ...a, file: 'c:\\windows\\system32\\NOTEPAD.EXE' })).toBe(true);
    expect(sameTarget(a, { ...a, file: 'C:\\Temp\\notepad.exe' })).toBe(false);
    expect(sameTarget(a, { ...a, args: ['x'] })).toBe(false);
  });
});

describe('Windows evidence parsing', () => {
  it('reads PIDs and a has-window flag from tasklist CSV, discarding titles (A1, T9)', () => {
    const stdout = [
      '"Notepad.exe","4120","Console","1","52,112 K","Running","PC\\User","0:00:01","Secret plan.txt - Notepad"',
      '"Notepad.exe","5120","Console","1","12,112 K","Running","PC\\User","0:00:00","N/A"',
      '"notepad.exe","6120","Console","1","12,112 K","Unknown","PC\\User","0:00:00","N/A"',
      '"Other.exe","7120","Console","1","1 K","Running","PC\\User","0:00:00","Other window"',
      'INFO: No tasks are running which match the specified criteria.', '',
    ].join('\r\n');
    const samples = parseTasklist(stdout, 'Notepad.exe');
    expect(samples).toEqual([{ pid: 4120, window: true }, { pid: 5120, window: false }, { pid: 6120, window: false }]);
    expect(JSON.stringify(samples)).not.toContain('Secret');
    expect(parseTasklist('INFO: No tasks are running which match the specified criteria.\r\n', 'Notepad.exe')).toEqual([]);
  });

  it('classifies elevation from the single mandatory label and fails closed otherwise (AC-E10)', () => {
    const row = (sid: string) => `"Mandatory Label\\Level","Label","${sid}",""`;
    const group = '"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group, Enabled by default, Enabled group"';
    expect(parseElevation([row('S-1-16-8192'), group].join('\r\n'))).toBe('standard');
    expect(parseElevation(row('S-1-16-4096'))).toBe('standard');
    expect(parseElevation(row('S-1-16-12288'))).toBe('elevated');
    expect(parseElevation(row('S-1-16-16384'))).toBe('elevated');
    expect(parseElevation(group)).toBe('unknown');
    expect(parseElevation('')).toBe('unknown');
    expect(parseElevation([row('S-1-16-8192'), row('S-1-16-12288')].join('\n'))).toBe('unknown');
  });
});

describe('no shell surface (AC-E4)', () => {
  it('execution modules never use a shell, exec or Electron shell APIs', () => {
    for (const file of ['src/desktop/windows-launch.cts', 'src/desktop/execution.cts']) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/\bexecSync\b|\bexec\(|shell:\s*true|openExternal|openPath|powershell\.exe|cmd\.exe|\bspawnSync\b/i);
      expect(source, file).not.toMatch(/from 'electron'/);
    }
    const launcher = readFileSync('src/desktop/windows-launch.cts', 'utf8');
    expect(launcher).toMatch(/shell: false/);
    // One child_process spawn (the launch) and one execFile (tasklist and whoami), both with fixed files.
    expect(launcher.match(/= spawn\(/g)).toHaveLength(1);
    expect(launcher).toContain('= spawn(target.file, [...target.args], {');
    expect(launcher.match(/\bexecFile\(/g)).toHaveLength(1);
    expect(launcher).toContain("query('tasklist.exe', [...(options.windows ? ['/V'] : []), '/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`])");
    expect(launcher).toContain("query('whoami.exe', ['/groups', '/fo', 'csv', '/nh'])");
  });
});

describe('review remediation: fast process snapshot', () => {
  it('reads PIDs from non-verbose tasklist output without inventing windows', () => {
    const stdout = '"Notepad.exe","4120","Console","1","52,112 K"\r\n"Notepad.exe","5120","Console","1","1 K"\r\n';
    expect(parseTasklist(stdout, 'Notepad.exe', false)).toEqual([{ pid: 4120, window: false }, { pid: 5120, window: false }]);
  });
});
