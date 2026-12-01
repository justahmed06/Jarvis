import { describe, expect, it } from 'vitest';
import { summarizePlanExecution } from '../client/executionFeedback.js';
import { SessionManager } from '../server/tools/dispatcher.js';

describe('execution feedback', () => {
  it('reports partial completion and skipped steps from the dispatcher result', () => {
    const { results, allSucceeded } = new SessionManager().executePlan([
      { id: '1', tool: 'create_local_task', args: { title: 'First task' }, rationale: 'Track work' },
      { id: '2', tool: 'mark_task_complete', args: { taskId: 'missing' }, rationale: 'Complete work' },
      { id: '3', tool: 'append_work_note', args: { text: 'Done' }, rationale: 'Record work' },
    ]);
    const feedback = summarizePlanExecution(results, 3, allSucceeded);
    expect(feedback.success).toBe(false);
    expect(feedback.message).toContain('1 of 3 actions succeeded. 1 skipped.');
    expect(feedback.message).toContain("Task with ID 'missing' does not exist");
  });

  it('reports completion only when every action returned success', () => {
    const result = { success: true, tool: 'create_local_task' };
    expect(summarizePlanExecution([result], 1, true).success).toBe(true);
    expect(summarizePlanExecution([result], 2, true).success).toBe(false);
  });
});
