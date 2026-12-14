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
export interface CaptureSource { id: string; display_id?: string; name: string; thumbnail: CaptureImage }
export type ListSources = (options: { types: VisionKind[]; thumbnailSize: { width: number; height: number } }) => Promise<CaptureSource[]>;

export const VISION_LIMITS = {
  maxSources: 32,
  offerMs: 60_000,
  timeoutMs: 5_000,
  /** Part of the picker deadline kept for the displays when window enumeration stalls. */
  windowReserveMs: 1_000,
  maxEdge: 1280,
  windowEdge: 1024, // Windows materializes every window at this size (AC2).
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
type Offer = { session: number; expires: number; sources: Map<string, { id: string; name: string; display?: string; summary: VisionSourceSummary }> };

export interface VisionOptions {
  listSources: ListSources;
  /** Media source ids of Jarvis's own windows, never offered for capture. */
  excludedIds: () => string[];
  /** Hides Jarvis's windows from screen capture while enabled. */
  protect: (enabled: boolean) => void;
  settle?: () => Promise<void>;
  yieldToVoice?: () => Promise<void>;
  /** Sends the JPEG to the live provider session. Throws if the session does not accept it. */
  send: (jpeg: Buffer) => void | 'rate-limited';
  changed: () => void;
  now?: () => number;
  timeoutMs?: number;
  /**
   * Individual window capture is offered only while this returns true. The
   * December beta never sets it: production shares whole displays only,
   * because native window enumeration can block the main process for seconds.
   */
  windowCapture?: () => boolean;
}

/**
 * Production source listing for the December beta: whole displays only. Any
 * request for another kind is refused before it reaches the native capturer.
 */
export function displaysOnly(listSources: ListSources): ListSources {
  return options => options.types.length === 1 && options.types[0] === 'screen'
    ? listSources(options)
    : Promise.reject(new VisionRequestError('Window capture is unavailable in this beta'));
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
  if (image.isEmpty()) throw new CaptureError('Windows returned no image for that source. Try again or choose another source.');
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
    throw new CaptureError('That source appears blank, which happens with minimized or protected content. Try again or choose another source.');
  }
  let jpeg = fitted.toJPEG(80);
  if (jpeg.length > VISION_LIMITS.stepDownBytes) jpeg = fitted.toJPEG(65);
  if (jpeg.length > VISION_LIMITS.maxBytes) throw new CaptureError('That image is too detailed to share. Try a smaller window.');
  return { jpeg, width, height };
}

const dataUrl = (jpeg: Buffer) => 'data:image/jpeg;base64,' + jpeg.toString('base64');

/**
 * Main-process owner of explicit still capture. Only the current live voice session can capture or share,
 * the renderer receives local previews and opaque tokens, and nothing is written to disk.
 */
