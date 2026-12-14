import { readFileSync } from 'node:fs';
import { WindowProtection } from '../desktop/window-protection.cjs';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  displaysOnly, encodeCapture, isBlank, sanitizeSourceName, VISION_LIMITS, VISION_TOKEN, VisionController,
  type CaptureImage, type CaptureSource, type ListSources,
} from '../desktop/vision.cjs';

type ImageOptions = { width?: number; height?: number; color?: [number, number, number]; empty?: boolean; jpeg?: (quality: number) => number };

function image({ width = 1600, height = 900, color = [40, 120, 200], empty = false, jpeg = () => 2048 }: ImageOptions = {}): CaptureImage {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    resize: vi.fn(next => image({ width: next.width ?? width, height: next.height ?? height, color, jpeg })),
    toJPEG: vi.fn(quality => {
      const bytes = Buffer.alloc(jpeg(quality));
      bytes.set([0xff, 0xd8]);
      return bytes;
    }),
    toBitmap: () => {
      const pixels = Math.min(width * height, 20_000);
      const bitmap = Buffer.alloc(pixels * 4);
      for (let i = 0; i < bitmap.length; i += 4) bitmap.set([color[2], color[1], color[0], 255], i);
      return bitmap;
    },
  };
}

const defaultSources = (): CaptureSource[] => [
  { id: 'screen:0:0', name: '', thumbnail: image() },
  { id: 'window:42:0', name: 'Editor\u0007​ — notes.txt\n', thumbnail: image({ width: 1200, height: 800 }) },
  { id: 'window:7:0', name: 'Jarvis Command Center', thumbnail: image() },
  { id: 'window:9:0', name: 'Minimized', thumbnail: image({ empty: true }) },
  { id: 'unexpected:1', name: 'Unknown kind', thumbnail: image() },
];

function approve(vision: VisionController) {
  const { revision } = vision.status;
  vision.preview(revision);
  vision.share(revision, vision.previewReady(revision));
}

// The window path is retained for after the December beta. These controller
// tests enable it explicitly. Production is display-only (see the beta tests).
function fixture(sources: () => CaptureSource[] = defaultSources, excludedIds = () => ['window:7:0'], windows = true) {
  let clock = 1_000;
  const sent: Buffer[] = [];
  const protect = vi.fn();
  const changed = vi.fn();
  const listSources = vi.fn<ListSources>(async ({ types }) => sources().filter(source => types.some(type => source.id.startsWith(type + ':'))));
  const send = vi.fn((jpeg: Buffer) => { sent.push(jpeg); });
  let windowCapture = windows;
  const vision = new VisionController({ listSources, excludedIds, protect, send, changed, now: () => clock, windowCapture: () => windowCapture });
  vision.setSession(3);
  return { vision, sent, send, protect, changed, listSources, advance: (ms: number) => { clock += ms; },
    disableWindows: () => { windowCapture = false; } };
}

afterEach(() => vi.useRealTimers());

