import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveCallbacks, LiveServerMessage } from '@google/genai';
import { LiveVoiceSession, userActivityOf, VISION_RULE } from '../desktop/live-session.cjs';
import { ACTION_RULE, actionDeclaration, type ActionResponse } from '../desktop/execution.cjs';
import type { VoiceEvent } from '../desktop/session-status.cjs';

// Operation Execution: Live function-calling plumbing (AC-E1, AC-E8, A6).
function fixture() {
  const events: VoiceEvent[] = [];
  const transport = { sendRealtimeInput: vi.fn(), sendToolResponse: vi.fn(), close: vi.fn() };
  const callbacks: LiveCallbacks[] = [];
  const settings = vi.fn();
  const session = new LiveVoiceSession({ key: 'unit-fixture', model: 'gemini-3.8-live', voice: 'Kore', captions: true, personality: 'Base.' },
    event => events.push(event),
    async (_key, params) => { callbacks.push(params.callbacks); settings(params.config); return transport; });
  const tools = { call: vi.fn(), cancel: vi.fn() };
  session.onTools(tools);
  const message = (value: object) => callbacks.at(-1)?.onmessage(value as LiveServerMessage);
  const start = async (actions?: { declaration: object }) => {
    session.start({ voice: 'Kore', captions: true, personality: 'Base.', actions });
    await Promise.resolve();
    message({ setupComplete: {} });
    await Promise.resolve();
    return session.snapshot().id;
  };
  return { session, events, transport, settings, tools, message, start };
}
const response: ActionResponse = { status: 'declined', app: 'notepad', launch: 'not_attempted', process: 'unknown', window: 'unknown', detail: 'x' };
afterEach(() => vi.useRealTimers());

describe('Live action plumbing', () => {
  it('declares no tools and keeps today\'s instruction when actions are off (AC-E1)', async () => {
    const { settings, start } = fixture();
    await start();
    const config = settings.mock.calls[0][0];
    expect(config.tools).toBeUndefined();
    expect('tools' in config).toBe(false);
    expect(config.systemInstruction).toBe('Base.\n\n' + VISION_RULE);
  });

  it('declares exactly one BLOCKING open_application with the available enum when actions are on (AC-E1)', async () => {
    const { settings, start } = fixture();
    await start({ declaration: actionDeclaration(['notepad', 'paint']) });
    const config = settings.mock.calls[0][0];
    expect(config.systemInstruction).toBe('Base.\n\n' + VISION_RULE + '\n\n' + ACTION_RULE);
    expect(config.tools).toHaveLength(1);
    const [declaration] = config.tools[0].functionDeclarations;
    expect(config.tools[0].functionDeclarations).toHaveLength(1);
    expect(declaration).toMatchObject({ name: 'open_application', behavior: 'BLOCKING' });
    expect(declaration.parametersJsonSchema).toEqual({ type: 'object', additionalProperties: false, required: ['app'],
      properties: { app: { type: 'string', enum: ['notepad', 'paint'], description: 'The application to open.' } } });
  });

  it('routes tool calls and cancellations to main only, never as voice events', async () => {
    const { events, tools, message, start } = fixture();
    const id = await start({ declaration: actionDeclaration(['notepad']) });
    const before = events.length;
    message({ toolCall: { functionCalls: [{ id: 'c1', name: 'open_application', args: { app: 'notepad' } }] } });
    message({ toolCallCancellation: { ids: ['c1'] } });
    expect(tools.call).toHaveBeenCalledWith(id, [{ id: 'c1', name: 'open_application', args: { app: 'notepad' } }]);
    expect(tools.cancel).toHaveBeenCalledWith(id, ['c1']);
    expect(events.slice(before).filter(event => event.type !== 'status')).toEqual([]);
    expect(JSON.stringify(events)).not.toContain('open_application');
  });

  it('ignores tool calls in a session that declared no tools, and before the session is live', async () => {
    const { tools, message, start, session } = fixture();
    session.start();
    await Promise.resolve();
    message({ toolCall: { functionCalls: [{ id: 'early', name: 'open_application', args: { app: 'notepad' } }] } });
    message({ setupComplete: {} });
    await Promise.resolve();
    message({ toolCall: { functionCalls: [{ id: 'c1', name: 'open_application', args: { app: 'notepad' } }] } });
    expect(tools.call).not.toHaveBeenCalled();
    session.stop();
    await start({ declaration: actionDeclaration(['notepad']) });
    expect(tools.call).not.toHaveBeenCalled();
  });

  it('answers a call only in the live session that made it, with the fixed response object', async () => {
    const { session, transport, start } = fixture();
    const id = await start({ declaration: actionDeclaration(['notepad']) });
    expect(session.respondTool(id + 1, 'c1', response)).toBe(false);
    expect(session.respondTool(id, 'c1', response)).toBe(true);
    expect(transport.sendToolResponse).toHaveBeenCalledWith({ functionResponses: [{ id: 'c1', name: 'open_application', response }] });
    session.stop();
    expect(session.respondTool(id, 'c2', response)).toBe(false);
    expect(transport.sendToolResponse).toHaveBeenCalledTimes(1);
  });

  it('fails the session visibly when the transport throws while answering', async () => {
    const { session, transport, start } = fixture();
    const id = await start({ declaration: actionDeclaration(['notepad']) });
    transport.sendToolResponse.mockImplementation(() => { throw new Error('socket'); });
    expect(session.respondTool(id, 'c1', response)).toBe(false);
    expect(session.snapshot().provider).toBe('error');
    expect(transport.close).toHaveBeenCalled();
  });

  it('A6: records provider voice activity from the raw `type` field observed in G-E1 and from the typed field', async () => {
    expect(userActivityOf({ voiceActivity: { type: 'ACTIVITY_START' } } as unknown as LiveServerMessage)).toBe('ACTIVITY_START');
    expect(userActivityOf({ voiceActivity: { voiceActivityType: 'ACTIVITY_END' } } as LiveServerMessage)).toBe('ACTIVITY_END');
    vi.useFakeTimers();
    const { session, message, start } = fixture();
    const id = await start({ declaration: actionDeclaration(['notepad']) });
    expect(session.userSpoke(id, 15_000)).toBe(false);
    message({ voiceActivity: { type: 'ACTIVITY_START' } });
    expect(session.userSpoke(id, 15_000)).toBe(true);
    expect(session.userSpoke(id + 1, 15_000)).toBe(false);
    vi.advanceTimersByTime(15_001);
    expect(session.userSpoke(id, 15_000)).toBe(false);
    message({ voiceActivity: { voiceActivityType: 'ACTIVITY_END' } });
    expect(session.userSpoke(id, 15_000)).toBe(true);
    session.stop();
    expect(session.userSpoke(id, 15_000)).toBe(false);
  });
});
