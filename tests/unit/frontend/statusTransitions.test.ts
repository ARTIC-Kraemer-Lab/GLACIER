import { describe, it, expect, vi, beforeEach } from 'vitest';

const appLog = vi.hoisted(() => ({ recordAppLog: vi.fn() }));

vi.mock('../../../src/renderer/services/appLog.js', () => appLog);

import { recordStatusTransitions } from '../../../src/renderer/services/statusTransitions';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('status transition logging', () => {
  it('records a transition without producing a user-facing message', () => {
    const previous = new Map([['run-1', 'running']]);

    const next = recordStatusTransitions(previous, [
      { id: 'run-1', name: 'calm-raven', status: 'failed' }
    ]);

    expect(next.get('run-1')).toBe('failed');
    expect(appLog.recordAppLog).toHaveBeenCalledWith(
      'Workflow calm-raven changed status: running -> failed',
      'error'
    );
  });

  it('records completed and cancelled transitions at info level', () => {
    recordStatusTransitions(new Map([['run-1', 'running']]), [
      { id: 'run-1', name: 'calm-raven', status: 'completed' }
    ]);
    recordStatusTransitions(new Map([['run-2', 'running']]), [
      { id: 'run-2', name: 'swift-otter', status: 'cancelled' }
    ]);

    expect(appLog.recordAppLog).toHaveBeenNthCalledWith(
      1,
      'Workflow calm-raven changed status: running -> completed',
      'info'
    );
    expect(appLog.recordAppLog).toHaveBeenNthCalledWith(
      2,
      'Workflow swift-otter changed status: running -> cancelled',
      'info'
    );
  });

  it('does not record anything for the first observation', () => {
    const next = recordStatusTransitions(new Map(), [
      { id: 'run-1', name: 'calm-raven', status: 'running' }
    ]);

    expect(next.get('run-1')).toBe('running');
    expect(appLog.recordAppLog).not.toHaveBeenCalled();
  });
});