describe('Explicit screen capture', () => {
  it('requires a live session and offers only shareable sources behind opaque tokens', async () => {
    const { vision, listSources, sent } = fixture();
    vision.setSession(0);
    await expect(vision.list()).rejects.toThrow('Start voice');
    vision.setSession(3);
    const sources = await vision.list();
    expect(listSources).toHaveBeenCalledWith({ types: ['screen'], thumbnailSize: VISION_LIMITS.thumbnail });
    expect(sources.map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: 'Screen 1', kind: 'screen' },
      { name: 'Editor — notes.txt', kind: 'window' },
    ]);
    for (const source of sources) {
      expect(source.token).toMatch(VISION_TOKEN);
      expect(source.thumbnail).toMatch(/^data:image\/jpeg;base64,/);
      expect(JSON.stringify(source)).not.toContain('window:');
    }
    expect(vision.status).toMatchObject({ state: 'choosing' });
    expect(sent).toHaveLength(0);
  });

  it('captures a bounded JPEG for review and sends it only after Share with the current revision', async () => {
    const { vision, protect, sent, listSources } = fixture();
    const [screen] = await vision.list();
    await vision.capture(screen.token);
    expect(protect.mock.calls).toEqual([[true], [false]]);
    expect(listSources).toHaveBeenLastCalledWith({ types: ['screen'], thumbnailSize: { width: 1280, height: 1280 } });
    const review = vision.status;
    expect(review).toMatchObject({ state: 'review', source: { name: 'Screen 1', kind: 'screen' }, width: 1280, height: 720, bytes: 2048 });
    expect(sent).toHaveLength(0);
    expect(vision.preview(review.revision)).toMatch(/^data:image\/jpeg;base64,\/9g/);
    expect(vision.preview(review.revision - 1)).toBeNull();
    expect(() => vision.share(review.revision - 1, randomUUID())).toThrow('denied');
    approve(vision);
    expect(sent).toHaveLength(1);
    expect(sent[0].subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(vision.status).toMatchObject({ state: 'shared', source: { name: 'Screen 1' }, width: 1280, height: 720 });
    expect(vision.preview(vision.status.revision)).toMatch(/^data:image\/jpeg/);
    expect(() => vision.share(vision.status.revision, randomUUID())).toThrow('denied');
    expect(sent).toHaveLength(1);
  });

  it('rejects unknown, reused and expired tokens and leaves window capture unprotected', async () => {
    const { vision, protect, advance } = fixture();
    await vision.list();
    await expect(vision.capture(randomUUID())).rejects.toThrow('denied');
    const [, editor] = await vision.list();
    await vision.capture(editor.token);
    expect(protect).not.toHaveBeenCalled();
    expect(vision.status).toMatchObject({ state: 'review', width: 1200, height: 800 });
    await expect(vision.capture(editor.token)).rejects.toThrow('denied');
    const [screen] = await vision.list();
    advance(VISION_LIMITS.offerMs + 1);
    await vision.capture(screen.token);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('expired') });
  });

  it('cancels at every stage without sending and restores context that was already shared', async () => {
    let release!: (value: CaptureSource[]) => void;
    const { vision, sent, listSources } = fixture();
    const [screen] = await vision.list();
    vision.cancel();
    expect(vision.status).toMatchObject({ state: 'idle' });
    await expect(vision.capture(screen.token)).rejects.toThrow('denied');

    const [again] = await vision.list();
    await vision.capture(again.token);
    vision.cancel();
    expect(vision.status.state).toBe('idle');

    const [third] = await vision.list();
    await vision.capture(third.token);
    approve(vision);
    const shared = vision.status;
    const [replacement] = await vision.list();
    listSources.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const capturing = vision.capture(replacement.token);
    expect(vision.status.state).toBe('capturing');
    vision.cancel();
    release(defaultSources());
    await capturing;
    expect(vision.status).toMatchObject({ state: 'shared', source: shared.source, width: shared.width });
    expect(sent).toHaveLength(1);
  });

  it('times out slow source listing and capture without leaving Jarvis protected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { vision, listSources, protect } = fixture();
    let drained!: () => void;
    listSources.mockImplementationOnce(() => new Promise(resolve => { drained = () => resolve([]); }));
    const listing = vision.list();
    const rejected = expect(listing).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await rejected;
    drained();
    await vi.advanceTimersByTimeAsync(0);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('could not list') });

    const [screen] = await vision.list();
    listSources.mockImplementationOnce(() => new Promise(() => {}));
    const capturing = vision.capture(screen.token);
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await capturing;
    expect(vision.status).toMatchObject({ state: 'idle', message: 'Capturing took too long. Try again.' });
    expect(protect.mock.calls).toEqual([[true], [false]]);
  });

  it('reports sources that disappear, return no pixels or are blank', async () => {
    let sources = defaultSources();
    const { vision } = fixture(() => sources);
    const capture = async (index: number, next: CaptureSource[]) => {
      sources = defaultSources();
      const offered = await vision.list();
      sources = next;
      await vision.capture(offered[index].token);
      return vision.status.message;
    };
    expect(await capture(1, [])).toContain('no longer available');
    expect(await capture(1, [{ id: 'window:42:0', name: defaultSources()[1].name, thumbnail: image({ empty: true }) }])).toContain('no image');
    expect(await capture(1, [{ id: 'window:42:0', name: defaultSources()[1].name, thumbnail: image({ color: [3, 2, 1] }) }])).toContain('blank');
    expect(await capture(1, [{ id: 'window:42:0', name: defaultSources()[1].name, thumbnail: image({ width: 40, height: 400 }) }])).toContain('too small');
    expect(vision.status.state).toBe('idle');
  });

  it('reports a transport failure without marking the image as shared', async () => {
    const { vision, send } = fixture();
    send.mockImplementation(() => { throw new Error('Voice session unavailable'); });
    const [screen] = await vision.list();
    await vision.capture(screen.token);
    approve(vision);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('could not send the image') });
    expect(vision.preview(vision.status.revision)).toBeNull();
  });

  it('discards local context when the conversation ends or Clear is pressed', async () => {
    const { vision, sent } = fixture();
    const [screen] = await vision.list();
    await vision.capture(screen.token);
    approve(vision);
    vision.clear();
    expect(vision.status).toMatchObject({ state: 'idle' });
    expect(vision.status.source).toBeUndefined();
    expect(vision.preview(vision.status.revision)).toBeNull();

    const [next] = await vision.list();
    await vision.capture(next.token);
    const review = vision.status.revision;
    vision.setSession(0);
    expect(vision.status).toMatchObject({ state: 'idle' });
    expect(() => vision.share(review, randomUUID())).toThrow('denied');
    vision.setSession(4);
    await expect(vision.capture(next.token)).rejects.toThrow('denied');
    expect(sent).toHaveLength(1);
  });

  it('caps the number of offered sources', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `window:${i + 100}:0`, name: `Window ${i}`, thumbnail: image() }));
    const { vision } = fixture(() => many);
    expect(await vision.list()).toHaveLength(VISION_LIMITS.maxSources);
  });
});

