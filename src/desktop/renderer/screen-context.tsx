import { useEffect, useState } from 'react';
import { ScreenShare } from 'lucide-react';
import type { JarvisDesktop, VisionSource, VisionStatus } from '../session-status.cjs';

export const VISION_DISCLOSURE = 'Clear removes the copy Jarvis holds. It does not erase what Gemini already received, '
  + 'and Gemini may still recall this image until you Stop or Reconnect.';

type Props = { bridge?: JarvisDesktop; vision?: VisionStatus; connected: boolean };

function useVisionPreview(bridge: JarvisDesktop | undefined, vision: VisionStatus | undefined) {
  const [preview, setPreview] = useState<string>();
  const revision = vision?.revision;
  const viewable = vision?.state === 'review' || vision?.state === 'shared';
  useEffect(() => {
    if (!bridge || !viewable || revision === undefined) {
      setPreview(undefined);
      return;
    }
    let current = true;
    void bridge.getVisionPreview(revision).then(
      url => { if (current) setPreview(url ?? undefined); },
      () => { if (current) setPreview(undefined); },
    );
    return () => { current = false; };
  }, [bridge, revision, viewable]);
  return viewable ? preview : undefined;
}

const kilobytes = (bytes = 0) => Math.max(1, Math.round(bytes / 1024));

function statusText(vision: VisionStatus | undefined, connected: boolean, listed: boolean) {
  const name = vision?.source?.name ?? 'the selected source';
  switch (vision?.state ?? 'idle') {
    case 'choosing': return listed ? 'Choose a screen or window to capture.' : 'Finding screens and windows…';
    case 'capturing': return `Capturing ${name}…`;
    case 'review': return `Review the capture of ${name}. Nothing has been sent.`;
    case 'shared': return `Shared with Gemini: ${name}.`;
    case 'idle': return connected
      ? 'Nothing shared. Jarvis captures only the screen or window you choose, once.'
      : 'Start voice to share a screen or window.';
  }
}

export function ScreenContextCard({ bridge, vision, connected }: Props) {
  const [sources, setSources] = useState<VisionSource[]>();
  const [problem, setProblem] = useState('');
  const preview = useVisionPreview(bridge, vision);
  const state = vision?.state ?? 'idle';
  useEffect(() => { if (state !== 'choosing') setSources(undefined); }, [state]);
  const request = (action?: () => Promise<unknown>) => {
    setProblem('');
    void action?.().catch(() => setProblem('Jarvis could not complete that screen request. Try again.'));
  };
  const choose = () => {
    setProblem('');
    setSources(undefined);
    // Failures and cancellation are reported through the main-owned vision status.
    void bridge?.listVisionSources().then(setSources, () => setSources(undefined));
  };
  const message = vision?.message || problem;

  return <section className="context-card vision-card" aria-label="Screen context">
    <h3><ScreenShare size={14} aria-hidden="true"/>Screen context</h3>
    <p className="muted-text" role="status">{statusText(vision, connected, Boolean(sources))}</p>
    {message && <p className="vision-message" role="alert">{message}</p>}
    {state === 'choosing' && sources && <ul className="vision-sources" aria-label="Screens and windows">
      {sources.map(source => <li key={source.token}>
        <button className="vision-source" aria-label={`Capture ${source.kind}: ${source.name}`}
          onClick={() => request(() => bridge!.captureVision(source.token))}>
          {source.thumbnail ? <img src={source.thumbnail} alt=""/> : <span className="vision-thumb-missing" aria-hidden="true"/>}
          <span className="vision-source-name">{source.name}</span>
          <small>{source.kind === 'screen' ? 'Screen' : 'Window'}</small>
        </button>
      </li>)}
    </ul>}
    {preview && vision && <figure className="vision-preview">
      <img src={preview} alt={`${state === 'review' ? 'Capture awaiting review' : 'Image shared with Gemini'}: ${vision.source?.name ?? ''}`}/>
      <figcaption>{vision.width}×{vision.height} · {kilobytes(vision.bytes)} KB</figcaption>
    </figure>}
    {state === 'review' && <p className="muted-text">Share with Gemini sends this still image to Google in the current conversation.</p>}
    {state === 'shared' && <p className="muted-text vision-disclosure">{VISION_DISCLOSURE}</p>}
    <div className="vision-actions">
      {(state === 'idle' || state === 'shared') && <button className="action" disabled={!connected || !bridge} onClick={choose}>
        {state === 'shared' ? 'Share another' : 'Share screen'}
      </button>}
      {state === 'review' && vision && <button className="action primary" onClick={() => request(() => bridge!.shareVision(vision.revision))}>Share with Gemini</button>}
      {state === 'review' && <button className="action" onClick={() => request(bridge?.cancelVision)}>Discard</button>}
      {(state === 'choosing' || state === 'capturing') && <button className="action" onClick={() => request(bridge?.cancelVision)}>Cancel</button>}
      {state === 'shared' && <button className="action" title={VISION_DISCLOSURE} onClick={() => request(bridge?.clearVision)}>Clear</button>}
    </div>
  </section>;
}

export function ScreenSharedChip({ vision }: { vision?: VisionStatus }) {
  if (vision?.state !== 'shared') return null;
  return <span className="vision-chip" title={VISION_DISCLOSURE}>Screen shared</span>;
}

export function CompanionScreenStatus({ bridge, vision }: { bridge?: JarvisDesktop; vision?: VisionStatus }) {
  if (!vision || vision.state === 'idle') return null;
  const shared = vision.state === 'shared';
  const label = shared ? `Screen shared: ${vision.source?.name ?? ''}`
    : vision.state === 'review' ? 'Screen capture awaiting review in Command Center.' : 'Choosing a screen in Command Center.';
  return <div className="companion-vision">
    <span role="status">{label}</span>
    <button className="action" title={shared ? VISION_DISCLOSURE : undefined}
      onClick={() => void (shared ? bridge?.clearVision() : bridge?.cancelVision())?.catch(() => {})}>{shared ? 'Clear' : 'Cancel'}</button>
  </div>;
}
