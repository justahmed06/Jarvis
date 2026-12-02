import { useEffect, useState } from 'react';
import type { CockpitReader, CockpitSnapshot } from '../session-status.cjs';

export function useCockpit(reader?: CockpitReader) {
  const [snapshot, setSnapshot] = useState<CockpitSnapshot>();
  const [initialFetchFailed, setInitialFetchFailed] = useState(false);
  useEffect(() => {
    if (!reader) return;
    let mounted = true;
    const accept = (next: CockpitSnapshot) => {
      if (mounted) setSnapshot(previous => !previous || next.revision > previous.revision ? next : previous);
    };
    const unsubscribe = reader.onCockpit(accept);
    void reader.getCockpit().then(accept, () => { if (mounted) setInitialFetchFailed(true); });
    return () => { mounted = false; unsubscribe(); };
  }, [reader]);
  return { snapshot, unavailable: !reader || (initialFetchFailed && !snapshot) };
}
