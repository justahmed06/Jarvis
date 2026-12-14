import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderCapture } from '../desktop/renderer/screen-context.js';
import { VisionController, type CaptureImage } from '../desktop/vision.cjs';

// P1 — a preview that was decoded but never drawn must not authorize Share.
const bitmap = () => ({ width: 1024, height: 663, close: vi.fn() });
let decoded: ReturnType<typeof bitmap>[];

beforeEach(() => {
  decoded = [];
  vi.stubGlobal('createImageBitmap', vi.fn(async () => { const b = bitmap(); decoded.push(b); return b; }));
});
afterEach(() => vi.unstubAllGlobals());

function canvas(context: (() => unknown) | null) {
  const draws: unknown[] = [];
  const element = {
    width: 0, height: 0, isConnected: true,
    getContext: vi.fn((type: string) => type === '2d' && context ? context() : null),
  };
  const twoD = () => ({ drawImage: (image: unknown) => draws.push(image), isContextLost: () => false });
  return { element: element as unknown as HTMLCanvasElement, draws, twoD, raw: element };
}

const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

it('rejects when the review canvas has no 2D context, after decoding succeeded', async () => {
  const target = canvas(null);
  await expect(renderCapture(jpeg, () => target.element)).rejects.toThrow(/canvas/);
  expect(decoded).toHaveLength(1);
  expect(decoded[0].close).toHaveBeenCalled();
  expect(target.raw.getContext).toHaveBeenCalledWith('2d');
});

it('rejects when the 2D context is lost while drawing', async () => {
  const target = canvas(() => ({ drawImage() {}, isContextLost: () => true }));
  await expect(renderCapture(jpeg, () => target.element)).rejects.toThrow(/lost/);
});

it('rejects when drawing throws, and closes the bitmap', async () => {
  const target = canvas(() => ({ drawImage() { throw new DOMException('closed', 'InvalidStateError'); } }));
  await expect(renderCapture(jpeg, () => target.element)).rejects.toThrow();
  expect(decoded[0].close).toHaveBeenCalled();
});

it('resolves only with a sized canvas that received the bitmap', async () => {
  const target = canvas(null);
  const context = target.twoD();
  target.raw.getContext.mockImplementation(() => context);
  await expect(renderCapture(jpeg, () => target.element)).resolves.toBe(target.element);
  expect(target.draws).toEqual([decoded[0]]);
  expect([target.raw.width, target.raw.height]).toEqual([1024, 663]);
});

it('resolves without a canvas when the preview unmounted during decode', async () => {
  await expect(renderCapture(jpeg, () => undefined)).resolves.toBeUndefined();
});

it('issues no grant and submits no image to the provider after a failed render', async () => {
  const pixels: CaptureImage = {
    isEmpty: () => false, getSize: () => ({ width: 1024, height: 663 }), resize: () => pixels,
    toJPEG: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    toBitmap: () => Buffer.alloc(4096 * 4, 0x80),
  };
  const send = vi.fn();
  const vision = new VisionController({
    listSources: async ({ types }) => types[0] === 'screen' ? [{ id: 'screen:0:0', name: 'Synthetic display', thumbnail: pixels }] : [],
    excludedIds: () => [], protect: () => {}, send, changed: () => {},
  });
  vision.setSession(1);
  await vision.capture((await vision.list())[0].token);
  const { revision } = vision.status;
  const url = vision.preview(revision)!;
  // The renderer's ready path: request a grant only after renderCapture resolved.
  const requestGrant = vi.fn(() => vision.previewReady(revision));
  const target = canvas(null);
  await renderCapture(url, () => target.element).then(drawn => { if (drawn) requestGrant(); }, () => {});
  expect(requestGrant).not.toHaveBeenCalled();
  expect(() => vision.share(revision, crypto.randomUUID())).toThrow('denied');
  expect(send).not.toHaveBeenCalled();
  expect(vision.status.state).toBe('review');
  // Retry with a working canvas is recoverable: fetch, draw, grant, explicit Share.
  const retry = canvas(null);
  const context = retry.twoD();
  retry.raw.getContext.mockImplementation(() => context);
  const again = vision.preview(revision)!;
  await renderCapture(again, () => retry.element).then(drawn => { if (drawn) vision.share(revision, requestGrant()); });
  expect(send).toHaveBeenCalledTimes(1);
});