describe('Capture encoding', () => {
  it('fits the long edge to 1280 px and steps JPEG quality down before rejecting oversized images', () => {
    const tall = image({ width: 900, height: 2400, jpeg: quality => quality === 80 ? 900_000 : 700_000 });
    const encoded = encodeCapture(tall);
    expect(encoded).toMatchObject({ width: 480, height: 1280 });
    expect(encoded.jpeg.length).toBe(700_000);
    expect(() => encodeCapture(image({ jpeg: () => VISION_LIMITS.maxBytes + 1 }))).toThrow('too detailed');
    expect(() => encodeCapture(image({ width: 20_000, height: 900 }))).toThrow('too large');
    expect(() => encodeCapture(image({ width: 8000, height: 100 }))).toThrow('too narrow');
    expect(encodeCapture(image({ width: 800, height: 600 }))).toMatchObject({ width: 800, height: 600 });
  });

  it('detects near-black captures', () => {
    expect(isBlank(image({ color: [0, 0, 0] }))).toBe(true);
    expect(isBlank(image({ color: [0, 40, 0] }))).toBe(false);
  });

  it('sanitizes source names and validates IPC tokens', () => {
    expect(sanitizeSourceName('A\u0000B‮\tC', 'x')).toBe('A B C');
    expect(sanitizeSourceName(' \u0007 ', 'Untitled window')).toBe('Untitled window');
    expect(Array.from(sanitizeSourceName('😀'.repeat(200), 'x'))).toHaveLength(VISION_LIMITS.nameLength);
    expect(VISION_TOKEN.test(randomUUID())).toBe(true);
    for (const token of ['', 'window:42:0', randomUUID().toUpperCase(), randomUUID() + ' ']) expect(VISION_TOKEN.test(token)).toBe(false);
  });
});

