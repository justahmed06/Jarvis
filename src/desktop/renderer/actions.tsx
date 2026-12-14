import type { ExecutionEntry, ExecutionStatus, JarvisDesktop } from '../session-status.cjs';

// Operation Execution (ADR-004). Display and revocation only: nothing here can approve or launch.
// Approval happens in the Windows dialog that main owns.
const STAGE = { approval: 'Waiting for your approval in the Windows dialog', launching: 'Opening', verifying: 'Checking with Windows' } as const;
const OUTCOME: Record<string, string> = {
  started_window_detected: 'Started, window detected',
  started_no_window_detected: 'Started, no window detected',
  already_running: 'Already running',
  not_confirmed: 'Could not confirm',
  failed: 'Failed',
  declined: 'Declined',
  approval_failed: 'Approval dialog failed',
  expired: 'Expired',
  timed_out: 'Approved, but timed out before launch',
  cancelled: 'Cancelled',
  refused: 'Refused',
  busy: 'Refused (another request pending)',
  unavailable: 'Not available',
};
const outcome = (entry: ExecutionEntry) => OUTCOME[entry.status] ?? entry.status;
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ActionsCard({ bridge, execution }: { bridge?: JarvisDesktop; execution?: ExecutionStatus }) {
  if (!execution || (!execution.enabled && !execution.message && !execution.history.length)) return null;
  const { pending, history } = execution;
  return <section className="context-card actions-card" aria-label="Desktop actions">
    <h3>Desktop actions</h3>
    {execution.message && <p className="muted-text" role="status">{execution.message}</p>}
    {pending ? <div className="action-pending">
      <span role="status">{pending.label}: {STAGE[pending.stage]}</span>
      {pending.stage === 'approval' && <button className="action" onClick={() => void bridge?.cancelAction(pending.id).catch(() => {})}>Cancel</button>}
    </div> : execution.enabled && !history.length && <p className="muted-text">Ask out loud to open an app. You approve each one.</p>}
    {history.length > 0 && <>
      <ol className="action-history" aria-label="Recent actions">
        {history.map(entry => <li key={entry.id}><span>{entry.label}</span><span>{outcome(entry)}</span><time>{time(entry.requestedAt)}</time></li>)}
      </ol>
      <button className="action" onClick={() => void bridge?.clearActionHistory().catch(() => {})}>Clear history</button>
    </>}
  </section>;
}

export function ActionChip({ execution }: { execution?: ExecutionStatus }) {
  if (!execution?.pending) return null;
  return <span className="action-chip">{execution.pending.stage === 'approval' ? 'Awaiting approval' : 'Opening app'}</span>;
}

export function CompanionActionStatus({ bridge, execution }: { bridge?: JarvisDesktop; execution?: ExecutionStatus }) {
  const pending = execution?.pending;
  if (!pending) return null;
  return <div className="companion-vision">
    <span role="status">{pending.label}: {STAGE[pending.stage]}</span>
    {pending.stage === 'approval' && <button className="action" onClick={() => void bridge?.cancelAction(pending.id).catch(() => {})}>Cancel</button>}
  </div>;
}
