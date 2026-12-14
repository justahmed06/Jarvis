import { useEffect, useRef, useState } from 'react';
import { ScreenShare } from 'lucide-react';
import type { JarvisDesktop, VisionSource, VisionStatus } from '../session-status.cjs';

export const VISION_DISCLOSURE = 'Clear removes the copy Jarvis holds. It does not erase what Gemini already received, '
  + 'and Gemini may still recall this image until you Stop or Reconnect.';

type Props = { bridge?: JarvisDesktop; vision?: VisionStatus; connected: boolean };

/**
 * Decodes a JPEG data URL and draws it into the canvas `target` returns. Captures
 * never become image elements: Chromium parks the encoded bytes of unused images
 * in a per-renderer temporary file, which would put screen pixels on disk (AC7).
 * The decoded ImageBitmap is drawn once and closed; the canvas holds pixels only
 * in memory. Resolves with the canvas only after a 2D context accepted the
 * bitmap, or undefined if the target went away. Rejects if nothing was drawn.
 */
export async function renderCapture(src: string, target: () => HTMLCanvasElement | null | undefined) {
  let bitmap: ImageBitmap | undefined;
  try {
    const binary = atob(src.slice(src.indexOf(',') + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const canvas = target();
    if (!canvas) return undefined;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context || !canvas.width || !canvas.height) throw new Error('Preview canvas unavailable');
    context.drawImage(bitmap, 0, 0);
    if (context.isContextLost?.()) throw new Error('Preview canvas lost');
    return canvas;
  } finally {
    bitmap?.close();
  }
}

function CaptureCanvas({ src, label, className, onReady, onError }: {
  src: string; label: string; className?: string;
  onReady?: (canvas: HTMLCanvasElement) => void; onError?: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef({ onReady, onError });
  callbacks.current = { onReady, onError };
  useEffect(() => {
    let live = true;
    void renderCapture(src, () => live ? ref.current : undefined).then(
      canvas => { if (live && canvas) callbacks.current.onReady?.(canvas); },
      () => { if (live) callbacks.current.onError?.(); });
    return () => { live = false; };
  }, [src]);
  return label ? <canvas ref={ref} className={className} role="img" aria-label={label}/>
    : <canvas ref={ref} className={className} aria-hidden="true"/>;
}

// Keyed by revision. A remount, replacement or retry starts without a grant.
function ReviewedImage({ bridge, vision, connected }: Required<Props>) {
  const [url, setUrl] = useState<string>();
  const [grant, setGrant] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const review = vision.state === 'review';
  const revision = vision.revision;
  useEffect(() => {
    let current = true;
    void bridge.getVisionPreview(revision).then(value => {
      if (!current) return;
      if (value) setUrl(value);
      else if (review) setFailed(true);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [bridge, revision, attempt, review]);

  // Share is enabled only after the reviewed pixels were decoded and drawn.
  async function drawn(canvas: HTMLCanvasElement) {
    if (!review) return;
    try {
      if (!canvas.isConnected || !canvas.width) return;
      const authorization = await bridge.visionPreviewReady(revision);
      if (canvas.isConnected) setGrant(authorization);
    } catch { if (canvas.isConnected) setFailed(true); }
  }

  return <>
    {url && !failed && <figure className="vision-preview">
      <CaptureCanvas src={url} onReady={canvas => void drawn(canvas)} onError={() => setFailed(true)}
        label={(review ? 'Capture awaiting review: ' : 'Image shared with Gemini: ') + vision.source?.name}/>
      <figcaption>{vision.width}×{vision.height} · {kilobytes(vision.bytes)} KB</figcaption>
    </figure>}
    {failed && <p role="alert">Preview unavailable. <button className="action" onClick={() => {
      setUrl(undefined); setFailed(false); setGrant(undefined); setAttempt(n => n + 1);
    }}>Retry preview</button></p>}
    {review && <>
      <p className="muted-text">Share with Gemini sends this still image to Google in the current conversation.</p>
      <div className="vision-actions">
        <button className="action primary" disabled={!grant || failed || !connected}
          onClick={() => {
            if (!grant || failed) return;
            setGrant(undefined);
            void bridge.shareVision(revision, grant).catch(() => setFailed(true));
          }}>Share with Gemini</button>
        <button className="action" onClick={() => void bridge.cancelVision().catch(() => setFailed(true))}>Discard</button>
      </div>
    </>}
  </>;
}

const kilobytes = (bytes = 0) => Math.max(1, Math.round(bytes / 1024));

function statusText(vision: VisionStatus | undefined, connected: boolean, listed: boolean) {
  const name = vision?.source?.name ?? 'the selected source';
  switch (vision?.state ?? 'idle') {
    case 'choosing': return listed ? 'Choose a whole display to capture. Window sharing is unavailable in this beta.' : 'Finding displays…';
    case 'capturing': return `Capturing ${name}…`;
    case 'review': return `Review the capture of ${name}. Nothing has been sent.`;
    case 'shared': return `Shared with Gemini: ${name}.`;
    case 'idle': return connected
      ? 'Nothing shared. This beta shares whole displays only, never single windows. The picker creates local thumbnails. Only a reviewed capture can be sent.'
      : 'Start voice to share a display.';
  }
}

export function ScreenContextCard({ bridge, vision, connected, visible }: Props & { visible: boolean }) {
  const [sources, setSources] = useState<VisionSource[]>();
  const [problem, setProblem] = useState('');

  const state = vision?.state ?? 'idle';
  useEffect(() => { if (state !== 'choosing') setSources(undefined); }, [state]);
  // Hiding Live Context unmounts the preview, so main must also forget any grant
  // it issued for that preview and close an open picker. Reopening fetches anew.
  const pending = state === 'review' || state === 'choosing';
  useEffect(() => {
    if (!visible && pending) void bridge?.concealVision().catch(() => {});
  }, [bridge, visible, pending]);
  const request = (action?: () => Promise<unknown>) => {
    setProblem('');
    void action?.().catch(() => setProblem('Jarvis could not complete that screen request. Try again.'));
  };
  const choose = () => {
    setProblem('');
    setSources(undefined);
    void bridge?.listVisionSources().then(setSources, () => setProblem('Capture unavailable or busy. Try again.'));
  };
  const message = vision?.message || problem;

  return <section className="context-card vision-card" aria-label="Screen context">
    <h3><ScreenShare size={14} aria-hidden="true"/>Screen context</h3>
    <p className="muted-text" role="status">{statusText(vision, connected, Boolean(sources))}</p>
    {message && <p className="vision-message" role="alert">{message}</p>}
    {state === 'choosing' && sources && <ul className="vision-sources" aria-label="Displays">
      {sources.map(source => <li key={source.token}>
        <button className="vision-source" aria-label={`Capture ${source.kind}: ${source.name}`}
          onClick={() => request(() => bridge!.captureVision(source.token))}>
          {source.thumbnail ? <CaptureCanvas src={source.thumbnail} label="" className="vision-thumb"/> : <span className="vision-thumb-missing" aria-hidden="true"/>}
          <span className="vision-source-name">{source.name}</span>
          <small>{source.kind === 'screen' ? 'Whole display' : 'Window'}</small>
        </button>
      </li>)}
    </ul>}
    {bridge && vision && visible && (state === 'review' || state === 'shared') &&
      <ReviewedImage key={vision.revision} bridge={bridge} vision={vision} connected={connected}/>}
    {state === 'shared' && <p className="muted-text vision-disclosure">{VISION_DISCLOSURE}</p>}
    <div className="vision-actions">
      {(state === 'idle' || state === 'shared') && <button className="action" disabled={!connected || !bridge} onClick={choose}>
        {state === 'shared' ? 'Share another' : 'Share screen'}
      </button>}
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
