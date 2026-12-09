import type { voiceState } from '../voice-visual.js';

import { appearances } from '../../preference-types.js';
export { appearances };
export type Appearance = typeof appearances[number];
export type VisualState = ReturnType<typeof voiceState> | 'dormant';
export interface VisualInput {
  state: VisualState;
  compact: boolean;
  visible?: boolean;
  reduced?: boolean;
  quality: 'auto' | 'low' | 'high' | 'fallback';
  rings: boolean;
  wave: boolean;
  level(): number;
}

export interface VisualFrame {
  phase: number;
  energy: number;
  inward: number;
  scan: number;
  light: number;
  detail: number;
  compact: boolean;
  rings: boolean;
  wave: boolean;
  history: Float32Array;
}