export class VisionController {
  private current: VisionStatus = { state: 'idle', revision: 0 };
  private session = 0;
  private generation = 0;
  private offer?: Offer;
  private expiry?: ReturnType<typeof setTimeout>;
  private image?: Capture;
  private shared?: Omit<VisionStatus, 'revision'>;
  private fetched = false;
  private grant?: string;
  private locked = false;
  private protecting = false;
  /** Settles, never rejects, when the outstanding native request completes. */
  private native?: Promise<void>;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: VisionOptions) {
    this.now = options.now ?? (() => performance.now());
    this.timeoutMs = options.timeoutMs ?? VISION_LIMITS.timeoutMs;
  }

  get status(): VisionStatus {
    return { ...this.current, source: this.current.source && { ...this.current.source } };
  }

  setSession(id: number) {
    if (id === this.session) return;
    this.session = id;
    this.clear();
  }

  setLocked(locked: boolean) {
    this.locked = locked;
    if (locked) this.clear();
  }

  // A remounted reviewer must load the pixels again. Picker thumbnails are local
  // to the outgoing component, so close the offer rather than strand it.
  leaveCommand() {
    if (this.current.state === 'choosing') this.cancel();
    if (this.current.state === 'review') this.update(this.current);
  }

  private check(generation: number, deadline: number) {
    if (generation !== this.generation || this.locked) throw new VisionRequestError('Selection ended');
    if (this.now() >= deadline) throw new TimeoutError();
  }

  // Electron coalesces identical calls. A logical timeout cannot release this
  // lease: only completion of the original native promise can do that.
  private enumerate(options: Parameters<ListSources>[0], deadline: number) {
    if (this.native) throw new VisionRequestError('Capture busy');
    const request = this.options.listSources(options);
    const release = () => { if (this.native === settled) this.native = undefined; };
    const settled: Promise<void> = request.then(release, release);
    this.native = settled;
    return this.before(request, deadline);
  }

  private async before<T>(work: Promise<T>, deadline: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError()), Math.max(0, deadline - this.now()));
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  private windows() { return this.options.windowCapture?.() === true; }

  async list(): Promise<VisionSource[]> {
    if (this.locked) throw new VisionRequestError('Screen unavailable');
    if (!this.session) throw new VisionRequestError('Start voice before sharing a screen.');
    if (this.protecting || this.native || this.current.state === 'capturing') throw new VisionRequestError('Capture busy');
    this.resetSelection();
    // Preserve only the previous share description for Cancel. Never two JPEGs.
    this.image = undefined;
    const generation = this.generation;
    let deadline = this.now() + this.timeoutMs;
    // Decide once per picker. A display-only picker never asks for windows.
    const windows = this.windows();
    this.update({ state: 'choosing' });
    try {
      // Split the native batches so the desktop compositor and microphone IPC
      // can make progress between display enumeration and window thumbnails.
      const found = await this.enumerate({ types: ['screen'], thumbnailSize: VISION_LIMITS.thumbnail }, deadline);
      this.check(generation, deadline);
      await new Promise<void>(resolve => setImmediate(resolve));
      this.check(generation, deadline);
      // Windows are optional. With a content-protected window in another
      // process, Windows took 5.6 s for the window batch and blocked this
      // thread for 2.6 s at a time, so no timer could cut it short. A window
      // list that fails or returns after its share of the deadline is
      // discarded, and its native lease stays until it settles. The displays,
      // enumerated within the deadline, keep the reserve from that point to be
      // offered. Only display thumbnails are processed under that reserve.
      const reserve = Math.min(VISION_LIMITS.windowReserveMs, this.timeoutMs / 2);
      const windowDeadline = deadline - reserve;
      let partial = false;
      if (windows) try {
        if (this.now() >= windowDeadline) throw new TimeoutError();
        const windows = await this.enumerate({ types: ['window'], thumbnailSize: VISION_LIMITS.thumbnail }, windowDeadline);
        if (this.now() >= windowDeadline) throw new TimeoutError();
        found.push(...windows);
      } catch (error) {
        if (error instanceof VisionRequestError) throw error;
        partial = true;
        deadline = Math.max(deadline, this.now() + reserve);
      }
      this.check(generation, deadline);
      if (this.options.yieldToVoice) await this.options.yieldToVoice();
      this.check(generation, deadline);
      const excluded = new Set(this.options.excludedIds());
      const sources: Offer['sources'] = new Map();
      const offered: VisionSource[] = [];
      let screens = 0;
      for (const source of found) {
        const kind = source.id.startsWith('screen:') ? 'screen' : source.id.startsWith('window:') && windows ? 'window' : undefined;
        if (kind === 'screen') screens++;
        if (!kind || excluded.has(source.id) || source.thumbnail.isEmpty()) continue;
        const summary: VisionSourceSummary = { name: sanitizeSourceName(source.name, kind === 'screen' ? 'Screen ' + screens : 'Untitled window'), kind };
        const token = randomUUID();
        const thumbnail = source.thumbnail.toJPEG(70);
        sources.set(token, { id: source.id, summary, name: source.name, display: source.display_id });
        offered.push({ ...summary, token, thumbnail: thumbnail.length <= VISION_LIMITS.thumbnailBytes ? dataUrl(thumbnail) : undefined });
        if (offered.length === VISION_LIMITS.maxSources) break;
        // Give pending voice IPC a turn between synchronous thumbnail encodes.
        if (offered.length % 4 === 0) {
          await new Promise<void>(resolve => setImmediate(resolve));
          this.check(generation, deadline);
        }
      }
      this.check(generation, deadline);
      if (!offered.length) throw new CaptureError(windows ? 'No screens or windows are available to share.' : 'No displays are available to share.');
      if (partial) this.update({ state: 'choosing', message: 'Some windows could not be listed. Screens are still available.' });
      this.offer = { session: this.session, expires: this.now() + VISION_LIMITS.offerMs, sources };
      this.expiry = setTimeout(() => {
        if (generation === this.generation) this.expire();
      }, VISION_LIMITS.offerMs);
      this.expiry.unref?.();
      return offered;
    } catch (error) {
      if (generation === this.generation) this.fail(error instanceof CaptureError ? error.message
        : windows ? 'Jarvis could not list screens and windows. Try again.' : 'Jarvis could not list displays. Try again.');
      throw new VisionRequestError('Sources unavailable');
    }
  }

  private expire() {
    this.fail(this.windows() ? 'That selection expired. Choose a screen or window again.' : 'That selection expired. Choose a display again.');
  }

  async capture(token: string): Promise<void> {
    const offer = this.offer;
    const selected = offer?.sources.get(token);
    if (this.locked || this.current.state !== 'choosing' || !offer || !selected || offer.session !== this.session) {
      throw new VisionRequestError('Vision request denied');
    }
    // A window offered while window capture was available is refused, not
    // replaced by a display: the picker stays open for an explicit choice.
    if (selected.summary.kind !== 'screen' && !this.windows()) throw new VisionRequestError('Window capture is unavailable');
    this.resetSelection();
    if (this.now() >= offer.expires) return this.expire();
    const generation = this.generation;
    const deadline = this.now() + this.timeoutMs;
    const { kind } = selected.summary;
    this.update({ state: 'capturing', source: selected.summary });
    try {
      // An abandoned picker request still holds the native lease. Wait for it
      // within this capture's deadline, before protection, instead of overlapping it.
      if (this.native) await this.before(this.native, deadline);
      this.check(generation, deadline);
      let found: CaptureSource[];
      try {
        if (kind === 'screen') {
          this.protecting = true;
          this.options.protect(true);
          if (this.options.settle) await this.options.settle();
        }
        this.check(generation, deadline);
        const edge = kind === 'window' ? VISION_LIMITS.windowEdge : VISION_LIMITS.maxEdge;
        found = await this.enumerate({
          types: [kind], thumbnailSize: { width: edge, height: edge },
        }, deadline);
      } finally {
        if (kind === 'screen') {
          try { this.options.protect(false); this.protecting = false; }
          catch { throw new CaptureError('Could not restore window protection. Restart Jarvis.'); }
        }
      }
      this.check(generation, deadline);
      const source = found.find(candidate => candidate.id === selected.id);
      if (!source || this.options.excludedIds().includes(selected.id) ||
          source.name !== selected.name || source.display_id !== selected.display) {
        throw new CaptureError('That screen or window is no longer available. Choose another.');
      }
      // Return to the event loop after native thumbnail delivery, before
      // synchronous bitmap conversion and JPEG encoding.
      if (this.options.yieldToVoice) await this.options.yieldToVoice();
      this.check(generation, deadline);
      const encoded = encodeCapture(source.thumbnail);
      this.check(generation, deadline);
      this.image = { ...encoded, source: selected.summary, session: this.session };
      this.update({ state: 'review', source: selected.summary, width: encoded.width, height: encoded.height, bytes: encoded.jpeg.length });
    } catch (error) {
      if (generation !== this.generation) return;
      this.fail(error instanceof TimeoutError ? 'Capturing took too long. Try again.'
        : error instanceof CaptureError ? error.message : 'Jarvis could not capture that source. Try again.');
    }
  }

  preview(revision: number): string | null {
    if (this.locked || revision !== this.current.revision || !this.image) return null;
    if (this.image.source.kind !== 'screen' && !this.windows()) return null;
    this.grant = undefined;
    this.fetched = true;
    return dataUrl(this.image.jpeg);
  }

  // A window review or grant from before window capture became unavailable is
  // discarded rather than shared or converted.
  private refuseWindow() {
    if (!this.image || this.image.source.kind === 'screen' || this.windows()) return;
    this.fail('Window sharing is unavailable in this beta. Share a whole display instead.');
    throw new VisionRequestError('Window capture is unavailable');
  }

  previewReady(revision: number) {
    if (!this.fetched || revision !== this.current.revision || this.current.state !== 'review' || this.locked) {
      throw new VisionRequestError('Vision request denied');
    }
    this.refuseWindow();
    this.fetched = false;
    this.grant = randomUUID();
    return this.grant;
  }

  share(revision: number, grant: string) {
    const capture = this.image;
    if (!grant || grant !== this.grant || this.locked || this.current.state !== 'review' ||
        revision !== this.current.revision || !capture || !this.session || capture.session !== this.session) {
      throw new VisionRequestError('Vision request denied');
    }
    this.refuseWindow();
    this.grant = undefined;
    const generation = this.generation;
    try {
      if (this.options.send(capture.jpeg) === 'rate-limited') {
        this.update({ ...this.current, message: 'Wait one second, then press Share again.' });
        return;
      }
    } catch {
      this.image = undefined;
      this.fail('Jarvis could not send the image to Gemini. Start voice again if the conversation ended.');
      return;
    }
    if (generation !== this.generation) return;
    this.shared = { state: 'shared', source: capture.source, width: capture.width, height: capture.height, bytes: capture.jpeg.length };
    this.update(this.shared);
  }

  cancel() {
    if (!['choosing', 'capturing', 'review'].includes(this.current.state)) return;
    this.resetSelection();
    this.image = undefined;
    this.update(this.shared ?? { state: 'idle' });
  }

  clear() {
    if (this.current.state === 'idle' && !this.current.message) return;
    this.resetSelection();
    this.image = undefined;
    this.shared = undefined;
    this.update({ state: 'idle' });
  }

  private fail(message: string) {
    this.resetSelection();
    this.image = undefined;
    this.update({ ...(this.shared ?? { state: 'idle' }), message });
  }

  private resetSelection() {
    this.generation++;
    clearTimeout(this.expiry);
    this.offer = undefined;
  }

  private update(next: Omit<VisionStatus, 'revision'>) {
    this.fetched = false;
    this.grant = undefined;
    this.current = { ...next, revision: this.current.revision + 1 };
    this.options.changed();
  }
}
