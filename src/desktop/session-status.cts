import type { PanelStatus, Preferences } from './preference-types.js';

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

export type VisionKind = 'screen' | 'window';
export type VisionState = 'idle' | 'choosing' | 'capturing' | 'review' | 'shared';
export interface VisionSourceSummary { name: string; kind: VisionKind }
export interface VisionStatus {
  state: VisionState;
  revision: number;
  source?: VisionSourceSummary;
  width?: number;
  height?: number;
  bytes?: number;
  message?: string;
}
export interface VisionSource extends VisionSourceSummary {
  token: string;
  thumbnail?: string;
}
export interface CockpitSnapshot {
  revision: number;
  mode: Presentation;
  expanded: boolean;
  pinned: boolean;
  visible: boolean;
  voice: DesktopSessionStatus;
  micReady: boolean;
  preferences: Preferences;
  preferenceWarning: boolean;
  panelVisible: boolean;
  transcribing: boolean;
  vision: VisionStatus;
}
export interface CockpitReader {
  getCockpit(): Promise<CockpitSnapshot>;
  onCockpit(listener: (snapshot: CockpitSnapshot) => void): () => void;
}
export interface JarvisDesktop extends CockpitReader {
  saveAppearance(appearance: Preferences['appearance']): Promise<void>;
  saveMotion(motion: Preferences['motion']): Promise<void>;
  useDefaultMicrophone(): Promise<void>;
  reportPanelStatus(status: PanelStatus): Promise<void>;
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
  /** Resolves true when main handed the frame to the provider. */
  sendVoiceAudio(id: number, pcm: Uint8Array): Promise<boolean>;
  onVoiceEvent(listener: (event: VoiceEvent) => void): () => void;
  listVisionSources(): Promise<VisionSource[]>;
  captureVision(token: string): Promise<void>;
  visionPreviewReady(revision: number): Promise<string>;
  shareVision(revision: number, grant: string): Promise<void>;
  cancelVision(): Promise<void>;
  clearVision(): Promise<void>;
  getVisionPreview(revision: number): Promise<string | null>;
  /** Revokes any preview grant and closes a picker when Live Context is hidden. */
  concealVision(): Promise<void>;
}

export interface JarvisSettings extends CockpitReader {
  savePreferences(patch: Partial<Preferences>): Promise<void>;
  resetPreferences(): Promise<void>;
  getPanelStatus(): Promise<PanelStatus>;
  onPanelStatus(listener: (status: PanelStatus) => void): () => void;
}

declare global {
  interface Window {
    jarvisSettings?: JarvisSettings;
    jarvisDesktop?: JarvisDesktop;
  }
}
