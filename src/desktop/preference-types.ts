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
  droppedMicFrames: number;
  overflowTurns: number;
  manualInterruptions: number;
}

export interface PanelStatus {
  microphones: MicrophoneChoice[];
  diagnostic?: AudioDiagnostics;
  visual?: { backend: 'canvas' | 'webgl' | 'unavailable'; tier: number; motion: 'active' | 'reduced' | 'dormant' | 'hidden' };
}
