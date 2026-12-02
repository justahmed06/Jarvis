export interface DesktopSessionStatus {
  provider: 'disconnected' | 'connecting' | 'live' | 'error';
  model: string;
  voice: string;
  id: number;
  muted: boolean;
  turns: number;
  interruptions: number;
  message?: string;
}

export type VoiceEvent =
  | { type: 'status'; status: DesktopSessionStatus }
  | { type: 'audio'; id: number; pcm: Uint8Array }
  | { type: 'turn-ended'; id: number }
  | { type: 'clear'; id: number; reason: 'barge-in' | 'manual' | 'session-ended' };

export interface JarvisDesktop {
  getSessionStatus(): Promise<DesktopSessionStatus>;
  startVoice(): Promise<void>;
  stopVoice(): Promise<void>;
  muteVoice(id: number, muted: boolean): Promise<void>;
  interruptVoice(id: number): Promise<void>;
  sendVoiceAudio(id: number, pcm: Uint8Array): Promise<void>;
  onVoiceEvent(listener: (event: VoiceEvent) => void): () => void;
}

declare global {
  interface Window {
    jarvisDesktop?: JarvisDesktop;
  }
}
