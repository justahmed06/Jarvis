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
  | { type: 'caption'; id: number; text: string }
  | { type: 'processing'; id: number; active: boolean }
  | { type: 'turn-ended'; id: number }
  | { type: 'clear'; id: number; reason: 'barge-in' | 'manual' | 'session-ended' };

export type Presentation = 'command' | 'companion';
export interface CockpitSnapshot {
  revision: number;
  mode: Presentation;
  expanded: boolean;
  pinned: boolean;
  visible: boolean;
  voice: DesktopSessionStatus;
  micReady: boolean;
}
export interface CockpitReader {
  getCockpit(): Promise<CockpitSnapshot>;
  onCockpit(listener: (snapshot: CockpitSnapshot) => void): () => void;
}
export interface JarvisDesktop extends CockpitReader {
  setPresentation(mode: Presentation): Promise<void>;
  openSettings(): Promise<void>;
  setCompanionExpanded(expanded: boolean): Promise<void>;
  setCompanionPinned(pinned: boolean): Promise<void>;
  closeCompanion(): Promise<void>;
  captureReady(id: number): Promise<void>;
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
    jarvisSettings?: CockpitReader;
    jarvisDesktop?: JarvisDesktop;
  }
}
