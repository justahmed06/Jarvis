import { useEffect, useState } from 'react';
import type { CockpitReader, CockpitSnapshot } from '../session-status.cjs';

export function useCockpit(reader?: CockpitReader) {
  const [snapshot, setSnapshot] = useState<CockpitSnapshot>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!reader) { setUnavailable(true); return; }
    let mounted = true;
    const accept = (next: CockpitSnapshot) => {
      if (mounted) setSnapshot(previous => !previous || next.revision > previous.revision ? next : previous);
    };
    const unsubscribe = reader.onCockpit(accept);
    void reader.getCockpit().then(accept, () => { if (mounted) setUnavailable(true); });
    return () => { mounted = false; unsubscribe(); };
  }, [reader]);
  return { snapshot, unavailable };
}
