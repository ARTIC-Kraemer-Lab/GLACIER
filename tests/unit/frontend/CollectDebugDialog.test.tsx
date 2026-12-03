import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CollectDebugDialog from '../../../src/renderer/components/CollectDebugDialog';

const api = vi.hoisted(() => ({
  showSaveDialog: vi.fn(),
  collectDebugInfo: vi.fn()
}));
const appLog = vi.hoisted(() => ({
  getAppLogs: vi.fn()
}));

vi.mock('../../../src/renderer/services/api.js', () => ({ API: api }));
vi.mock('../../../src/renderer/services/appLog.js', () => appLog);

const appLogEntries = [
  { timestamp: '2026-12-03T20:00:00.000Z', level: 'info', message: 'Launching workflow' },
  { timestamp: '2026-12-03T20:00:05.000Z', level: 'error', message: 'Workflow failed' }
];

const instance = {
  id: 'calm-raven',
  name: 'calm-raven',
  workflow_version: { name: 'exit1' }
};

function renderDialog(props = {}) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const logMessage = vi.fn();
  render(
    <CollectDebugDialog
      open
      onClose={onClose}
      instance={instance}
      onSaved={onSaved}
      logMessage={logMessage}
      {...props}
    />
  );
  return { onClose, onSaved, logMessage };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.showSaveDialog.mockResolvedValue({ ok: true, data: '/tmp/glacier-logs.txt' });
  api.collectDebugInfo.mockResolvedValue({
    ok: true,
    data: { path: '/tmp/glacier-logs.txt', bytes: 42 }
  });
  appLog.getAppLogs.mockReturnValue(appLogEntries);
});

describe('CollectDebugDialog', () => {
  it('warns about sensitive content before collecting', () => {
    renderDialog();

    expect(screen.getByText('diagnostics.title')).toBeInTheDocument();
    expect(screen.getByText('diagnostics.privacy-warning')).toBeInTheDocument();
    expect(api.collectDebugInfo).not.toHaveBeenCalled();
  });

  it('asks for a destination and writes the report', async () => {
    const { onClose, onSaved, logMessage } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'diagnostics.save' }));

    await waitFor(() =>
      expect(api.collectDebugInfo).toHaveBeenCalledWith(
        instance,
        '/tmp/glacier-logs.txt',
        appLogEntries
      )
    );
    const saveOptions = api.showSaveDialog.mock.calls[0][0];
    expect(saveOptions.defaultPath).toMatch(/^glacier-logs-calm-raven-.*\.txt$/);
    expect(saveOptions.filters).toEqual([{ name: 'Text report', extensions: ['txt'] }]);
    expect(logMessage).toHaveBeenCalledWith('diagnostics.saved', 'success');
    expect(onSaved).toHaveBeenCalledWith('/tmp/glacier-logs.txt');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the backend error and keeps the dialog open', async () => {
    api.collectDebugInfo.mockResolvedValue({
      ok: false,
      error: { message: 'cannot read work directory' }
    });
    const { onClose, logMessage } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'diagnostics.save' }));

    expect(await screen.findByText('cannot read work directory')).toBeInTheDocument();
    expect(logMessage).toHaveBeenCalledWith('diagnostics.failed', 'error');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes silently when the web save dialog is cancelled', async () => {
    api.showSaveDialog.mockResolvedValue({
      ok: false,
      error: { message: 'User cancelled' }
    });
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'diagnostics.save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.collectDebugInfo).not.toHaveBeenCalled();
  });

  it('can collect application-wide diagnostics from Settings', async () => {
    const { onSaved } = renderDialog({ instance: undefined });

    fireEvent.click(screen.getByRole('button', { name: 'diagnostics.save' }));

    await waitFor(() =>
      expect(api.collectDebugInfo).toHaveBeenCalledWith(
        null,
        '/tmp/glacier-logs.txt',
        appLogEntries
      )
    );
    expect(onSaved).toHaveBeenCalledWith('/tmp/glacier-logs.txt');
  });
});
