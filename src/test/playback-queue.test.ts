import { describe, expect, it } from 'vitest';
import { PlaybackQueue, PLAYBACK_CHUNK_LIMIT, PLAYBACK_MEMORY_BYTES, PLAYBACK_RATE } from '../desktop/renderer/playback-queue.js';

function packet(samples: number, marker = 0) {
  const pcm = new Uint8Array(samples * 2);
  pcm[0] = marker;
  return pcm;
}

function drain(queue: PlaybackQueue, totalSamples: number) {
  const active = new Map<number, number>();
  const rendered: number[] = [];
  let peakScheduled = 0;
  for (let elapsedMs = 0; elapsedMs <= 100 + totalSamples / PLAYBACK_RATE * 1000; elapsedMs += 5) {
    const now = elapsedMs / 1000;
    for (const [id, end] of active) {
      if (end <= now) {
        queue.release(id);
        active.delete(id);
      }
    }
    let chunk = queue.takeReady(now);
    while (chunk) {
      rendered.push(chunk.pcm[0]);
      active.set(chunk.id, chunk.start + chunk.pcm.length / 2 / PLAYBACK_RATE);
      chunk = queue.takeReady(now);
    }
    peakScheduled = Math.max(peakScheduled, active.size);
  }
  return { rendered, peakScheduled };
}

describe('Gemini playback buffering', () => {
  it('plays all packets in three bursts matching the old six-second cap and 33 dropped chunks', () => {
    const queue = new PlaybackQueue();
    // 29 packets fit the previous cap at 5,834 ms including startup lead.
    // Old playback dropped the remaining 11 packets from each of these three turns.
    for (let turn = 0; turn < 3; turn++) {
      for (let chunk = 0; chunk < 40; chunk++) {
        expect(queue.enqueue(packet(4791, turn * 40 + chunk), 0, 0)).toBe(true);
      }
      queue.finishTurn();
    }
    const { rendered, peakScheduled } = drain(queue, 120 * 4791);
    expect(rendered).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(peakScheduled).toBeLessThan(4);
    expect(queue.snapshot(25)).toMatchObject({ underruns: 0, droppedChunks: 0, overflowTurns: 0, reservedBytes: 0, queuedMs: 0 });
  });

  it('holds a full 60-second burst of 20 ms PCM under the memory and packet budgets', () => {
    const queue = new PlaybackQueue();
    const samples = PLAYBACK_RATE / 50;
    for (let chunk = 0; chunk < 3000; chunk++) expect(queue.enqueue(packet(samples), 0, 0)).toBe(true);
    const { rendered, peakScheduled } = drain(queue, 3000 * samples);
    expect(rendered).toHaveLength(3000);
    expect(peakScheduled).toBeLessThan(12);
    expect(queue.snapshot(61)).toMatchObject({
      droppedChunks: 0, overflowTurns: 0, underruns: 0, reservedBytes: 0, peakReservedBytes: 7_296_000,
    });
  });

  it('keeps jittered chunks contiguous and counts only genuine in-turn underruns', () => {
    const queue = new PlaybackQueue();
    const put = (now: number) => {
      queue.enqueue(packet(480), now, now * 1000);
      return queue.takeReady(now)?.start;
    };
    expect(put(0)).toBeCloseTo(0.045);
    expect(put(0.060)).toBeCloseTo(0.065);
    expect(put(0.11)).toBeCloseTo(0.155);
    queue.finishTurn();
    expect(put(1)).toBeCloseTo(1.045);
    expect(queue.snapshot(1)).toMatchObject({ underruns: 1, lateAudioUnderruns: 1, queuedUnderruns: 0, longestGapMs: 25 });
  });

  it('schedules buffered audio ahead of a resize without moving its presentation times', () => {
    const queue = new PlaybackQueue();
    for (let chunk = 0; chunk < 30; chunk++) queue.enqueue(packet(480, chunk), 0, 0);

    function schedule(now: number, lookahead?: number) {
      const starts = [];
      let chunk = queue.takeReady(now, lookahead);
      while (chunk) {
        starts.push(chunk.start);
        chunk = queue.takeReady(now, lookahead);
      }
      return starts;
    }

    const starts = [...schedule(0), ...schedule(0.030, 0.35)];
    expect(starts.at(-1)! + 0.02).toBeGreaterThan(0.255);
    starts.push(...schedule(0.255));
    starts.forEach((start, index) => expect(start).toBeCloseTo(0.045 + index * 0.02));
    expect(queue.snapshot(0.255).underruns).toBe(0);

    queue.clear();
    expect(schedule(0.255)).toEqual([]);
  });

  it('distinguishes a missed pump deadline with audio already buffered', () => {
    const queue = new PlaybackQueue();
    for (let chunk = 0; chunk < 20; chunk++) queue.enqueue(packet(480), 0, 0);
    while (queue.takeReady(0)) { /* fill the normal schedule horizon */ }
    expect(queue.takeReady(0.216)).toBeDefined();
    expect(queue.snapshot(0.216)).toMatchObject({
      underruns: 1, queuedUnderruns: 1, lateAudioUnderruns: 0, longestGapMs: 51,
    });
  });

  it('reports saturation, retains the prefix, and rejects the rest of only that turn', () => {
    const queue = new PlaybackQueue();
    const pcm = packet(48_000, 1);
    for (let i = 0; i < 43; i++) expect(queue.enqueue(pcm, 0, 0)).toBe(true);
    expect(queue.enqueue(packet(48_000, 2), 0, 0)).toBe(false);
    expect(queue.enqueue(packet(1), 0, 0)).toBe(false);
    expect(queue.snapshot(0).reservedBytes).toBeLessThanOrEqual(PLAYBACK_MEMORY_BYTES);
    queue.finishTurn();
    expect(queue.enqueue(packet(1, 3), 0, 0)).toBe(true);
    expect(drain(queue, 43 * 48_000 + 1).rendered).toEqual([...Array(43).fill(1), 3]);
    expect(queue.snapshot(87)).toMatchObject({ overflowTurns: 1, droppedChunks: 2, reservedBytes: 0 });
  });

  it('bounds tiny packets and clears pending and scheduled data on interruption', () => {
    const queue = new PlaybackQueue();
    const pcm = packet(1);
    for (let i = 0; i < PLAYBACK_CHUNK_LIMIT; i++) expect(queue.enqueue(pcm, 0, 0)).toBe(true);
    const stale = queue.takeReady(0)!;
    expect(queue.enqueue(pcm, 0, 0)).toBe(false);
    queue.clear();
    expect(queue.nextPumpDelay(0)).toBeUndefined();
    expect(queue.takeReady(0)).toBeUndefined();
    expect(queue.snapshot(0)).toMatchObject({ queuedMs: 0, reservedBytes: 0 });
    expect(queue.enqueue(packet(480, 9), 0, 0)).toBe(true);
    queue.release(stale.id);
    expect(queue.snapshot(0).reservedBytes).toBeGreaterThan(0);
    expect(queue.takeReady(0)?.pcm[0]).toBe(9);
  });
});
