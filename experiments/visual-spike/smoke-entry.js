import { mountVisual } from './engine';
// Loaded only by the synthetic Electron smoke process. Follow actual state and
// PCM levels exported by the persistent controller during the scheduling stress.
export function attach(variant) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:256px;height:256px;pointer-events:none;z-index:5';
  document.body.append(host);
  const engine = mountVisual(host, variant, () => {
    const orb = document.querySelector('canvas.orb');
    return {
      state: orb?.dataset.state, compact: !!document.querySelector('.companion-header'),
      quality: 'auto', rings: true, wave: true, level: () => Number(orb?.dataset.signal || 0)
    };
  });
  host.firstChild.style.cssText = 'width:100%;height:100%';
  return engine;
}