describe('Review and native operation boundaries', () => {
  it('denies sharing without the loaded revision, rejects forged grants and consumes a grant once', async () => {
    const { vision, sent } = fixture();
    await vision.capture((await vision.list())[0].token);
    const { revision } = vision.status;
    expect(() => vision.share(revision, randomUUID())).toThrow();
    expect(() => vision.previewReady(revision)).toThrow();
    vision.preview(revision);
    expect(() => vision.previewReady(revision - 1)).toThrow();
    const first = vision.previewReady(revision);
    vision.preview(revision);
    expect(() => vision.share(revision, first)).toThrow();
    const second = vision.previewReady(revision);
    vision.share(revision, second);
    expect(() => vision.share(revision, second)).toThrow();
    expect(sent).toHaveLength(1);
  });

  it.each(['cancel', 'timeout', 'restart'])('drains the real native request before retry after %s', async action => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { vision, listSources, sent } = fixture();
    const [, editor] = await vision.list();
    let release!: (sources: CaptureSource[]) => void;
    const outstanding = new Promise<CaptureSource[]>(resolve => { release = resolve; });
    listSources.mockImplementation(options => options.thumbnailSize.width !== 320 ? outstanding : Promise.resolve(defaultSources().filter(source => source.id.startsWith(options.types[0] + ':'))));
    const old = vision.capture(editor.token);
    if (action === 'timeout') await vi.advanceTimersByTimeAsync(5001);
    else if (action === 'restart') { vision.setSession(0); vision.setSession(4); }
    else vision.cancel();
    await expect(vision.list()).rejects.toThrow(/busy/i);
    expect(listSources).toHaveBeenCalledTimes(3);
    release(defaultSources());
    await old;
    expect(vision.status.state).toBe('idle');
    expect(sent).toHaveLength(0);
    await expect(vision.list()).resolves.toHaveLength(2);
  });

  it('expires offers automatically at the deadline and rejects equality even before timer delivery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { vision, advance } = fixture();
    const [screen] = await vision.list();
    advance(60_000);
    await vision.capture(screen.token);
    expect(vision.status.state).toBe('idle');
    await vision.list();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('expired') });
  });

  it('drops replacement bytes even when returning to the previous share description', async () => {
    const { vision } = fixture();
    await vision.capture((await vision.list())[0].token);
    const revision = vision.status.revision;
    vision.preview(revision);
    vision.share(revision, vision.previewReady(revision));
    await vision.capture((await vision.list())[1].token);
    vision.cancel();
    expect(vision.status.state).toBe('shared');
    expect(vision.preview(vision.status.revision)).toBeNull();
  });

  it('invalidates outstanding reviews and denies new requests across lock', async () => {
    const { vision, sent } = fixture();
    await vision.capture((await vision.list())[0].token);
    const r = vision.status.revision;
    vision.preview(r);
    const grant = vision.previewReady(r);
    vision.setLocked(true);
    await expect(vision.list()).rejects.toThrow();
    vision.setLocked(false);
    expect(vision.preview(r)).toBeNull();
    expect(() => vision.share(r, grant)).toThrow();
    expect(sent).toHaveLength(0);
  });

  it('rechecks ownership and title at completion', async () => {
    let excluded: string[] = [];
    const { vision, listSources } = fixture(defaultSources, () => excluded);
    const [, editor] = await vision.list();
    excluded = ['window:42:0'];
    await vision.capture(editor.token);
    expect(vision.status.state).toBe('idle');
    excluded = [];
    const [, next] = await vision.list();
    listSources.mockResolvedValueOnce([{ ...defaultSources()[1], name: 'Changed' }]);
    await vision.capture(next.token);
    expect(vision.status.state).toBe('idle');
  });

  it('includes synchronous native time in the deadline', async () => {
    const { vision, listSources, advance } = fixture();
    const [screen] = await vision.list();
    listSources.mockImplementationOnce(async () => { advance(5001); return defaultSources(); });
    await vision.capture(screen.token);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('too long') });
  });

  it('fails closed even when protection restoration throws', async () => {
    const { vision, protect } = fixture();
    protect.mockImplementation((enabled: boolean) => { if (!enabled) throw Error('restore'); });
    await vision.capture((await vision.list())[0].token);
    expect(vision.status.state).toBe('idle');
    expect(vision.status.message).toMatch(/protection/i);
  });
});

