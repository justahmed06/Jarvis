import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, GripHorizontal, Maximize2, Mic, MicOff, Minimize2, PanelRight, Pin, Radio, Settings2, Square, VolumeX, X } from 'lucide-react';
import { useVoiceController } from './use-voice-controller.js';
import { voiceState, useVoiceVisual, useVisualMotion } from './voice-visual.js';
import { ControlPanel } from './settings.js';
import { AppearanceSelect, useAppearance } from './visual/use-appearance.js';
import { usePanelStatus } from './use-panel-status.js';
import { DiagnosticReadout } from './diagnostics.js';
import { CompanionScreenStatus, ScreenContextCard, ScreenSharedChip } from './screen-context.js';
import { ActionChip, ActionsCard, CompanionActionStatus } from './actions.js';
import './shell.css';

const stateLabels = {
  idle: 'Ready to connect', connecting: 'Connecting', listening: 'Listening', processing: 'Processing',
  speaking: 'Speaking', muted: 'Mic muted', disconnected: 'Disconnected',
};

function PrimaryWindow() {
  const voice = useVoiceController();
  const { bridge, setPresentation, setCompanionExpanded, snapshot, status, problem, setProblem, caption, processing, current, starting,
    micReady, diagnostics, start, stop, toggleMute, interrupt, missingMicrophone, useDefaultMicrophone } = voice;
  const [showContext, setShowContext] = useState(false);
  const preferences = snapshot?.preferences;
  const vision = snapshot?.vision;
  const execution = snapshot?.execution;
  const appearance = preferences?.appearance ?? 'aura';
  const quality = preferences?.quality ?? 'auto';
  const motionPreference = preferences?.motion ?? 'system';
  const captions = preferences?.captions ?? true;
  const compact = snapshot?.mode === 'companion';
  const expanded = Boolean(snapshot?.expanded);
  const modeControl = useRef<HTMLButtonElement>(null);
  const contextControl = useRef<HTMLButtonElement>(null);
  const previousMode = useRef(snapshot?.mode);
  useEffect(() => {
    if (previousMode.current === 'companion' && snapshot?.mode === 'command') modeControl.current?.focus();
    previousMode.current = snapshot?.mode;
  }, [snapshot?.mode]);
  const connected = status?.provider === 'live';
  const active = starting || status?.provider === 'connecting' || connected;
  const muted = Boolean(status?.muted && micReady);
  const micState = micReady ? muted ? 'Muted' : 'On' : connected ? 'Opening' : 'Off';
  const sample = useCallback((measure: boolean) => current.current?.audio.visualFrame(measure)
    ?? { speaking: false, level: 0 }, [current]);
  const visible = snapshot?.visible ?? true;
  const motion = useVisualMotion(motionPreference);
  const visual = useVoiceVisual(connected && visible, motion.reduced, sample);
  const state = voiceState(status?.provider, status?.id ?? 0, starting, micReady, muted, processing, visual.speaking);
  const reportVisual = usePanelStatus(bridge, Boolean(snapshot?.panelVisible), micReady, diagnostics);
  useLayoutEffect(() => {
    current.current?.audio.prepareForResize();
  }, [appearance, expanded, quality, motion.reduced, current]);
  const orb = useAppearance({ appearance, state, compact, visible, reset: voice.visualRevision,
    level: () => visual.level.current, reduced: motion.reduced, quality, onStatus: reportVisual });
  const preferenceError = () => setProblem('Could not save preferences.');
  const motionControl = motion.systemReduced && <button className="motion-control"
    onClick={() => void bridge?.saveMotion(motion.reduced ? 'enabled' : 'system').catch(preferenceError)}
    aria-pressed={!motion.reduced} title="Use the Windows setting or enable animation">Animate visuals</button>;
  const appearanceControl = <AppearanceSelect value={appearance} onChange={next => {
    if (next === appearance) return;
    void bridge?.saveAppearance(next).catch(preferenceError);
  }}/>;
  const switchMode = () => void setPresentation(compact ? 'command' : 'companion').catch(windowError);
  const windowError = () => setProblem('Could not update the desktop window.');

  const controls = <div className="voice-controls" aria-label="Voice controls">
    {!active && <button className="action primary" disabled={!status} onClick={() => void start()}>
      <Mic size={16} aria-hidden="true"/>{status?.id ? 'Reconnect' : 'Start voice'}
    </button>}
    {active && <>
      <button className="action" disabled={!connected || !micReady} onClick={() => void toggleMute()}>
        {muted ? <MicOff size={15} aria-hidden="true"/> : <Mic size={15} aria-hidden="true"/>}{muted ? 'Unmute' : 'Mute'}
      </button>
      <button className="action" disabled={!connected} onClick={interrupt}><VolumeX size={15} aria-hidden="true"/>Interrupt</button>
      <button className="action stop" onClick={() => stop()}><Square size={13} aria-hidden="true"/>Stop</button>
    </>}
  </div>;

  const statusLabel = <div className="voice-state" data-state={state}>
    <span className="indicator" aria-hidden="true"/><span role="status">{stateLabels[state]}</span>
    {muted && state !== 'muted' && <span className="mic-qualifier">Mic muted</span>}
  </div>;
  const captionText = <p className={caption ? 'caption-text' : 'muted-text'}>{caption || 'No captions received yet.'}</p>;
  const error = (problem || status?.message) && <p className="notice" role="alert">{problem || status?.message}</p>;
  const microphoneRecovery = missingMicrophone && preferences?.microphone &&
    <button className="action" onClick={() => void useDefaultMicrophone()}>Use Windows default</button>;

  const overflow = !!diagnostics?.overflowTurns && <p className="notice" role="status">Playback reached its queue limit and shortened a reply.</p>;

  if (compact) return <main className="companion" data-expanded={expanded}>
    <header className="companion-header" aria-label="Drag Companion">
      {orb}
      <div className="companion-identity">
        <h1>Jarvis Companion</h1>
        {statusLabel}
      </div>
      <GripHorizontal className="drag-grip" size={13} aria-hidden="true"/>
      <div className="companion-actions">
        <button className="icon-control" title={expanded ? 'Collapse Companion' : 'Expand Companion'}
          aria-label={expanded ? 'Collapse Companion' : 'Expand Companion'} aria-expanded={expanded} aria-controls="companion-details"
          onClick={() => void setCompanionExpanded(!expanded).catch(windowError)}><ChevronDown size={15}/></button>
        <button className="icon-control" onClick={switchMode} aria-label="Command Center" title="Command Center"><Maximize2 size={14}/></button>
        <button className="icon-control" onClick={() => void bridge?.closeCompanion().catch(windowError)}
          aria-label="Close Jarvis" title="Close Jarvis"><X size={15}/></button>
      </div>
    </header>
    <div id="companion-details" className="companion-details" hidden={!expanded}>
      <div className="companion-controls">
        {controls}
        <button className="icon-control" aria-label="Always on top" title="Always on top" aria-pressed={snapshot?.pinned ?? false}
          onClick={() => void bridge?.setCompanionPinned(!snapshot?.pinned).catch(windowError)}><Pin size={15}/></button>
      </div>
      {appearanceControl}
      {motionControl}
      {error}
      {microphoneRecovery}
      {overflow}
      <CompanionScreenStatus bridge={bridge} vision={vision}/>
      <CompanionActionStatus bridge={bridge} execution={execution}/>
      {!active && <p className="muted-text">Start shares microphone audio with Google.</p>}
      {captions && <section className="companion-caption" aria-label="Reply captions"><h2>Reply captions</h2>{captionText}</section>}
    </div>
  </main>;

  return <main className="cockpit">
    <header className="topbar">
      <div className="identity"><span className="product">JARVIS</span><h1>Command Center</h1></div>
      <nav aria-label="Cockpit controls">
        {appearanceControl}
        <button className="icon-control" ref={modeControl} onClick={switchMode} aria-label="Floating Companion" title="Floating Companion"><Minimize2 size={16} aria-hidden="true"/></button>
        <button className="icon-control" ref={contextControl} aria-label="Live Context" title="Live Context" aria-expanded={showContext} aria-controls="live-context" onClick={() => setShowContext(!showContext)}><PanelRight size={17}/></button>
        <button className="icon-control" aria-label="Settings" title="Settings" onClick={() => void bridge?.openSettings().catch(windowError)}><Settings2 size={18}/></button>
      </nav>
    </header>
    <div className="cockpit-content" data-context={showContext}>
      <section className="stage" aria-label="Live voice">
        {error}
        {microphoneRecovery}
        {orb}
        <div className="stage-controls">
          {statusLabel}
          <ScreenSharedChip vision={vision}/>
          <ActionChip execution={execution}/>
        </div>
      </section>
      <aside id="live-context" className="context" hidden={!showContext} aria-label="Live Context">
        <div className="context-header"><h2>Live Context</h2><button className="icon-control" title="Close Live Context" aria-label="Close Live Context" onClick={() => {
          setShowContext(false);
          contextControl.current?.focus();
        }}><PanelRight size={16}/></button></div>
        <section className="context-card">
          <h3><Radio size={14} aria-hidden="true"/>Session</h3>
          <dl>
            <div><dt>Provider</dt><dd>Gemini Live</dd></div>
            <div><dt>Model</dt><dd>{status?.model || 'Unavailable'}</dd></div>
            <div><dt>Voice</dt><dd>{status?.voice || 'Unavailable'}</dd></div>
            <div><dt>Microphone</dt><dd>{micState}</dd></div>
            <div><dt>Session ID</dt><dd>{status?.id || '—'}</dd></div>
          </dl>
        </section>
        <ScreenContextCard bridge={bridge} vision={vision} connected={connected} visible={showContext && visible}/>
        <ActionsCard bridge={bridge} execution={execution}/>
        {captions && <section className="context-card reply-card">
          <h3>Reply captions</h3>{captionText}
        </section>}
        <section className="context-card">
          <h3>Activity</h3>
          <dl>
            <div><dt>Provider turns ended</dt><dd>{status?.turns ?? 0}</dd></div>
            <div><dt>Barge-ins reported</dt><dd>{status?.interruptions ?? 0}</dd></div>
            <div><dt>Screen context</dt><dd>{vision?.state === 'shared' ? 'Shared' : 'Not shared'}</dd></div>
          </dl>
        </section>
        {diagnostics && <details className="context-card diagnostics">
          <summary>Audio diagnostics</summary>
          <DiagnosticReadout diagnostics={diagnostics}/>
        </details>}
      </aside>
    </div>
    <footer className="command-controls">
      {controls}
      {!active && <p className="muted-text consent">Start shares microphone audio with Google Gemini.{status?.id ? ' Reconnecting starts a new conversation.' : ''}</p>}
      {motionControl}
    </footer>
    {overflow}
  </main>;
}

createRoot(document.getElementById('root')!).render(window.jarvisSettings ? <ControlPanel /> : <PrimaryWindow />);
