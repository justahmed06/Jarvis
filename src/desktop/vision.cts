import { randomUUID } from 'node:crypto';
import type { VisionKind, VisionSource, VisionSourceSummary, VisionStatus } from './session-status.cjs';

// The subset of Electron's NativeImage that capture needs. Tests supply plain objects.
export interface CaptureImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): CaptureImage;
  toJPEG(quality: number): Buffer;
  toBitmap(): Buffer;
}
export interface CaptureSource { id: string; name: string; thumbnail: CaptureImage }
export type ListSources = (options: { types: VisionKind[]; thumbnailSize: { width: number; height: number } }) => Promise<CaptureSource[]>;

export const VISION_LIMITS = {
  maxSources: 32,
  offerMs: 60_000,
  timeoutMs: 5_000,
  maxEdge: 1280,
  minEdge: 64,
  minFittedEdge: 32,
  maxInputEdge: 16_384,
  maxBytes: 1024 * 1024,
  stepDownBytes: 768 * 1024,
  thumbnail: { width: 320, height: 180 },
  thumbnailBytes: 48 * 1024,
  nameLength: 120,
} as const;

export const VISION_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A request the controller refuses outright: wrong state, stale revision or unknown token. */
export class VisionRequestError extends Error {}
class CaptureError extends Error {}
class TimeoutError extends Error {}

type Capture = { jpeg: Buffer; source: VisionSourceSummary; width: number; height: number; session: number };
type Offer = { session: number; expires: number; sources: Map<string, { id: string; summary: VisionSourceSummary }> };

export interface VisionOptions {
  listSources: ListSources;
  /** Media source ids of Jarvis's own windows, never offered for capture. */
  excludedIds: () => string[];
  /** Hides Jarvis's windows from screen capture while enabled. */
  protect: (enabled: boolean) => void;
  /** Sends the JPEG to the live provider session. Throws if the session does not accept it. */
  send: (jpeg: Buffer) => void;
  changed: () => void;
  now?: () => number;
  timeoutMs?: number;
}

export function sanitizeSourceName(name: unknown, fallback: string): string {
  const text = typeof name === 'string' ? name.replace(/\p{C}+/gu, ' ').replace(/\s+/g, ' ').trim() : '';
  return Array.from(text || fallback).slice(0, VISION_LIMITS.nameLength).join('');
}

/** True when every sampled pixel is near black, as Windows returns for protected or minimized content. */
export function isBlank(image: CaptureImage): boolean {
  const bitmap = image.toBitmap();
  const pixels = Math.floor(bitmap.length / 4);
  if (!pixels) return true;
  const step = Math.max(1, Math.floor(pixels / 4096));
  for (let pixel = 0; pixel < pixels; pixel += step) {
    const i = pixel * 4;
    if (bitmap[i] > 12 || bitmap[i + 1] > 12 || bitmap[i + 2] > 12) return false;
  }
  return true;
}

export function encodeCapture(image: CaptureImage): { jpeg: Buffer; width: number; height: number } {
  if (image.isEmpty()) throw new CaptureError('Windows returned no image for that source. Try the full screen or another window.');
  const size = image.getSize();
  if (!(size.width >= VISION_LIMITS.minEdge && size.height >= VISION_LIMITS.minEdge)) throw new CaptureError('That source is too small to share.');
  if (size.width > VISION_LIMITS.maxInputEdge || size.height > VISION_LIMITS.maxInputEdge) throw new CaptureError('That source is too large to share.');
  const scale = Math.min(1, VISION_LIMITS.maxEdge / Math.max(size.width, size.height));
  const fitted = scale < 1
    ? image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: 'good' })
    : image;
  const { width, height } = fitted.getSize();
  if (width < VISION_LIMITS.minFittedEdge || height < VISION_LIMITS.minFittedEdge
    || width > VISION_LIMITS.maxEdge || height > VISION_LIMITS.maxEdge) throw new CaptureError('That source is too narrow to share.');
  if (isBlank(fitted)) {
    throw new CaptureError('That source appears blank, which happens with minimized or protected windows. Try the full screen or another window.');
  }
  let jpeg = fitted.toJPEG(80);
  if (jpeg.length > VISION_LIMITS.stepDownBytes) jpeg = fitted.toJPEG(65);
  if (jpeg.length > VISION_LIMITS.maxBytes) throw new CaptureError('That image is too detailed to share. Try a smaller window.');
  return { jpeg, width, height };
}

const dataUrl = (jpeg: Buffer) => 'data:image/jpeg;base64,' + jpeg.toString('base64');

/**
 * Main-process owner of explicit still capture. Only the current live voice session can capture or share,
 * the renderer only ever holds expiring tokens, and nothing is written to disk.
 */
