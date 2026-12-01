export interface DesktopSessionStatus {
  provider: 'disconnected' | 'connecting' | 'live' | 'error';
  model: string;
  id: number;
  muted: boolean;
  turns: number;
  interruptions: number;
  message?: string;
}

export type VoiceEvent =
  | { type: 'status'; status: DesktopSessionStatus }
  | { type: 'audio'; id: number; pcm: Uint8Array }
  | { type: 'clear'; id: number };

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