it('restores every surviving host independently and retries transient failures', () => {
  const protection = new WindowProtection();
  const host = (initial: boolean) => {
    let active = initial;
    return {
      isDestroyed: vi.fn(() => false),
      isContentProtected: () => active,
      setContentProtection: vi.fn((enabled: boolean) => { active = enabled; }),
    };
  };
  const windows = [host(false), host(false), host(true), host(false)];
  protection.enable(windows);
  windows[0].setContentProtection.mockImplementationOnce(() => { throw Error('busy'); });
  windows[3].isDestroyed.mockReturnValue(true);
  protection.restore();
  expect(windows.slice(0, 3).map(w => w.isContentProtected())).toEqual([false, false, true]);
  expect(windows[0].setContentProtection).toHaveBeenCalledTimes(3);
  expect(protection.active).toBe(false);
});

it('cancels during compositor settling before any native screen capture', async () => {
  let resume!: () => void;
  const protect = vi.fn();
  const listSources = vi.fn<ListSources>(async options => defaultSources().filter(s => s.id.startsWith(options.types[0])));
  const vision = new VisionController({
    protect, listSources, excludedIds: () => [], send: vi.fn(), changed: vi.fn(),
    settle: () => new Promise<void>(resolve => { resume = resolve; }),
    windowCapture: () => true,
  });
  vision.setSession(1);
  const [source] = await vision.list();
  const capture = vision.capture(source.token);
  vision.setLocked(true);
  resume();
  await capture;
  expect(listSources).toHaveBeenCalledTimes(2);
  expect(protect.mock.calls).toEqual([[true], [false]]);
  expect(vision.status.state).toBe('idle');
});

it('allows a fresh explicit retry after throttling but invalidates the old grant', async () => {
  const { vision, send, sent } = fixture();
  await vision.capture((await vision.list())[0].token);
  const { revision } = vision.status;
  vision.preview(revision);
  const grant = vision.previewReady(revision);
  send.mockImplementationOnce(() => 'rate-limited');
  vision.share(revision, grant);
  expect(vision.status.state).toBe('review');
  expect(() => vision.share(revision, grant)).toThrow();
  expect(sent).toHaveLength(0);
  approve(vision);
  expect(sent).toHaveLength(1);
});

it('invalidates a picker or review grant when leaving Command Center', async () => {
  const { vision } = fixture();
  const [screen] = await vision.list();
  vision.leaveCommand();
  await expect(vision.capture(screen.token)).rejects.toThrow();
  await vision.capture((await vision.list())[0].token);
  const { revision } = vision.status;
  vision.preview(revision);
  const grant = vision.previewReady(revision);
  vision.leaveCommand();
  expect(() => vision.share(revision, grant)).toThrow();
  expect(vision.status.state).toBe('review');
});

