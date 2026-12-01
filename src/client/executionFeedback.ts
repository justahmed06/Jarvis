import type { ToolExecutionResult } from '../shared/types.js';

export function summarizePlanExecution(
  results: ToolExecutionResult[],
  totalSteps: number,
  allSucceeded: boolean,
): { success: boolean; message: string } {
  const succeeded = results.filter((result) => result.success).length;
  if (allSucceeded && succeeded === totalSteps && results.length === totalSteps) {
    return { success: true, message: `Plan completed. ${succeeded} of ${totalSteps} actions succeeded.` };
  }

  const failure = results.find((result) => !result.success);
  const detail = failure ? ` ${failure.tool}: ${failure.error ?? 'Execution failed.'}` : '';
  const skipped = Math.max(0, totalSteps - results.length);
  const skippedDetail = skipped ? ` ${skipped} skipped.` : '';
  return { success: false, message: `Plan incomplete. ${succeeded} of ${totalSteps} actions succeeded.${skippedDetail}${detail}` };
}
