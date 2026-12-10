import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
  Typography
} from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * Shows a checkpoint prompt for one waiting pipeline at a time. Multiple
 * waiting runs are queued; dismissing the dialog reveals the next one.
 */
export default function PipelineCheckpointDialog({
  pipelineRuns,
  onContinue,
  onReview,
  onStop
}: {
  pipelineRuns: any[];
  onContinue: (runId: string, unattended?: boolean) => void;
  onReview: (runId: string, stepId?: string) => void;
  onStop: (runId: string) => void;
}) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<string[]>([]);

  useEffect(() => {
    const waiting = new Set(
      pipelineRuns.filter((run) => run.status === 'waiting').map((run) => run.id)
    );
    setDismissed((current) => current.filter((id) => waiting.has(id)));
  }, [pipelineRuns]);

  const run = pipelineRuns.find(
    (candidate) => candidate.status === 'waiting' && !dismissed.includes(candidate.id)
  );
  if (!run) return null;

  const blocked = run.steps.filter((step: any) => run.blockedStepIds?.includes(step.id));
  const nextStep = blocked[0]?.id;

  const close = () => setDismissed((current) => [...current, run.id]);

  return (
    <Dialog open onClose={close} maxWidth="sm" fullWidth>
      <DialogTitle>{t('pipeline.checkpoint-title', { name: run.name })}</DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 1 }}>{t('pipeline.checkpoint-message')}</Typography>
        <Alert severity="info" sx={{ mb: 1 }}>
          {t('pipeline.checkpoint-next')}:{' '}
          {blocked.map((step: any) => step.id).join(', ') || t('pipeline.unknown-stage')}
        </Alert>
        <List dense>
          {run.steps.map((step: any) => (
            <ListItem key={step.id}>
              <ListItemText
                primary={`${step.id} · ${step.workflowName}`}
                secondary={t(`pipeline.step-statuses.${step.status}`) || step.status}
              />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions>
        <Button color="error" onClick={() => onStop(run.id)}>
          {t('pipeline.stop')}
        </Button>
        <Button onClick={close}>{t('pipeline.review-later')}</Button>
        <Button
          onClick={() => {
            close();
            onReview(run.id, nextStep);
          }}
        >
          {t('pipeline.review-next')}
        </Button>
        <Button variant="contained" onClick={() => onContinue(run.id, true)}>
          {t('pipeline.continue-unattended')}
        </Button>
        <Button
          variant="contained"
          onClick={() => {
            close();
            onContinue(run.id, false);
          }}
        >
          {t('pipeline.continue')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
