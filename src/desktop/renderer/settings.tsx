import { useEffect, useState } from 'react';
import { motions, PERSONALITY_LIMIT, personalities, qualities, voices, type PanelStatus, type Preferences } from '../preference-types.js';
import { useCockpit } from './use-cockpit.js';
import { AppearanceSelect } from './visual/use-appearance.js';
import { DiagnosticReadout } from './diagnostics.js';

const motionLabels = { system: 'System default', enabled: 'Enabled', reduced: 'Reduced motion' };
const qualityLabels = { auto: 'Automatic', low: 'Low', high: 'High' };
const personalityLabels = { jarvis: 'Jarvis', concise: 'Concise', conversational: 'Conversational', custom: 'Custom' };

function Choice<T extends string>({ label, value, choices, labels, onChange }: {
  label: string; value: T; choices: readonly T[]; labels?: Record<T, string>; onChange(value: T): void;
}) {
  return <label className="settings-choice">
    {label}
    <select value={value} onChange={event => {
      const chosen = choices.find(choice => choice === event.target.value);
      if (chosen) onChange(chosen);
    }}>
      {choices.map(choice => <option value={choice} key={choice}>{labels?.[choice] ?? choice}</option>)}
    </select>
  </label>;
}

export function ControlPanel() {
  const bridge = window.jarvisSettings;
  const { snapshot, unavailable } = useCockpit(bridge);
  const preferences = snapshot?.preferences;
  const [status, setStatus] = useState<PanelStatus>({ microphones: [] });
  const [pending, setPending] = useState(0);
  const [saveError, setSaveError] = useState('');
  const [draft, setDraft] = useState<string>();

  useEffect(() => {
    if (!bridge) return;
    let requestPending = true;
    let mounted = true;
    const unsubscribe = bridge.onPanelStatus(next => { requestPending = false; setStatus(next); });
    void bridge.getPanelStatus().then(next => {
      if (mounted && requestPending) setStatus(next);
    }, () => {});
    return () => { mounted = false; unsubscribe(); };
  }, [bridge]);

  async function save(patch: Partial<Preferences> | null) {
    if (!bridge) return;
    setSaveError('');
    setPending(count => count + 1);
    try {
      if (patch === null) await bridge.resetPreferences();
      else await bridge.savePreferences(patch);
      if (patch === null) setDraft(undefined);
      else if (patch.instructions !== undefined) setDraft(current => current === patch.instructions ? undefined : current);
    } catch { setSaveError('Could not save preferences. Try again.'); }
    finally { setPending(count => count - 1); }
  }

  const provider = snapshot?.voice.provider;
  const active = provider === 'live' || provider === 'connecting';
  const selectedMic = preferences?.microphone;
  const inputs = status.microphones;
  const instructions = draft ?? preferences?.instructions ?? '';
  const micState = snapshot?.micReady ? snapshot.voice.muted ? 'Muted' : 'On' : 'Off';
  const saving = pending > 0;

  return <main className="desktop-shell settings-panel">
    <header className="settings-header">
      <h1>Control Panel</h1>
      <p className="muted-text">Voice, appearance and Companion settings</p>
    </header>
    {unavailable && <p role="alert">Session status unavailable.</p>}
    {snapshot?.preferenceWarning && <p role="alert">Jarvis encountered a problem reading or backing up preferences. Review the settings shown before continuing.</p>}
    {preferences && snapshot && <>
      <div className="settings-feedback">
        {saveError ? <p role="alert">{saveError}</p> : <p role="status">{saving ? 'Saving…' : ''}</p>}
      </div>
      <fieldset>
        <legend>Appearance</legend>
        <div className="settings-grid">
          <AppearanceSelect value={preferences.appearance} onChange={appearance => void save({ appearance })}/>
          <Choice label="Animation" value={preferences.motion} choices={motions} labels={motionLabels} onChange={motion => void save({ motion })}/>
          <Choice label="Rendering quality" value={preferences.quality} choices={qualities} labels={qualityLabels} onChange={quality => void save({ quality })}/>
        </div>
        {status.visual && <p className="muted-text">{status.visual.backend === 'webgl' ? 'WebGL' : status.visual.backend === 'canvas' ? 'Canvas 2D' : 'Renderer unavailable'} · {['High', 'Medium', 'Low'][status.visual.tier]} · {status.visual.motion === 'reduced' ? 'Reduced motion' : status.visual.motion}</p>}
      </fieldset>
      <fieldset>
        <legend>Voice and microphone</legend>
        {active && <p className="muted-text">Voice, personality and microphone changes apply next session.</p>}
        <div className="settings-grid">
          <Choice label="Gemini voice" value={preferences.voice} choices={voices} onChange={voice => void save({ voice })}/>
          <Choice label="Personality" value={preferences.personality} choices={personalities} labels={personalityLabels}
            onChange={personality => void save({ personality })}/>
          <label className="settings-choice">Microphone input
            <select value={selectedMic?.id ?? ''} onChange={event => {
              const id = event.target.value;
              const microphone = inputs.find(input => input.id === id);
              if (microphone || !id) void save({ microphone: microphone ?? null });
            }}>
              <option value="">Windows default</option>
              {selectedMic && !inputs.some(input => input.id === selectedMic.id) &&
                <option value={selectedMic.id}>{selectedMic.label} (saved)</option>}
              {inputs.map(input => <option key={input.id} value={input.id}>{input.label}</option>)}
            </select>
          </label>
        </div>
        {!inputs.length && <p className="muted-text">Additional inputs appear once Windows allows device discovery during a voice session.</p>}
        {preferences.personality === 'custom' && <div className="settings-instructions">
          <label className="settings-choice">Custom instructions
            <textarea rows={3} value={instructions} maxLength={PERSONALITY_LIMIT} onChange={event => setDraft(event.target.value)}/>
          </label>
          <div className="settings-row">
            <span className="muted-text">{instructions.length} / {PERSONALITY_LIMIT}</span>
            <button className="action" disabled={saving || draft === undefined || draft === preferences.instructions}
              onClick={() => void save({ instructions })}>Save instructions</button>
          </div>
        </div>}
      </fieldset>
      <fieldset>
        <legend>Captions and Companion</legend>
        <label className="settings-check"><input type="checkbox" checked={preferences.captions}
          onChange={event => void save({ captions: event.target.checked })}/> Show reply captions</label>
        {active && preferences.captions && !snapshot.transcribing && <p className="muted-text">Caption transcription starts next session.</p>}
        <label className="settings-check"><input type="checkbox" checked={preferences.companionPinned}
          onChange={event => void save({ companionPinned: event.target.checked })}/> Keep Companion on top</label>
        <label className="settings-check"><input type="checkbox" checked={preferences.companionExpanded}
          onChange={event => void save({ companionExpanded: event.target.checked })}/> Expand Companion controls</label>
      </fieldset>
      <fieldset>
        <legend>Desktop actions</legend>
        <label className="settings-check"><input type="checkbox" checked={preferences.actions}
          onChange={event => void save({ actions: event.target.checked })}/> Let Jarvis offer to open apps</label>
        <p className="muted-text">Jarvis can ask to open Notepad, Calculator, Paint, Snipping Tool, Settings, Edge, Chrome or VS Code when you ask out loud.
          Every request needs your click in a Windows dialog. Nothing opens with files, links or arguments. The list of available apps is sent to Google with your session.</p>
        {snapshot.execution.message && <p className="muted-text" role="status">{snapshot.execution.message}</p>}
        {active && !snapshot.execution.message && preferences.actions !== snapshot.execution.declared && <p className="muted-text">This takes effect when you next press Start.</p>}
      </fieldset>
      <details className="settings-diagnostics">
        <summary>Audio diagnostics</summary>
        <p className="muted-text">{snapshot.voice.id ? `Session ${snapshot.voice.id}` : 'Voice session not started'} · Microphone {micState.toLowerCase()}</p>
        {status.diagnostic && <DiagnosticReadout diagnostics={status.diagnostic}/>}
        <p className="muted-text">Barge-ins reported: {snapshot.voice.interruptions}</p>
      </details>
      <button className="action" disabled={saving} onClick={() => void save(null)}>Reset preferences</button>
    </>}
  </main>;
}
