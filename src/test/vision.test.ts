import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodeCapture, isBlank, sanitizeSourceName, VISION_LIMITS, VISION_TOKEN, VisionController,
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

function fixture(sources: () => CaptureSource[] = defaultSources) {
  let clock = 1_000;
  const sent: Buffer[] = [];
  const protect = vi.fn();
  const changed = vi.fn();
  const listSources = vi.fn<ListSources>(async ({ types }) => sources().filter(source => types.some(type => source.id.startsWith(type + ':'))));
  const send = vi.fn((jpeg: Buffer) => { sent.push(jpeg); });
  const vision = new VisionController({ listSources, excludedIds: () => ['window:7:0'], protect, send, changed, now: () => clock });
  vision.setSession(3);
  return { vision, sent, send, protect, changed, listSources, advance: (ms: number) => { clock += ms; } };
}

afterEach(() => vi.useRealTimers());

describe('Explicit screen capture', () => {
  it('requires a live session and offers only shareable sources behind opaque tokens', async () => {
    const { vision, listSources, sent } = fixture();
    vision.setSession(0);
    await expect(vision.list()).rejects.toThrow('Start voice');
    vision.setSession(3);
    const sources = await vision.list();
    expect(listSources).toHaveBeenCalledWith({ types: ['screen', 'window'], thumbnailSize: VISION_LIMITS.thumbnail });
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
    expect(() => vision.share(review.revision - 1)).toThrow('denied');
    vision.share(review.revision);
    expect(sent).toHaveLength(1);
    expect(sent[0].subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(vision.status).toMatchObject({ state: 'shared', source: { name: 'Screen 1' }, width: 1280, height: 720 });
    expect(vision.preview(vision.status.revision)).toMatch(/^data:image\/jpeg/);
    expect(() => vision.share(vision.status.revision)).toThrow('denied');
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
    vision.share(vision.status.revision);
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
    vi.useFakeTimers();
    const { vision, listSources, protect } = fixture();
    listSources.mockImplementationOnce(() => new Promise(() => {}));
    const listing = vision.list();
    const rejected = expect(listing).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(VISION_LIMITS.timeoutMs);
    await rejected;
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
    expect(await capture(1, [{ id: 'window:42:0', name: 'Editor', thumbnail: image({ empty: true }) }])).toContain('no image');
    expect(await capture(1, [{ id: 'window:42:0', name: 'Editor', thumbnail: image({ color: [3, 2, 1] }) }])).toContain('blank');
    expect(await capture(1, [{ id: 'window:42:0', name: 'Editor', thumbnail: image({ width: 40, height: 400 }) }])).toContain('too small');
    expect(vision.status.state).toBe('idle');
  });

  it('reports a transport failure without marking the image as shared', async () => {
    const { vision, send } = fixture();
    send.mockImplementation(() => { throw new Error('Voice session unavailable'); });
    const [screen] = await vision.list();
    await vision.capture(screen.token);
    vision.share(vision.status.revision);
    expect(vision.status).toMatchObject({ state: 'idle', message: expect.stringContaining('could not send the image') });
    expect(vision.preview(vision.status.revision)).toBeNull();
  });

  it('discards local context when the conversation ends or Clear is pressed', async () => {
    const { vision, sent } = fixture();
    const [screen] = await vision.list();
    await vision.capture(screen.token);
    vision.share(vision.status.revision);
    vision.clear();
    expect(vision.status).toMatchObject({ state: 'idle' });
    expect(vision.status.source).toBeUndefined();
    expect(vision.preview(vision.status.revision)).toBeNull();

    const [next] = await vision.list();
    await vision.capture(next.token);
    const review = vision.status.revision;
    vision.setSession(0);
    expect(vision.status).toMatchObject({ state: 'idle' });
    expect(() => vision.share(review)).toThrow('denied');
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