export class VisionController {
  private current: VisionStatus = { state: 'idle', revision: 0 };
  private session = 0;
  private generation = 0;
  private offer?: Offer;
  private pending?: Capture;
  private shared?: Capture;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: VisionOptions) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? VISION_LIMITS.timeoutMs;
  }

  get status(): VisionStatus {
    return { ...this.current, source: this.current.source && { ...this.current.source } };
  }

  /** Context belongs to one live conversation. A new, ended or failed session discards it. */
  setSession(id: number) {
    if (id === this.session) return;
    this.session = id;
    const visible = this.current.state !== 'idle' || this.current.message !== undefined;
    this.discard();
    if (visible) this.update({ state: 'idle' });
  }

  async list(): Promise<VisionSource[]> {
    if (!this.session) throw new VisionRequestError('Start voice before sharing a screen.');
    if (this.current.state === 'capturing') throw new VisionRequestError('A capture is already in progress.');
    const generation = ++this.generation;
    this.offer = undefined;
    this.pending = undefined;
    this.update({ state: 'choosing' });
    let found: CaptureSource[];
    try {
      found = await this.withTimeout(this.options.listSources({ types: ['screen', 'window'], thumbnailSize: VISION_LIMITS.thumbnail }));
    } catch {
      if (generation === this.generation) this.fail('Jarvis could not list screens and windows. Try again.');
      throw new VisionRequestError('Sources unavailable');
    }
    if (generation !== this.generation) throw new VisionRequestError('Source selection ended');
    const excluded = new Set(this.options.excludedIds());
    const sources: Offer['sources'] = new Map();
    const offered: VisionSource[] = [];
    let screens = 0;
    for (const source of found) {
      const kind: VisionKind | undefined = source.id.startsWith('screen:') ? 'screen' : source.id.startsWith('window:') ? 'window' : undefined;
      if (kind === 'screen') screens++;
      if (!kind || excluded.has(source.id) || source.thumbnail.isEmpty()) continue;
      const summary = { name: sanitizeSourceName(source.name, kind === 'screen' ? `Screen ${screens}` : 'Untitled window'), kind };
      const token = randomUUID();
      const thumbnail = source.thumbnail.toJPEG(70);
      sources.set(token, { id: source.id, summary });
      offered.push({ ...summary, token, thumbnail: thumbnail.length <= VISION_LIMITS.thumbnailBytes ? dataUrl(thumbnail) : undefined });
      if (offered.length === VISION_LIMITS.maxSources) break;
    }
    if (!offered.length) {
      this.fail('No screens or windows are available to share.');
      throw new VisionRequestError('No sources');
    }
    this.offer = { session: this.session, expires: this.now() + VISION_LIMITS.offerMs, sources };
    return offered;
  }

  async capture(token: string): Promise<void> {
    const offer = this.offer;
    const selected = offer?.sources.get(token);
    if (this.current.state !== 'choosing' || !offer || !selected || offer.session !== this.session) {
      throw new VisionRequestError('Vision request denied');
    }
    this.offer = undefined;
    if (this.now() > offer.expires) {
      this.fail('That selection expired. Choose a screen or window again.');
      return;
    }
    const generation = ++this.generation;
    const { kind } = selected.summary;
    this.update({ state: 'capturing', source: selected.summary });
    let found: CaptureSource[];
    try {
      if (kind === 'screen') this.options.protect(true);
      found = await this.withTimeout(this.options.listSources({
        types: [kind], thumbnailSize: { width: VISION_LIMITS.maxEdge, height: VISION_LIMITS.maxEdge },
      }));
    } catch (error) {
      if (generation === this.generation) {
        this.fail(error instanceof TimeoutError ? 'Capturing took too long. Try again.' : 'Jarvis could not capture that source. Try again.');
      }
      return;
    } finally {
      if (kind === 'screen') this.options.protect(false);
    }
    if (generation !== this.generation) return;
    const source = found.find(candidate => candidate.id === selected.id);
    if (!source) return this.fail('That screen or window is no longer available. Choose another.');
    let encoded: ReturnType<typeof encodeCapture>;
    try {
      encoded = encodeCapture(source.thumbnail);
    } catch (error) {
      return this.fail(error instanceof CaptureError ? error.message : 'Jarvis could not prepare that image.');
    }
    this.pending = { ...encoded, source: selected.summary, session: this.session };
    this.update({ state: 'review', source: selected.summary, width: encoded.width, height: encoded.height, bytes: encoded.jpeg.length });
  }

  share(revision: number) {
    const capture = this.pending;
    if (this.current.state !== 'review' || revision !== this.current.revision || !capture || !this.session || capture.session !== this.session) {
      throw new VisionRequestError('Vision request denied');
    }
    const generation = ++this.generation;
    try {
      this.options.send(capture.jpeg);
    } catch {
      // A transport failure can already have ended the session and discarded context.
      this.pending = undefined;
      this.update({ ...this.base(), message: 'Jarvis could not send the image to Gemini. Start voice again if the conversation ended.' });
      return;
    }
    if (generation !== this.generation) return;
    this.pending = undefined;
    this.shared = capture;
    this.update(this.base());
  }

  cancel() {
    if (!['choosing', 'capturing', 'review'].includes(this.current.state)) return;
    this.generation++;
    this.offer = undefined;
    this.pending = undefined;
    this.update(this.base());
  }

  /** Removes Jarvis's local copy. It cannot remove what the provider already received. */
  clear() {
    if (this.current.state === 'idle' && this.current.message === undefined) return;
    this.discard();
    this.update({ state: 'idle' });
  }

  preview(revision: number): string | null {
    if (revision !== this.current.revision) return null;
    const capture = this.current.state === 'review' ? this.pending : this.current.state === 'shared' ? this.shared : undefined;
    return capture ? dataUrl(capture.jpeg) : null;
  }

  private base(): Omit<VisionStatus, 'revision'> {
    const shared = this.shared;
    return shared
      ? { state: 'shared', source: shared.source, width: shared.width, height: shared.height, bytes: shared.jpeg.length }
      : { state: 'idle' };
  }

  private fail(message: string) {
    this.offer = undefined;
    this.pending = undefined;
    this.update({ ...this.base(), message });
  }

  private discard() {
    this.generation++;
    this.offer = undefined;
    this.pending = undefined;
    this.shared = undefined;
  }

  private update(next: Omit<VisionStatus, 'revision'>) {
    this.current = { ...next, revision: this.current.revision + 1 };
    this.options.changed();
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new TimeoutError()), this.timeoutMs);
      promise.then(
        value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); },
      );
    });
  }
}
