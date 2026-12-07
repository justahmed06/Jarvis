import React from 'react';
import { createRoot } from 'react-dom/client';
import { Orb } from '../../src/desktop/renderer/orb';
import { Fixture } from './fixture';
import { mountVisual } from './engine';
import './style.css';

const $ = id => document.getElementById(id);
const variant = new URLSearchParams(location.search).get('variant');
const fixture = new Fixture();
let compact = false, context = false, epoch = 0;
let nativeVisible = true;
const visual = document.querySelector('.visual');
const read = () => ({
  state: $('state').value, quality: $('quality').value, reduced: $('motion').value === 'reduced',
  visible: nativeVisible, compact: compact || context, rings: $('rings').checked, wave: $('wave').checked, level: () => fixture.level()
});
function baseline() {
  const root = createRoot(visual);
  let frames = 0, last, intervals = [], measuring = false, timer;
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function(...args) {
    if (this.canvas.classList.contains('orb')) {
      const now = performance.now(); if (measuring && last !== undefined) intervals.push(now - last);
      frames++; last = now;
    }
    return clear.apply(this, args);
  };
  function render() {
    const s = read();
    root.render(<Orb state={s.state === 'dormant' ? 'disconnected' : s.state} level={fixture.level()} compact={s.compact} />);
  }
  function redraw() {
    clearInterval(timer); render();
    if (!document.hidden && fixture.source) timer = setInterval(render, 40);
  }
  document.addEventListener('visibilitychange', redraw);
  return { redraw, clear() { }, measure(on) { measuring = on; intervals = []; }, stats: () => ({ frames, intervals, backend: 'Production Canvas 2D', pixels: visual.querySelector('canvas')?.width }) };
}
const engine = variant === 'baseline' ? baseline() : mountVisual(visual, variant, read);
window.labWindow.onVisibility(visible => {
  if (nativeVisible !== visible) { nativeVisible = visible; engine.clear(); engine.redraw(); }
});
function refresh() {
  $('stateName').textContent = $('state').value;
  $('play').textContent = fixture.source ? 'Pause fixture' : 'Play fixture';
  $('backend').textContent = engine.stats().backend + ' · deterministic PCM';
  $('context').textContent = context ? 'Hide context' : 'Show context';
  engine.redraw();
}
async function play() {
  const token = ++epoch;
  await fixture.play();
  if (token !== epoch) return;
  if (!['listening', 'speaking'].includes($('state').value)) $('state').value = 'speaking';
  refresh();
}
function pause(reset = false) {
  ++epoch;
  fixture.pause(reset);
  engine.clear();
  refresh();
}
function setState(value) {
  $('state').value = value;
  if (!['speaking', 'listening'].includes(value)) pause(true);
  else refresh();
}
async function action(name) {
  const result = await window.labWindow.action(name);
  compact = result.compact;
  document.body.classList.toggle('compact', compact);
  document.body.classList.toggle('expanded', compact && result.expanded);
  $('expand').setAttribute('aria-label', result.expanded ? 'Collapse controls' : 'Expand controls');
  $('pin').hidden = !compact;
  $('pin').setAttribute('aria-pressed', String(result.pinned));
  $('pin').textContent = result.pinned ? 'Unpin' : 'Pin';
  refresh();
}
function toggleContext() {
  context = !context;
  document.body.classList.toggle('has-context', context);
  document.querySelector('.context').hidden = !context;
  refresh();
}
document.body.dataset.variant = variant;
document.querySelector('h1').textContent = ({ hud: 'Radial speech display', glass: 'Liquid glass', baseline: 'Production orb' })[variant];
$('play').onclick = () => fixture.source ? pause() : play();
$('interrupt').onclick = () => { pause(true); setState('listening'); };
$('restart').onclick = async () => { pause(true); await play(); };
$('state').onchange = () => setState($('state').value);
$('quality').onchange = () => { engine.resetQuality?.(); refresh(); };
$('motion').onchange = () => { document.body.classList.toggle('reduced', read().reduced); refresh(); };
$('context').onclick = toggleContext;
for (const [id, name] of Object.entries({ compact: 'float', restore: 'restore', expand: 'expand', pin: 'pin', close: 'close' })) $(id).onclick = () => action(name);
for (const id of ['rings', 'wave']) $(id).onchange = refresh;
window.study = {
  engine, play, pause, setState, action, toggleContext, position: () => fixture.position,
  elapsed: () => fixture.source ? fixture.context.currentTime - fixture.start : 0,
  visible: () => nativeVisible,
};
refresh();