it('revokes an issued grant when Live Context is concealed, for the old and the fresh revision', async () => {
  const { vision, sent } = fixture();
  await vision.capture((await vision.list())[0].token);
  const { revision } = vision.status;
  vision.preview(revision);
  const grant = vision.previewReady(revision);
  vision.leaveCommand();
  const fresh = vision.status.revision;
  expect(vision.status.state).toBe('review');
  expect(fresh).toBeGreaterThan(revision);
  expect(() => vision.share(revision, grant)).toThrow('denied');
  expect(() => vision.share(fresh, grant)).toThrow('denied');
  expect(() => vision.previewReady(fresh)).toThrow('denied');
  vision.preview(fresh);
  const reopened = vision.previewReady(fresh);
  expect(reopened).not.toBe(grant);
  vision.share(fresh, reopened);
  expect(sent).toHaveLength(1);
});

describe('Window enumeration failure keeps the displays (protected-window stall)', () => {
  const screens = () => defaultSources().filter(source => source.id.startsWith('screen:'));
  // Displays enumerate promptly. The window batch stalls as Windows does for a
  // content-protected window in another process: a 5000 ms first-frame timeout.
  function stalled() {
    const env = fixture();
    let finish!: (sources: CaptureSource[]) => void;
    let fail!: (error: Error) => void;
    env.listSources.mockImplementation(async ({ types }) => types[0] === 'screen' ? screens()
      : new Promise<CaptureSource[]>((resolve, reject) => { finish = resolve; fail = reject; }));
    return { ...env, finish: (sources: CaptureSource[]) => finish(sources), fail: (error: Error) => fail(error) };
  }

  it('offers the displays with a notice when window enumeration exceeds its share of the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate'] });
    const { vision, sent } = stalled();
    const listing = vision.list();
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs - VISION_LIMITS.windowReserveMs);
    const offered = await listing;
    expect(offered.map(source => source.kind)).toEqual(['screen']);
    expect(vision.status).toMatchObject({ state: 'choosing', message: expect.stringContaining('Some windows could not be listed') });
    expect(sent).toHaveLength(0);
  });

  it('offers the displays when window enumeration rejects', async () => {
    const { vision, listSources } = fixture();
    listSources.mockImplementation(async ({ types }) => {
      if (types[0] === 'window') throw new Error('Native window capture failed');
      return screens();
    });
    const offered = await vision.list();
    expect(offered.map(source => source.kind)).toEqual(['screen']);
    expect(vision.status.state).toBe('choosing');
    await vision.capture(offered[0].token);
    expect(vision.status.state).toBe('review');
  });

  it('discards a late window result and captures the display once the native request settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate'] });
    const { vision, listSources, finish, sent } = stalled();
    const listing = vision.list();
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs - VISION_LIMITS.windowReserveMs);
    const [screen] = await listing;
    // The native lease is held until the abandoned window request settles, so
    // a capture waits instead of overlapping it, and a new picker is refused.
    await expect(vision.list()).rejects.toThrow(/busy/i);
    const capture = vision.capture(screen.token);
    await vi.advanceTimersByTimeAsync(300);
    expect(vision.status.state).toBe('capturing');
    expect(listSources).toHaveBeenCalledTimes(2);
    listSources.mockImplementation(async ({ types }) => defaultSources().filter(source => source.id.startsWith(types[0] + ':')));
    finish(defaultSources());
    await vi.advanceTimersByTimeAsync(0);
    await capture;
    expect(vision.status).toMatchObject({ state: 'review', source: { kind: 'screen' } });
    // The late window list never became an offer.
    expect(vision.status.source?.name).toBe('Screen 1');
    expect(sent).toHaveLength(0);
  });

  it('bounds a capture that waits on a native request that never settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate'] });
    const { vision, protect, listSources } = stalled();
    const listing = vision.list();
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    const [screen] = await listing;
    const capture = vision.capture(screen.token);
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await capture;
    expect(vision.status).toMatchObject({ state: 'idle', message: 'Capturing took too long. Try again.' });
    // Protection was never raised while waiting, and no overlapping native call was made.
    expect(protect).not.toHaveBeenCalled();
    expect(listSources).toHaveBeenCalledTimes(2);
  });

  it('still fails the picker when display enumeration fails', async () => {
    const { vision, listSources } = fixture();
    listSources.mockImplementation(async ({ types }) => {
      if (types[0] === 'screen') throw new Error('Native display capture failed');
      return defaultSources().filter(source => source.id.startsWith('window:'));
    });
    await expect(vision.list()).rejects.toThrow();
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('could not list') });
  });

  it('keeps exclusion and empty-thumbnail filtering when only displays are offered', async () => {
    const { vision, listSources } = fixture(defaultSources, () => ['screen:0:0']);
    listSources.mockImplementation(async ({ types }) => {
      if (types[0] === 'window') throw new Error('Native window capture failed');
      return [...screens(), { id: 'screen:1:0', name: '', thumbnail: image({ empty: true }) }];
    });
    await expect(vision.list()).rejects.toThrow();
    expect(vision.status.message).toContain('No screens or windows');
  });
});

