import React from 'react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import HeaderMenu from '../../../src/renderer/pages/Monitor/HeaderMenu';

const api = vi.hoisted(() => ({
  cancelWorkflowInstance: vi.fn(),
  killWorkflowInstance: vi.fn(),
  runWorkflow: vi.fn(),
  openResultsFolder: vi.fn(),
  showSaveDialog: vi.fn(),
  collectDebugInfo: vi.fn(),
  inspectWorkflowTargets: vi.fn(),
  startWorkflowStop: vi.fn(),
  queryWorkflowStopStatus: vi.fn()
}));

vi.mock('../../../src/renderer/services/api.js', () => ({ API: api }));

const runningInstance = {
  id: 'instance-1',
  name: 'sleep-1',
  workflow_version: { name: 'sleep' },
  status: 'running'
};

const target = {
  id: 'process:123',
  kind: 'process',
  label: 'Nextflow process 123',
  detail: 'Nextflow run brave-lion',
  command: '/usr/bin/java -jar nextflow.jar run /workflow -name brave-lion',
  state: 'running',
  pid: 123
};

const reviewStatus = {
  id: 'inspect-1',
  instanceId: 'instance-1',
  mode: 'graceful',
  phase: 'reviewing',
  targets: [target],
  startedAt: new Date().toISOString()
};

function renderMenu(instance = runningInstance) {
  const logMessage = vi.fn();
  const onRestart = vi.fn();
  const onRefresh = vi.fn();
  render(
    <HeaderMenu
      instance={instance}
      logMessage={logMessage}
      onRestart={onRestart}
      onRefresh={onRefresh}
    />
  );
  return { logMessage, onRestart, onRefresh };
}

async function openMenu() {
  const button = await screen.findByRole('button', { name: 'monitor.execution.actions' });
  await act(async () => {
    fireEvent.click(button);
  });
}

async function clickMenuItem(name: string) {
  await openMenu();
  const item = await screen.findByRole('menuitem', { name });
  await act(async () => {
    fireEvent.click(item);
  });
  await screen.findByRole('dialog');
}

async function confirmDialog() {
  const okay = await screen.findByRole('button', { name: 'monitor.execution.confirm' });
  await act(async () => {
    fireEvent.click(okay);
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.clearAllMocks();
  api.inspectWorkflowTargets.mockResolvedValue({ ok: true, data: reviewStatus });
  api.startWorkflowStop.mockResolvedValue({
    ok: true,
    data: {
      id: 'stop-1',
      instanceId: 'instance-1',
      mode: 'graceful',
      phase: 'stopping',
      targets: [],
      startedAt: new Date().toISOString()
    }
  });
  api.queryWorkflowStopStatus.mockResolvedValue({
    ok: true,
    data: {
      ...reviewStatus,
      id: 'stop-1',
      phase: 'completed',
      completedAt: new Date().toISOString(),
      targets: [{ ...target, state: 'stopped', stoppedAt: new Date().toISOString() }]
    }
  });
  api.runWorkflow.mockResolvedValue({ ok: true, data: {} });
  api.showSaveDialog.mockResolvedValue({ ok: true, data: '/tmp/debug.txt' });
  api.collectDebugInfo.mockResolvedValue({
    ok: true,
    data: { path: '/tmp/debug.txt', bytes: 10 }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HeaderMenu — cancel dialog', () => {
  it('lists linked processes and containers before stopping anything', async () => {
    renderMenu();

    await clickMenuItem('monitor.execution.cancel');

    expect(await screen.findByText('monitor.cancel.review')).toBeInTheDocument();
    expect(screen.getByText('Nextflow process 123')).toBeInTheDocument();
    expect(screen.getByTestId('cancel-target-running')).toBeInTheDocument();
    expect(api.startWorkflowStop).not.toHaveBeenCalled();

    // Full commands are collapsed behind a disclosure by default.
    expect(
      screen.queryByText('/usr/bin/java -jar nextflow.jar run /workflow -name brave-lion')
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.show-command' }));
    expect(
      screen.getByText('/usr/bin/java -jar nextflow.jar run /workflow -name brave-lion')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.hide-command' }));
    expect(
      screen.queryByText('/usr/bin/java -jar nextflow.jar run /workflow -name brave-lion')
    ).not.toBeInTheDocument();
  });

  it('starts a stop operation and refreshes when it completes', async () => {
    const { onRefresh, logMessage } = renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.stop' }));
    });

    // The review targets are retained while the backend starts discovery.
    expect(screen.getByText('Nextflow process 123')).toBeInTheDocument();

    await waitFor(() =>
      expect(api.startWorkflowStop).toHaveBeenCalledWith(runningInstance, 'graceful')
    );
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('cancel-target-stopped')).toBeInTheDocument());
    expect(logMessage).toHaveBeenCalledWith('monitor.cancel.completed', 'success');
  });

  it('keeps the dialog open while the stop is in progress', async () => {
    api.queryWorkflowStopStatus.mockResolvedValue({
      ok: true,
      data: {
        ...reviewStatus,
        id: 'stop-1',
        phase: 'stopping',
        targets: [{ ...target, state: 'stopping' }]
      }
    });
    const { onRefresh } = renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.stop' }));
    });

    await waitFor(() => expect(screen.getByTestId('cancel-target-stopping')).toBeInTheDocument());
    expect(screen.getByText('monitor.cancel.stopping')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('can be closed while a stop is in progress', async () => {
    api.queryWorkflowStopStatus.mockResolvedValue({
      ok: true,
      data: {
        ...reviewStatus,
        id: 'stop-1',
        phase: 'stopping',
        targets: [{ ...target, state: 'stopping' }]
      }
    });
    const { logMessage } = renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.stop' }));
    });
    await waitFor(() => expect(screen.getByTestId('cancel-target-stopping')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(logMessage).toHaveBeenCalledWith('monitor.cancel.closed-running', 'info');
  });

  it('reopens onto an active stop without starting a duplicate', async () => {
    api.queryWorkflowStopStatus.mockResolvedValue({
      ok: true,
      data: {
        ...reviewStatus,
        id: 'stop-1',
        phase: 'stopping',
        targets: [{ ...target, state: 'stopping' }]
      }
    });
    renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.stop' }));
    });
    await waitFor(() => expect(screen.getByTestId('cancel-target-stopping')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await clickMenuItem('monitor.execution.cancel');

    expect(await screen.findByTestId('cancel-target-stopping')).toBeInTheDocument();
    expect(screen.getByText('monitor.cancel.stopping')).toBeInTheDocument();
    expect(api.inspectWorkflowTargets).toHaveBeenCalledTimes(1);
    expect(api.startWorkflowStop).toHaveBeenCalledTimes(1);
  });

  it('offers force stop when the graceful operation is unconfirmed', async () => {
    api.queryWorkflowStopStatus.mockResolvedValue({
      ok: true,
      data: {
        ...reviewStatus,
        id: 'stop-1',
        phase: 'failed',
        message: 'Some processes or containers did not stop.'
      }
    });
    const { logMessage } = renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.stop' }));
    });

    const force = await screen.findByRole('button', { name: 'monitor.cancel.force' });
    expect(logMessage).toHaveBeenCalledWith('Some processes or containers did not stop.', 'error');

    api.startWorkflowStop.mockResolvedValueOnce({
      ok: true,
      data: {
        id: 'stop-2',
        instanceId: 'instance-1',
        mode: 'force',
        phase: 'stopping',
        targets: [target],
        startedAt: new Date().toISOString()
      }
    });
    await act(async () => {
      fireEvent.click(force);
    });
    const forceConfirm = await screen.findByText('monitor.cancel.force-title');
    const forceDialog = forceConfirm.closest('[role="dialog"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(forceDialog).getByRole('button', { name: 'monitor.cancel.force' }));
    });
    await waitFor(() =>
      expect(api.startWorkflowStop).toHaveBeenLastCalledWith(runningInstance, 'force')
    );
  });

  it('offers force stop from the review step with confirmation', async () => {
    renderMenu();

    await clickMenuItem('monitor.execution.cancel');
    fireEvent.click(screen.getByRole('button', { name: 'monitor.cancel.force' }));
    const title = await screen.findByText('monitor.cancel.force-title');
    const confirmDialog = title.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'monitor.cancel.force' }));

    await waitFor(() =>
      expect(api.startWorkflowStop).toHaveBeenCalledWith(runningInstance, 'force')
    );
  });

  it('hides resume while the run is running', async () => {
    renderMenu();
    await openMenu();
    expect(
      screen.queryByRole('menuitem', { name: 'monitor.execution.resume' })
    ).not.toBeInTheDocument();
  });
});

