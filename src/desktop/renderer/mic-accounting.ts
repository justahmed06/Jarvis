// Sequence accounting for microphone frames. Each loss lands in exactly one bucket:
// worklet overflow (bounded queue full), worklet flush (queued speech discarded on
// mute or Stop), renderer suppression (a frame arrived after mute, Stop or an epoch
// change) or main-process rejection (main declined to transmit it).

export type WorkletFrame = { seq: number; epoch: number; dropped: number };
export type WorkletReport = { report: true; epoch: number; produced: number; dropped: number; flushed: number; final?: true };
export type WorkletMessage = Partial<WorkletFrame> & Partial<Omit<WorkletReport, 'report'>> & { report?: true; seq?: number };

export interface MicTotals {
  captured: number;
  delivered: number;
  sent: number;
  rejected: number;
  suppressed: number;
  overflow: number;
  flushed: number;
  gaps: number;
  outstanding: number;
}

export class MicAccounting {
  private totals: MicTotals = { captured: 0, delivered: 0, sent: 0, rejected: 0, suppressed: 0, overflow: 0, flushed: 0, gaps: 0, outstanding: 0 };
  private lastSeq = -1;

  frame({ seq, dropped }: WorkletFrame) {
    const totals = this.totals;
    totals.delivered++;
    totals.outstanding++;
    if (seq > this.lastSeq + 1) totals.gaps += seq - this.lastSeq - 1;
    this.lastSeq = Math.max(this.lastSeq, seq);
    totals.captured = Math.max(totals.captured, seq + 1);
    totals.overflow = Math.max(totals.overflow, dropped);
  }

  report({ produced, dropped, flushed }: WorkletReport) {
    const totals = this.totals;
    totals.captured = Math.max(totals.captured, produced);
    totals.overflow = Math.max(totals.overflow, dropped);
    totals.flushed = Math.max(totals.flushed, flushed);
  }

  /** The renderer received the frame but did not offer it to main. */
  suppressed() { this.settle('suppressed'); }

  /** Main accepted (transmitted) or declined the frame. A thrown request counts as declined. */
  sent(accepted: boolean) { this.settle(accepted ? 'sent' : 'rejected'); }

  private settle(bucket: 'sent' | 'rejected' | 'suppressed') {
    this.totals[bucket]++;
    this.totals.outstanding = Math.max(0, this.totals.outstanding - 1);
  }

  snapshot(): MicTotals { return { ...this.totals }; }

  /** True when every captured frame is delivered or reported lost and every delivered frame has settled. */
  balanced() {
    const t = this.totals;
    return t.outstanding === 0 && t.captured === t.delivered + t.overflow + t.flushed
      && t.delivered === t.sent + t.rejected + t.suppressed;
  }
}