it('does not start a window request when the displays used the window share of the deadline', async () => {
  const { vision, listSources, advance } = fixture();
  listSources.mockImplementation(async ({ types }) => {
    if (types[0] === 'screen') { advance(VISION_LIMITS.timeoutMs - VISION_LIMITS.windowReserveMs); return defaultSources().slice(0, 1); }
    throw new Error('window enumeration must not start');
  });
  const offered = await vision.list();
  expect(offered.map(source => source.kind)).toEqual(['screen']);
  expect(listSources).toHaveBeenCalledTimes(1);
  expect(vision.status.message).toContain('Some windows could not be listed');
});

it('offers the displays when a native window batch blocks the main thread past the whole deadline', async () => {
  // Measured on Windows: with a content-protected window in another process,
  // window enumeration took 5.6 s and blocked the main thread for 2.6 s at a
  // time, so no timer could fire before the batch returned successfully.
  const { vision, listSources, advance, sent } = fixture();
  listSources.mockImplementation(async ({ types }) => {
    if (types[0] === 'screen') return defaultSources().filter(source => source.id.startsWith('screen:'));
    advance(5_600);
    return defaultSources().filter(source => source.id.startsWith('window:'));
  });
  const offered = await vision.list();
  // The late window list is discarded, even though it succeeded.
  expect(offered.map(source => source.kind)).toEqual(['screen']);
  expect(vision.status).toMatchObject({ state: 'choosing', message: expect.stringContaining('Some windows could not be listed') });
  listSources.mockImplementation(async ({ types }) => defaultSources().filter(source => source.id.startsWith(types[0] + ':')));
  await vision.capture(offered[0].token);
  expect(vision.status.state).toBe('review');
  expect(sent).toHaveLength(0);
});

