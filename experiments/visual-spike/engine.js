import { mountVisual as mount } from '../../src/desktop/renderer/visual/engine.js';

export function mountVisual(parent, variant, read) {
  return mount(parent, variant === 'glass' ? 'phantom' : 'stark', () => {
    const frame = read();
    return { ...frame, state: frame.state || 'dormant' };
  });
}
