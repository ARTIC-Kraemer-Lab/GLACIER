import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import ParametersPage from '../../../src/renderer/pages/Parameters/Parameters';

const api = vi.hoisted(() => ({
  getAvailableProfiles: vi.fn(),
  settingsGet: vi.fn(),
  getWorkflowInstanceConfig: vi.fn(),
  getWorkflowSchema: vi.fn(),
  getWorkflowInstanceParams: vi.fn(),
  getWorkflowReadme: vi.fn(),
  getWorkflowLicense: vi.fn(),
  isValidWorkflowRepo: vi.fn(),
  getInstanceResourceCheck: vi.fn(),
  saveWorkflowInstanceParams: vi.fn(),
  showSaveDialog: vi.fn(),
  writeTextFile: vi.fn(),
  pickFile: vi.fn(),
  readTextFile: vi.fn()
}));

vi.mock('../../../src/renderer/services/api.js', () => ({ API: api }));
vi.mock('@jsonforms/react', () => ({
  JsonForms: (props: any) => (
    <div
      data-testid="jsonforms"
      data-show-descriptions={String(props.config?.showUnfocusedDescription)}
    />
  )
}));
vi.mock('../../../src/renderer/pages/Parameters/renderers', () => ({ renderers: [] }));
vi.mock('@jsonforms/core', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createDefaultValue: () => ({ max_cpus: 2 }) };
});

function baseInstance(overrides = {}) {
  return {
    id: 'instance-1',
    name: 'run-1',
    draft: false,
    workflow_version: { name: 'owner/repo@v1.0', path: '/workflows/owner/repo@v1.0' },
    ...overrides
  };
}

function renderPage(props = {}) {
  const logMessage = vi.fn();
  const ensureInstance = vi.fn().mockResolvedValue(baseInstance());
  render(
    <ParametersPage
      instance={baseInstance()}
      refreshInstancesList={vi.fn()}
      showHiddenParams={false}
      logMessage={logMessage}
      onEditComplete={vi.fn()}
      onLaunchSuccess={vi.fn()}
      startOnParamsTab={true}
      ensureInstance={ensureInstance}
      {...props}
    />
  );
  return { logMessage, ensureInstance };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getAvailableProfiles.mockResolvedValue({ ok: true, data: ['standard'] });
  api.settingsGet.mockImplementation((key: string) =>
    Promise.resolve({
      ok: true,
      data: key === 'alwaysShowDescriptions'
    })
  );
  api.getWorkflowInstanceConfig.mockResolvedValue({
    ok: true,
    data: {
      schema: { properties: { max_cpus: { type: 'integer' } } },
      defaults: { max_cpus: 2 },
      managed: { outdir: '/output' },
      lastRunFrom: null,
      warnings: []
    }
  });
  api.getWorkflowInstanceParams.mockResolvedValue({
    ok: true,
    data: { max_cpus: 2, outdir: '/output' }
  });
  api.getWorkflowReadme.mockResolvedValue({ ok: true, data: '' });
  api.getWorkflowLicense.mockResolvedValue({ ok: true, data: '' });
  api.isValidWorkflowRepo.mockResolvedValue({ ok: true, data: true });
  api.getInstanceResourceCheck.mockResolvedValue({ ok: true, data: null });
  api.saveWorkflowInstanceParams.mockResolvedValue({ ok: true, data: {} });
});

describe('Parameters defaults button', () => {
  it('is disabled when the form already holds the resolved defaults', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: 'parameters.defaults' });
    await waitFor(() => expect(button).toBeDisabled());
  });

  it('resets edited parameters to catalogue and managed defaults', async () => {
    api.getWorkflowInstanceParams.mockResolvedValue({ ok: true, data: { max_cpus: 8 } });
    const { logMessage } = renderPage();

    const button = await screen.findByRole('button', { name: 'parameters.defaults' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'parameters.defaults' }));

    await waitFor(() =>
      expect(api.saveWorkflowInstanceParams).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'instance-1' }),
        { max_cpus: 2, outdir: '/output' }
      )
    );
    expect(logMessage).toHaveBeenCalledWith('parameters.reset-done');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'parameters.defaults' })).toBeDisabled()
    );
  });

  it('materialises a draft with the reset defaults', async () => {
    api.getWorkflowInstanceParams.mockResolvedValue({ ok: true, data: { max_cpus: 9 } });
    const { ensureInstance } = renderPage({
      instance: baseInstance({ draft: true, id: '__draft__' }),
      defaults: { max_cpus: 2 },
      managed: { outdir: '/output' },
      initialSchema: { properties: { max_cpus: { type: 'integer' } } },
      lastRunFrom: 'happy-fox',
      entry: { workflow: 'Sleep quick' }
    });

    // A draft never asks the backend for a schema snapshot.
    expect(api.getWorkflowInstanceConfig).not.toHaveBeenCalled();
    expect(await screen.findByText(/parameters.last-run-banner/)).toBeInTheDocument();
    expect(screen.getByText(/Sleep quick/)).toBeInTheDocument();

    const button = await screen.findByRole('button', { name: 'parameters.defaults' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'parameters.defaults' }));

    await waitFor(() =>
      expect(ensureInstance).toHaveBeenCalledWith({ max_cpus: 2, outdir: '/output' })
    );
  });

  it('shows configuration warnings from catalogue overrides', async () => {
    api.getWorkflowInstanceConfig.mockResolvedValue({
      ok: true,
      data: {
        schema: { properties: { max_cpus: { type: 'integer' } } },
        defaults: { max_cpus: 2 },
        managed: {},
        lastRunFrom: null,
        warnings: ['Config patches unknown parameter "foo"; ignored.']
      }
    });
    renderPage();
    expect(await screen.findByText('parameters.config-warning')).toBeInTheDocument();
  });

  it('passes the always-show-descriptions setting to the form', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('jsonforms')).toHaveAttribute('data-show-descriptions', 'true')
    );
  });

  it('passes focus-only descriptions to the form when configured', async () => {
    api.settingsGet.mockResolvedValue({ ok: true, data: false });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('jsonforms')).toHaveAttribute('data-show-descriptions', 'false')
    );
  });
});
