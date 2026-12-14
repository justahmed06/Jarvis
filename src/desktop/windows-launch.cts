import { execFile, spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

// Operation Execution: the fixed application catalog and the only native launch path (ADR-004).
// Nothing in this module accepts a path, argument or command from the model, the renderer or the screen.
// Launches are a fixed executable with no arguments, or explorer.exe with one fixed shell:AppsFolder AUMID.

export const APP_IDS = ['notepad', 'calculator', 'paint', 'snipping_tool', 'settings', 'edge', 'chrome', 'vscode'] as const;
export type AppId = typeof APP_IDS[number];
export type RootKey = 'SystemRoot' | 'ProgramFiles' | 'ProgramFiles(x86)' | 'LOCALAPPDATA';
export type AppKind = 'windows' | 'store' | 'installed';

export interface CatalogEntry {
  readonly id: AppId;
  readonly label: string;
  readonly kind: AppKind;
  readonly launch:
    | { readonly type: 'exe'; readonly candidates: readonly (readonly [RootKey, string])[] }
    | { readonly type: 'aumid'; readonly aumid: string };
  /** Process image whose appearance is the launch evidence. */
  readonly image: string;
}

const entries: CatalogEntry[] = [
  { id: 'notepad', label: 'Notepad', kind: 'windows', image: 'Notepad.exe',
    launch: { type: 'exe', candidates: [['SystemRoot', 'System32\\notepad.exe']] } },
  { id: 'calculator', label: 'Calculator', kind: 'windows', image: 'CalculatorApp.exe',
    launch: { type: 'exe', candidates: [['SystemRoot', 'System32\\calc.exe']] } },
  { id: 'paint', label: 'Paint', kind: 'store', image: 'mspaint.exe',
    launch: { type: 'aumid', aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' } },
  { id: 'snipping_tool', label: 'Snipping Tool', kind: 'store', image: 'SnippingTool.exe',
    launch: { type: 'aumid', aumid: 'Microsoft.ScreenSketch_8wekyb3d8bbwe!App' } },
  { id: 'settings', label: 'Settings', kind: 'store', image: 'SystemSettings.exe',
    launch: { type: 'aumid', aumid: 'windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel' } },
  { id: 'edge', label: 'Microsoft Edge', kind: 'installed', image: 'msedge.exe',
    launch: { type: 'exe', candidates: [
      ['ProgramFiles(x86)', 'Microsoft\\Edge\\Application\\msedge.exe'],
      ['ProgramFiles', 'Microsoft\\Edge\\Application\\msedge.exe'],
    ] } },
  { id: 'chrome', label: 'Google Chrome', kind: 'installed', image: 'chrome.exe',
    launch: { type: 'exe', candidates: [
      ['ProgramFiles', 'Google\\Chrome\\Application\\chrome.exe'],
      ['ProgramFiles(x86)', 'Google\\Chrome\\Application\\chrome.exe'],
      ['LOCALAPPDATA', 'Google\\Chrome\\Application\\chrome.exe'],
    ] } },
  { id: 'vscode', label: 'Visual Studio Code', kind: 'installed', image: 'Code.exe',
    launch: { type: 'exe', candidates: [
      ['LOCALAPPDATA', 'Programs\\Microsoft VS Code\\Code.exe'],
      ['ProgramFiles', 'Microsoft VS Code\\Code.exe'],
    ] } },
];
const freeze = <T,>(value: T): T => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
export const CATALOG: readonly CatalogEntry[] = freeze(entries);
export const catalogEntry = (id: AppId): CatalogEntry => CATALOG.find(entry => entry.id === id)!;

/** Standard Windows variables a launched application may inherit. Everything else, including API keys and ELECTRON_*, is dropped. */
export const LAUNCH_ENV_KEYS = [
  'SystemRoot', 'SystemDrive', 'windir', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'USERDOMAIN',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'PUBLIC', 'ALLUSERSPROFILE', 'COMPUTERNAME', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'SESSIONNAME', 'LOGONSERVER', 'OneDrive',
] as const;

export function launchEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const allowed = new Set<string>(LAUNCH_ENV_KEYS.map(key => key.toLowerCase()));
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && allowed.has(key.toLowerCase())) result[key] = value;
  }
  return result;
}

/** Case-insensitive environment lookup, as Windows resolves variables. */
function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const match = Object.keys(env).find(name => name.toLowerCase() === key.toLowerCase());
  return match ? env[match] : undefined;
}