describe('HeaderMenu — resume', () => {
  it('shows resume when the run is not running', async () => {
    renderMenu({ ...runningInstance, status: 'completed' });
    await openMenu();
    expect(
      await screen.findByRole('menuitem', { name: 'monitor.execution.resume' })
    ).toBeInTheDocument();
  });
});

describe('HeaderMenu — restart', () => {
  it('verifies the stop before restarting', async () => {
    const { onRestart } = renderMenu();

    await clickMenuItem('monitor.execution.restart');
    await confirmDialog();

    await waitFor(() =>
      expect(api.startWorkflowStop).toHaveBeenCalledWith(runningInstance, 'graceful')
    );
    await waitFor(() => expect(onRestart).toHaveBeenCalledWith('instance-1'));
  });

  it('does not restart when the stop is unconfirmed', async () => {
    api.queryWorkflowStopStatus.mockResolvedValue({
      ok: true,
      data: { ...reviewStatus, id: 'stop-1', phase: 'failed', message: 'still running' }
    });
    const { onRestart, logMessage } = renderMenu();

    await clickMenuItem('monitor.execution.restart');
    await confirmDialog();

    await waitFor(() => expect(api.startWorkflowStop).toHaveBeenCalled());
    expect(onRestart).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(logMessage).toHaveBeenCalledWith('monitor.execution.cancel-unconfirmed')
    );
  });

  it('restarts without stopping when the run is not running', async () => {
    const { onRestart } = renderMenu({ ...runningInstance, status: 'completed' });

    await clickMenuItem('monitor.execution.restart');
    await confirmDialog();

    await waitFor(() => expect(onRestart).toHaveBeenCalledWith('instance-1'));
    expect(api.startWorkflowStop).not.toHaveBeenCalled();
  });
});

describe('HeaderMenu — debug report', () => {
  it('collects logs for the instance from the actions menu', async () => {
    const { logMessage } = renderMenu();

    await openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'diagnostics.action' }));
    });

    expect(await screen.findByText('diagnostics.privacy-warning')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'diagnostics.save' }));
    });

    await waitFor(() =>
      expect(api.collectDebugInfo).toHaveBeenCalledWith(runningInstance, '/tmp/debug.txt', [])
    );
    expect(logMessage).toHaveBeenCalledWith('diagnostics.saved', 'success');
  });
});