describe('December beta: whole displays only', () => {
  const kinds = (listSources: { mock: { calls: Parameters<ListSources>[] } }) => listSources.mock.calls.map(([options]) => options.types.join(','));

  it('never asks the native capturer for windows across listing, retry, capture, cancel and lock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { vision, listSources, sent } = fixture(defaultSources, () => ['window:7:0'], false);
    const offered = await vision.list();
    expect(offered.map(source => source.kind)).toEqual(['screen']);
    expect(offered.every(source => VISION_TOKEN.test(source.token))).toBe(true);
    await vision.capture(offered[0].token);
    approve(vision);
    expect(sent).toHaveLength(1);
    // Share another, then cancel.
    await vision.list();
    vision.cancel();
    // A failed display listing, then an explicit retry.
    listSources.mockRejectedValueOnce(new Error('native failure'));
    await expect(vision.list()).rejects.toThrow();
    expect(vision.status.message).toBe('Jarvis could not list displays. Try again.');
    const [retry] = await vision.list();
    // A capture that times out, then a fresh selection.
    listSources.mockImplementationOnce(() => new Promise(() => {}));
    const stuck = vision.capture(retry.token);
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await stuck;
    expect(vision.status.message).toBe('Capturing took too long. Try again.');
    // Lock and unlock, then an expired offer.
    vision.setLocked(true);
    await expect(vision.list()).rejects.toThrow();
    vision.setLocked(false);
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await expect(vision.list()).rejects.toThrow(/busy/i); // the stuck native call keeps its lease
    expect(kinds(listSources).every(kind => kind === 'screen')).toBe(true);
    expect(kinds(listSources)).not.toContain('window');
    expect(listSources.mock.calls.length).toBeGreaterThanOrEqual(6);
  });

  it('never offers a window even if a display batch returns one', async () => {
    const { vision, listSources } = fixture(defaultSources, () => [], false);
    listSources.mockImplementation(async () => defaultSources());
    const offered = await vision.list();
    expect(offered.map(source => source.kind)).toEqual(['screen']);
    expect(kinds(listSources)).toEqual(['screen']);
    expect(vision.status.message).toBeUndefined();
  });

  it('refuses a window token without native work and never substitutes a display', async () => {
    const { vision, listSources, protect, disableWindows, sent } = fixture();
    const [screen, editor] = await vision.list();
    expect(editor.kind).toBe('window');
    disableWindows();
    const calls = listSources.mock.calls.length;
    await expect(vision.capture(editor.token)).rejects.toThrow('unavailable');
    expect(listSources.mock.calls.length).toBe(calls);
    expect(protect).not.toHaveBeenCalled();
    expect(vision.status.state).toBe('choosing');
    // The picker stays open for an explicit display choice.
    await vision.capture(screen.token);
    expect(vision.status).toMatchObject({ state: 'review', source: { kind: 'screen' } });
    expect(kinds(listSources).slice(calls)).toEqual(['screen']);
    expect(sent).toHaveLength(0);
  });

  it('discards a window review and its grant once window capture is unavailable', async () => {
    const { vision, listSources, disableWindows, sent } = fixture();
    const [, editor] = await vision.list();
    await vision.capture(editor.token);
    const { revision } = vision.status;
    vision.preview(revision);
    const grant = vision.previewReady(revision);
    disableWindows();
    const calls = listSources.mock.calls.length;
    expect(() => vision.share(revision, grant)).toThrow('unavailable');
    expect(sent).toHaveLength(0);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('Share a whole display') });
    expect(vision.preview(vision.status.revision)).toBeNull();
    expect(listSources.mock.calls.length).toBe(calls);
  });

  it('withholds the preview and grant of a pending window review', async () => {
    const { vision, disableWindows, sent } = fixture();
    await vision.capture((await vision.list())[1].token);
    const { revision } = vision.status;
    disableWindows();
    expect(vision.preview(revision)).toBeNull();
    expect(() => vision.previewReady(revision)).toThrow();
    expect(sent).toHaveLength(0);
  });

  it('refuses every non-display request before it reaches the native capturer', async () => {
    const native = vi.fn<ListSources>(async () => []);
    const list = displaysOnly(native);
    const thumbnailSize = VISION_LIMITS.thumbnail;
    await expect(list({ types: ['window'], thumbnailSize })).rejects.toThrow('unavailable');
    await expect(list({ types: ['screen', 'window'], thumbnailSize })).rejects.toThrow('unavailable');
    await expect(list({ types: ['window', 'screen'], thumbnailSize })).rejects.toThrow('unavailable');
    expect(native).not.toHaveBeenCalled();
    await list({ types: ['screen'], thumbnailSize });
    expect(native).toHaveBeenCalledTimes(1);
  });

  it('wires production main to display-only listing with window capture never enabled', () => {
    const main = readFileSync('src/desktop/main.cts', 'utf8');
    expect(main.match(/desktopCapturer\.getSources/g)).toHaveLength(1);
    expect(main).toMatch(/listSources: displaysOnly\(options => desktopCapturer\.getSources\(/);
    expect(main).not.toMatch(/windowCapture/);
  });
});