/** A launch root must be an absolute local drive path. UNC, device and relative roots are refused. */
export function rootOf(env: NodeJS.ProcessEnv, key: RootKey): string | null {
  const value = envValue(env, key)?.trim();
  if (!value || !/^[A-Za-z]:\\/.test(value) || /[\0"<>|?*]/.test(value) || value.split('\\').includes('..')) return null;
  return path.win32.normalize(value).replace(/\\+$/, '');
}

export interface LaunchFileSystem {
  lstat(file: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>;
  realpath(file: string): Promise<string>;
}
export const nodeFileSystem: LaunchFileSystem = { lstat, realpath: file => realpath(file) };

export interface LaunchTarget {
  readonly app: AppId;
  readonly file: string;
  readonly args: readonly string[];
  /** Shown in the approval dialog: the resolved executable or the Store app identity. */
  readonly location: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** An existing regular file under the root, reached without links or junctions. */
async function verifiedFile(root: string, relative: string, fs: LaunchFileSystem): Promise<string | null> {
  const full = path.win32.resolve(root, relative);
  if (!full.toLowerCase().startsWith(root.toLowerCase() + '\\')) return null;
  try {
    const stats = await fs.lstat(full);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    return same(await fs.realpath(full), full) ? full : null;
  } catch {
    return null;
  }
}

/** Resolves a catalog entry to its fixed launch target, or null when it is not installed at an expected location. */
export async function resolveLaunch(entry: CatalogEntry, env: NodeJS.ProcessEnv, fs: LaunchFileSystem = nodeFileSystem): Promise<LaunchTarget | null> {
  if (entry.launch.type === 'aumid') {
    const system = rootOf(env, 'SystemRoot');
    const explorer = system && await verifiedFile(system, 'explorer.exe', fs);
    return explorer ? { app: entry.id, file: explorer, args: [`shell:AppsFolder\\${entry.launch.aumid}`], location: `Microsoft Store app ${entry.launch.aumid}` } : null;
  }
  for (const [key, relative] of entry.launch.candidates) {
    const root = rootOf(env, key);
    const file = root && await verifiedFile(root, relative, fs);
    if (file) return { app: entry.id, file, args: [], location: file };
  }
  return null;
}

export const sameTarget = (a: LaunchTarget, b: LaunchTarget) => a.app === b.app && same(a.file, b.file)
  && a.args.length === b.args.length && a.args.every((arg, index) => arg === b.args[index]);

export interface ProcessSample { pid: number; window: boolean }

function csvRow(line: string): string[] | null {
  if (!line.startsWith('"') || !line.endsWith('"')) return null;
  return line.slice(1, -1).split('","');
}

/**
 * Parses `tasklist [/V] /FO CSV /NH` output into PIDs and a has-window flag. Window titles are discarded here.
 * Without /V (verbose false) there is no title column, so no window is ever reported.
 */
export function parseTasklist(stdout: string, image: string, verbose = true): ProcessSample[] {
  const samples: ProcessSample[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const row = csvRow(line.trim());
    if (!row || row.length < (verbose ? 9 : 5) || !same(row[0], image)) continue;
    const pid = Number(row[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    samples.push({ pid, window: verbose && row[row.length - 1] !== 'N/A' && row[row.length - 1] !== '' });
  }
  return samples;
}

export type Elevation = 'standard' | 'elevated' | 'unknown';
/** Reads the mandatory label from `whoami /groups /fo csv /nh`. High (12288) or System (16384) integrity is elevated. */
export function parseElevation(stdout: string): Elevation {
  const labels = stdout.split(/\r?\n/).map(line => csvRow(line.trim())).filter((row): row is string[] => !!row && row.length >= 3)
    .map(row => row[2]).filter(sid => /^S-1-16-\d+$/.test(sid));
  if (labels.length !== 1) return 'unknown';
  const level = Number(labels[0].slice('S-1-16-'.length));
  return level >= 12288 ? 'elevated' : 'standard';
}

/** The native operations Execution needs. Tests and the smoke substitute these. */
export interface NativeOps {
  resolve(entry: CatalogEntry): Promise<LaunchTarget | null>;
  /**
   * Null when Windows could not be queried. With windows false, Jarvis asks only for process ids (faster, no window
   * titles); every sample then reports window false.
   */
  observe(image: string, options?: { windows: boolean }): Promise<ProcessSample[] | null>;
  /** Starts the process synchronously; resolves true once Windows accepted it. */
  spawn(target: LaunchTarget): Promise<boolean>;
  elevation(): Promise<Elevation>;
}

const QUERY_TIMEOUT_MS = 3_000;
const SPAWN_TIMEOUT_MS = 3_000;

export function createNativeOps(env: NodeJS.ProcessEnv = process.env): NativeOps {
  const system = rootOf(env, 'SystemRoot');
  const tool = (name: string) => system ? path.win32.join(system, 'System32', name) : null;
  const query = (name: string, args: string[]) => new Promise<string | null>(resolve => {
    const file = tool(name);
    if (!file) { resolve(null); return; }
    execFile(file, args, { windowsHide: true, timeout: QUERY_TIMEOUT_MS, env: launchEnvironment(env), maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve(error ? null : String(stdout)));
  });
  return {
    resolve: entry => resolveLaunch(entry, env),
    async observe(image, options = { windows: true }) {
      if (!/^[A-Za-z0-9_.-]{1,64}\.exe$/.test(image)) return null;
      const stdout = await query('tasklist.exe', [...(options.windows ? ['/V'] : []), '/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`]);
      return stdout === null ? null : parseTasklist(stdout, image, options.windows);
    },
    spawn(target) {
      return new Promise(resolve => {
        let settled = false;
        const settle = (accepted: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(accepted); } };
        const timer = setTimeout(() => settle(false), SPAWN_TIMEOUT_MS);
        try {
          const child = spawn(target.file, [...target.args], {
            shell: false, detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: false,
            cwd: path.win32.dirname(target.file), env: launchEnvironment(env),
          });
          child.once('spawn', () => { child.unref(); settle(true); });
          child.once('error', () => settle(false));
        } catch {
          settle(false);
        }
      });
    },
    async elevation() {
      const stdout = await query('whoami.exe', ['/groups', '/fo', 'csv', '/nh']);
      return stdout === null ? 'unknown' : parseElevation(stdout);
    },
  };
}
