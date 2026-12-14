export const appearances = ['stark', 'aura', 'phantom', 'eclipse'] as const;
export const motions = ['system', 'enabled', 'reduced'] as const;
export const qualities = ['auto', 'low', 'high'] as const;
export const voices = ['Charon', 'Orus', 'Algieba', 'Kore', 'Aoede'] as const;
export const personalities = ['jarvis', 'concise', 'conversational', 'custom'] as const;
export const PERSONALITY_LIMIT = 400;

export interface MicrophoneChoice { id: string; label: string }

export interface Preferences {
  appearance: typeof appearances[number];
  motion: typeof motions[number];
  quality: typeof qualities[number];
  voice: typeof voices[number];
  personality: typeof personalities[number];
  instructions: string;
  microphone: MicrophoneChoice | null;
  captions: boolean;
  companionPinned: boolean;
  companionExpanded: boolean;
  /** Operation Execution: offer approval-gated app launching to Gemini from the next session. Off by default. */
  actions: boolean;
}

export interface AudioDiagnostics {
  playbackLatencyMs?: number;
  queuedMs: number;
  peakQueuedMs: number;
  peakReservedBytes: number;
  reservedBytes: number;
  underruns: number;
  longestGapMs: number;
  queuedUnderruns: number;
  lateAudioUnderruns: number;
  droppedChunks: number;
  /** Worklet overflow: captured frames lost because the bounded queue was full. */
  droppedMicFrames: number;
  capturedMicFrames: number;
  /** Frames main handed to the provider. */
  sentMicFrames: number;
  /** Frames main declined (stale session, mute, rate budget, transport failure). */
  rejectedMicFrames: number;
  /** Frames the renderer received after mute, Stop or an epoch change and did not offer to main. */
  suppressedMicFrames: number;
  /** Queued frames the worklet discarded on mute or Stop. */
  flushedMicFrames: number;
  /** Frames sent to main that it has not yet answered. Nonzero after Stop means the totals above are incomplete. */
  pendingMicFrames: number;
  overflowTurns: number;
  manualInterruptions: number;
}

export interface PanelStatus {
  microphones: MicrophoneChoice[];
  diagnostic?: AudioDiagnostics;
  visual?: { backend: 'canvas' | 'webgl' | 'unavailable'; tier: number; motion: 'active' | 'reduced' | 'dormant' | 'hidden' };
}
