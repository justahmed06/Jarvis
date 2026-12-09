import { useCallback, useLayoutEffect, useRef } from 'react';
import { mountVisual } from './engine.js';
import { appearances, type Appearance, type VisualState } from './types.js';
import type { PanelStatus, Preferences } from '../../preference-types.js';

interface OrbInput {
  appearance: Appearance;
  state: VisualState;
  compact: boolean;
  visible: boolean;
  reset: number;
  level: () => number;
  reduced: boolean;
  quality: Preferences['quality'];
  onStatus: (status: NonNullable<PanelStatus['visual']>) => void;
}

// React owns the slot in each layout. The visual engine owns its canvas, so
// native presentation moves keep the same drawing context and clock.
export function useAppearance(input: OrbInput) {
  const slot = useRef<HTMLDivElement>(null);
  const latest = useRef(input);
  const engine = useRef<ReturnType<typeof mountVisual> | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    slot.current = element;
    if (element) engine.current?.attach(element);
  }, []);

  useLayoutEffect(() => { latest.current = input; }, [input]);

  useLayoutEffect(() => {
    if (!slot.current) return;
    const visual = mountVisual(slot.current, input.appearance, () => ({
      state: latest.current.state,
      compact: latest.current.compact,
      visible: latest.current.visible,
      level: () => latest.current.level(),
      reduced: latest.current.reduced,
      quality: latest.current.quality, rings: true, wave: true,
    }), true, status => latest.current.onStatus(status));
    engine.current = visual;
    return () => {
      engine.current = null;
      visual.dispose();
    };
  }, [input.appearance]);

  useLayoutEffect(() => {
    engine.current?.clear();
  }, [input.reset, input.visible, input.reduced]);
  useLayoutEffect(() => {
    engine.current?.redraw();
  }, [input.state, input.compact, input.visible, input.reset, input.reduced, input.quality]);
  return <div ref={attach} className="orb" data-appearance={input.appearance}
    data-state={input.state} aria-hidden="true"/>;
}

export function AppearanceSelect({ value, onChange }: {
  value: Appearance;
  onChange(appearance: Appearance): void;
}) {
  return <label className="appearance-control">
    <span>Appearance</span>
    <select value={value} onChange={event => {
      const selected = appearances.find(appearance => appearance === event.target.value);
      if (selected) onChange(selected);
    }}>
      {appearances.map(appearance => <option value={appearance} key={appearance}>
        {appearance[0].toUpperCase() + appearance.slice(1)}
      </option>)}
    </select>
  </label>;
}
