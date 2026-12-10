import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  Checkbox,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Typography
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { API } from '../../services/api.js';
import ParametersPage from '../Parameters/Parameters';
import MonitorPage from '../Monitor/Monitor';

const STATUS_COLORS: Record<string, any> = {
  ready: 'default',
  running: 'info',
  waiting: 'warning',
  completed: 'success',
  failed: 'error',
  cancelled: 'default',
  pending: 'default',
  skipped: 'default'
};

function PipelineStatusChip({ status }: { status: string }) {
  const { t } = useTranslation();
  return (
    <Chip
      size="small"
      variant="outlined"
      color={STATUS_COLORS[status] ?? 'default'}
      label={t(`pipeline.statuses.${status}`) || status}
      sx={{ width: 96, fontWeight: 500 }}
    />
  );
}

export default function PipelineRunPage({
  runId,
  instancesList,
  refreshInstancesList,
  refreshPipelineRuns,
  setItem,
  logMessage,
  showHiddenParams
}: {
  runId: string;
  instancesList: any[];
  refreshInstancesList: () => void;
  refreshPipelineRuns: () => void;
  setItem: (id: string) => void;
  logMessage: (message: string, severity?: string) => void;
  showHiddenParams: boolean;
}) {
  const { t } = useTranslation();
  const [run, setRun] = useState<any>(null);
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [validation, setValidation] = useState<any>(null);
  const [stageConfig, setStageConfig] = useState<any>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteOutputs, setDeleteOutputs] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await API.getPipelineRun(runId);
    if (!result.ok) {
      logMessage(result.error?.message ?? 'Failed to load pipeline run', 'error');
      return;
    }
    setRun(result.data);
    setSelectedStepId((current) => {
      if (current && result.data.steps?.some((step: any) => step.id === current)) return current;
      const preferred =
        result.data.steps?.find((step: any) => step.status === 'running') ??
        result.data.steps?.find((step: any) => step.status === 'ready') ??
        result.data.steps?.[0];
      return preferred?.id ?? '';
    });
  }, [runId, logMessage]);

  useEffect(() => {
    void load();
    void API.validatePipelineRun(runId).then((result) => {
      if (result.ok) setValidation(result.data);
    });
  }, [runId, load, instancesList]);

  const selectedStep = useMemo(
    () => run?.steps?.find((step: any) => step.id === selectedStepId),
    [run, selectedStepId]
  );
  const selectedInstance = useMemo(() => {
    if (!selectedStep) return null;
    return (
      instancesList.find((entry) => entry.instance?.id === selectedStep.instanceId)?.instance ?? null
    );
  }, [instancesList, selectedStep]);

  useEffect(() => {
    let cancelled = false;
    setStageConfig(null);
    if (!selectedInstance) return;
    void API.getWorkflowInstanceConfig(selectedInstance).then((result) => {
      if (cancelled) return;
      if (result.ok) setStageConfig(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedInstance?.id]);

  const derivedParams = useMemo(() => {
    if (!selectedStep) return {};
    return {
      ...(stageConfig?.managed ?? {}),
      ...(selectedStep.inputBindings ?? {})
    };
  }, [selectedStep, stageConfig]);

  const reloadAll = async () => {
    await load();
    refreshInstancesList();
    refreshPipelineRuns();
  };

  const runAction = async (fn: () => Promise<any>) => {
    setBusy(true);
    try {
      const result = await fn();
      if (!result.ok) {
        logMessage(result.error?.message ?? 'Pipeline action failed', 'error');
      } else {
        await reloadAll();
      }
    } catch (err: any) {
      logMessage(err?.message ?? 'Pipeline action failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const onStart = async () => {
    setBusy(true);
    try {
      const validationResult = await API.validatePipelineRun(runId);
      if (validationResult.ok) {
        setValidation(validationResult.data);
        if (!validationResult.data.ok) {
          const first = validationResult.data.issues?.[0];
          if (first?.stepId) setSelectedStepId(first.stepId);
          logMessage('Fix the highlighted stage parameters before starting.', 'error');
          return;
        }
      }
      const result = await API.startPipelineRun(runId);
      if (!result.ok) logMessage(result.error?.message ?? 'Failed to start pipeline', 'error');
      else await reloadAll();
    } finally {
      setBusy(false);
    }
  };

  const onContinue = (unattended = false) =>
    runAction(() => API.continuePipelineRun(runId, { unattended }));

  const onCancel = () => {
    if (!window.confirm(t('pipeline.cancel-confirm'))) return;
    void runAction(() => API.cancelPipelineRun(runId));
  };

  const onDelete = async () => {
    setDeleteOpen(false);
    setBusy(true);
    try {
      const result = await API.deletePipelineRun(runId, { deleteOutputs });
      if (!result.ok) {
        logMessage(result.error?.message ?? 'Failed to delete pipeline', 'error');
      } else {
        refreshInstancesList();
        refreshPipelineRuns();
        setItem('');
      }
    } finally {
      setBusy(false);
    }
  };

  const onRetry = () => {
    if (!selectedStepId) return;
    void runAction(() => API.retryPipelineRunFromStage(runId, selectedStepId));
  };

  if (!run) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
        <CircularProgress />
      </Box>
    );
  }

  const blockingSteps = (validation?.issues ?? []).map((issue: any) => issue.stepId);
  const selectedIssues = (validation?.issues ?? []).filter(
    (issue: any) => issue.stepId === selectedStepId
  );

  const selectedReady = selectedStep && ['pending', 'ready', 'skipped'].includes(selectedStep.status);
  const selectedRunning = selectedStep && ['running', 'completed', 'failed', 'cancelled'].includes(selectedStep.status);

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="h6" sx={{ flex: 1, minWidth: 220 }}>
          {run.name}
        </Typography>
        <PipelineStatusChip status={run.status} />
        {run.status === 'ready' && (
          <Button variant="contained" disabled={busy} onClick={onStart}>
            {t('pipeline.start')}
          </Button>
        )}
        {run.status === 'waiting' && (
          <>
            <Button variant="contained" disabled={busy} onClick={() => onContinue(false)}>
              {t('pipeline.continue')}
            </Button>
            <Button variant="outlined" disabled={busy} onClick={() => onContinue(true)}>
              {t('pipeline.continue-unattended')}
            </Button>
          </>
        )}
        {run.status === 'running' && (
          <Button variant="outlined" color="warning" disabled={busy} onClick={onCancel}>
            {t('pipeline.cancel')}
          </Button>
        )}
        {(run.status === 'failed' || run.status === 'cancelled') && selectedStepId && (
          <Button variant="outlined" disabled={busy} onClick={onRetry}>
            {t('pipeline.retry-from-stage')}
          </Button>
        )}
        <Button variant="outlined" onClick={() => API.openPipelineOutput(runId)}>
          {t('pipeline.open-output')}
        </Button>
        <Button
          variant="outlined"
          color="error"
          disabled={busy || run.status === 'running'}
          onClick={() => setDeleteOpen(true)}
        >
          {t('pipeline.delete')}
        </Button>
      </Box>

      {run.status === 'waiting' && (
        <Alert severity="warning">
          {t('pipeline.waiting-message', {
            steps: run.steps
              .filter((step: any) => run.blockedStepIds?.includes(step.id))
              .map((step: any) => step.id)
              .join(', ')
          })}
        </Alert>
      )}
      {validation && !validation.ok && (
        <Alert severity="error">
          {t('pipeline.validation-summary', {
            count: validation.issues.length,
            steps: Array.from(new Set(blockingSteps)).join(', ')
          })}
        </Alert>
      )}

      <Box sx={{ display: 'flex', gap: 2, flex: 1, minHeight: 0 }}>
        <Paper variant="outlined" sx={{ width: 280, flexShrink: 0, overflowY: 'auto' }}>
          <List dense>
            {run.steps.map((step: any) => {
              const issueCount = (validation?.issues ?? []).filter(
                (issue: any) => issue.stepId === step.id
              ).length;
              return (
                <ListItemButton
                  key={step.id}
                  selected={step.id === selectedStepId}
                  onClick={() => setSelectedStepId(step.id)}
                >
                  <ListItemText
                    primary={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <span style={{ flex: 1 }}>{step.id}</span>
                        {issueCount > 0 && <Chip size="small" color="error" label={issueCount} />}
                      </Box>
                    }
                    secondary={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
                        <PipelineStatusChip status={step.status} />
                        <Typography variant="caption" noWrap sx={{ flex: 1 }}>
                          {step.workflowName}
                        </Typography>
                      </Box>
                    }
                  />
                </ListItemButton>
              );
            })}
          </List>
        </Paper>

        <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto' }}>
          {selectedStep && (
            <>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                <Typography variant="subtitle1" sx={{ flex: 1 }}>
                  {selectedStep.id} · {selectedStep.workflowName}
                </Typography>
                {selectedIssues.length > 0 && (
                  <Chip size="small" color="error" label={selectedIssues[0].message} />
                )}
              </Box>
              {selectedIssues.length > 0 && (
                <Alert severity="error" sx={{ mb: 1 }}>
                  {selectedIssues.map((issue: any) => (
                    <div key={`${issue.stepId}-${issue.message}`}>{issue.message}</div>
                  ))}
                </Alert>
              )}
              {selectedReady && selectedInstance && (
                <ParametersPage
                  key={`${selectedStep.instanceId}-${stageConfig ? 'cfg' : 'loading'}`}
                  instance={selectedInstance}
                  refreshInstancesList={reloadAll}
                  showHiddenParams={showHiddenParams}
                  logMessage={logMessage}
                  embedded
                  startOnParamsTab
                  derivedParams={derivedParams}
                  initialProfile={selectedStep.profile}
                  onProfileChange={(profile) => {
                    void API.savePipelineStageProfile(runId, selectedStep.id, profile);
                  }}
                />
              )}
              {selectedRunning && selectedInstance && (
                <MonitorPage
                  instance={selectedInstance}
                  logMessage={logMessage}
                  onRestart={onRetry}
                  onRefresh={reloadAll}
                  showHiddenParams={showHiddenParams}
                />
              )}
              {!selectedInstance && (
                <Alert severity="warning">{t('pipeline.stage-instance-missing')}</Alert>
              )}
              {selectedStep.error && <Alert severity="error">{selectedStep.error}</Alert>}
              {selectedStep.inputBindings && Object.keys(selectedStep.inputBindings).length > 0 && (
                <Paper variant="outlined" sx={{ p: 1, mt: 1 }}>
                  <Typography variant="subtitle2">{t('pipeline.bound-inputs')}</Typography>
                  {Object.entries(selectedStep.inputBindings).map(([key, value]) => (
                    <Typography key={key} variant="body2" component="div">
                      <strong>{key}</strong>: {String(value)}
                    </Typography>
                  ))}
                </Paper>
              )}
            </>
          )}
        </Box>
      </Box>

      <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)}>
        <DialogTitle>{t('pipeline.delete')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('pipeline.delete-confirm', { name: run.name })}
          </DialogContentText>
          <FormControlLabel
            control={
              <Checkbox
                checked={deleteOutputs}
                onChange={(event) => setDeleteOutputs(event.target.checked)}
              />
            }
            label={t('pipeline.delete-outputs')}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteOpen(false)}>{t('common.cancel')}</Button>
          <Button color="error" variant="contained" onClick={onDelete}>
            {t('pipeline.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
