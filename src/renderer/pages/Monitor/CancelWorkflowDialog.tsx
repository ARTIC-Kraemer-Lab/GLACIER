import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography
} from '@mui/material';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import PlayCircleIcon from '@mui/icons-material/PlayCircle';
import StopCircleOutlinedIcon from '@mui/icons-material/StopCircleOutlined';
import { API } from '../../services/api.js';
import { useTranslation } from 'react-i18next';
import { StopStatus, StopTarget } from '../../../types/stop.js';

interface Props {
  open: boolean;
  instance: any;
  onClose: () => void;
  onRefresh: () => void;
  logMessage: (message: string, level?: 'info' | 'success' | 'error' | 'warning') => void;
}

function elapsed(from?: string, to?: string): string {
  if (!from) return '';
  const start = new Date(from).getTime();
  const end = to ? new Date(to).getTime() : Date.now();
  if (isNaN(start) || isNaN(end)) return '';
  const seconds = Math.max(0, (end - start) / 1000);
  return `${seconds.toFixed(1)}s`;
}

function TargetRow({ target }: { target: StopTarget }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = React.useState(false);
  const running = target.state === 'running';
  const stopping = target.state === 'stopping';
  const failed = target.state === 'failed';
  const canExpand = Boolean(target.command && target.command !== target.detail);

  return (
    <Box
      data-testid={`cancel-target-${target.id}`}
      sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, py: 0.75 }}
    >
      {failed ? (
        <ErrorOutlineIcon
          data-testid="cancel-target-failed"
          color="error"
          fontSize="small"
          sx={{ mt: '2px' }}
        />
      ) : running ? (
        <PlayCircleIcon
          data-testid="cancel-target-running"
          color="info"
          fontSize="small"
          sx={{ mt: '2px' }}
        />
      ) : stopping ? (
        <HourglassEmptyIcon
          data-testid="cancel-target-stopping"
          color="disabled"
          fontSize="small"
          sx={{ mt: '2px' }}
        />
      ) : (
        <StopCircleOutlinedIcon
          data-testid="cancel-target-stopped"
          color="warning"
          fontSize="small"
          sx={{ mt: '2px' }}
        />
      )}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2">{target.label}</Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: 'block', overflowWrap: 'anywhere' }}
        >
          {target.detail}
        </Typography>
        {canExpand && (
          <>
            <Button
              size="small"
              onClick={() => setExpanded((value) => !value)}
              endIcon={expanded ? <ExpandLess /> : <ExpandMore />}
              sx={{ p: 0, mt: 0.25, minWidth: 0, textTransform: 'none' }}
            >
              {expanded ? t('monitor.cancel.hide-command') : t('monitor.cancel.show-command')}
            </Button>
            {expanded && (
              <Box
                component="pre"
                sx={{
                  m: 0,
                  mt: 0.5,
                  p: 0.75,
                  borderRadius: 1,
                  bgcolor: 'action.hover',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all'
                }}
              >
                {target.command}
              </Box>
            )}
          </>
        )}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
        {target.state === 'stopped'
          ? `${t('monitor.cancel.stopped')} ${elapsed(target.startedAt, target.stoppedAt)}`
          : failed
            ? t('monitor.cancel.failed')
            : stopping
              ? t('monitor.cancel.stopping-target')
              : `${t('monitor.cancel.running')} ${elapsed(target.startedAt)}`}
      </Typography>
    </Box>
  );
}

export default function CancelWorkflowDialog({
  open,
  instance,
  onClose,
  onRefresh,
  logMessage
}: Props) {
  const { t } = useTranslation();
  const [status, setStatus] = React.useState<StopStatus | null>(null);
  const [stopId, setStopId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmForceOpen, setConfirmForceOpen] = React.useState(false);
  const refreshRef = React.useRef(onRefresh);
  refreshRef.current = onRefresh;
  const instanceRef = React.useRef(instance);
  instanceRef.current = instance;
  // Keep the active stop id across close/reopen so reopening the dialog shows
  // the operation still running instead of offering a duplicate stop.
  const activeStopRef = React.useRef<{ id: string; instanceId: string } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    if (activeStopRef.current?.instanceId === instance.id) {
      setLoading(false);
      setStopId(activeStopRef.current.id);
      return;
    }
    activeStopRef.current = null;
    let cancelled = false;
    setStatus(null);
    setStopId(null);
    setError(null);
    setLoading(true);
    API.inspectWorkflowTargets(instanceRef.current).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error?.message ?? 'Failed to inspect workflow targets.');
        return;
      }
      setStatus(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [open, instance.id]);

  React.useEffect(() => {
    if (!stopId) return;
    const interval = setInterval(() => {
      API.queryWorkflowStopStatus(stopId).then((result) => {
        if (!result.ok || !result.data) {
          setError(result.ok ? 'Stop operation not found.' : result.error?.message);
          return;
        }
        setStatus(result.data);
        if (result.data.phase === 'completed') {
          if (activeStopRef.current?.id === result.data.id) activeStopRef.current = null;
          setStopId(null);
          logMessage(t('monitor.cancel.completed'), 'success');
          refreshRef.current();
        } else if (result.data.phase === 'failed') {
          if (activeStopRef.current?.id === result.data.id) activeStopRef.current = null;
          setStopId(null);
          logMessage(result.data.message ?? t('monitor.cancel.unconfirmed'), 'error');
        }
      });
    }, 500);
    return () => clearInterval(interval);
  }, [stopId, logMessage, t]);

  const startStop = async (mode: 'graceful' | 'force') => {
    setError(null);
    setLoading(true);
    const result = await API.startWorkflowStop(instanceRef.current, mode);
    setLoading(false);
    if (!result.ok) {
      setError(result.error?.message ?? 'Failed to start stop operation.');
      return;
    }
    // The backend starts with an empty target list while it discovers fresh
    // state; retain the review targets so the dialog does not collapse and
    // repopulate during the transition.
    setStatus((previous) => ({
      ...result.data,
      targets: result.data.targets.length > 0 ? result.data.targets : (previous?.targets ?? [])
    }));
    activeStopRef.current = { id: result.data.id, instanceId: instanceRef.current.id };
    setStopId(result.data.id);
  };

  const isBusy = loading || status?.phase === 'stopping' || status?.phase === 'verifying';
  const hasTargets = (status?.targets?.length ?? 0) > 0;
  const failed = status?.phase === 'failed';

  const closeDialog = () => {
    if (isBusy) {
      logMessage(t('monitor.cancel.closed-running'), 'info');
    }
    onClose();
  };
  return (
    <>
      <Dialog open={open} onClose={closeDialog} maxWidth="sm" fullWidth data-testid="cancel-dialog">
        <DialogTitle>{t('monitor.cancel.title', { name: instance.name })}</DialogTitle>
        <DialogContent dividers sx={{ minHeight: 220 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {status?.phase === 'reviewing'
              ? t('monitor.cancel.review')
              : status?.phase === 'completed'
                ? t('monitor.cancel.completed')
                : failed
                  ? (status?.message ?? t('monitor.cancel.unconfirmed'))
                  : t('monitor.cancel.stopping')}
          </Typography>

          {loading && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 2 }}>
              <CircularProgress size={18} />
              <Typography variant="body2">{t('monitor.cancel.identifying')}</Typography>
            </Box>
          )}

          {!loading && !hasTargets && status?.phase === 'reviewing' && (
            <Alert severity="info" sx={{ mt: 1 }}>
              {t('monitor.cancel.none')}
            </Alert>
          )}

          {error && (
            <Alert severity="error" sx={{ mt: 1 }}>
              {error}
            </Alert>
          )}

          {status?.targets?.map((target) => (
            <TargetRow key={target.id} target={target} />
          ))}

          {status?.phase === 'failed' && (
            <Alert severity="warning" sx={{ mt: 1 }}>
              {t('monitor.cancel.force-hint')}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button id="cancel-close-button" type="button" onClick={closeDialog}>
            {t('common.close')}
          </Button>
          {status?.phase === 'reviewing' && (
            <>
              <Button
                id="cancel-force-review-button"
                type="button"
                variant="outlined"
                color="error"
                disabled={loading || !hasTargets}
                onClick={() => setConfirmForceOpen(true)}
              >
                {t('monitor.cancel.force')}
              </Button>
              <Button
                id="cancel-stop-button"
                type="button"
                variant="contained"
                disabled={loading || !hasTargets}
                onClick={() => startStop('graceful')}
              >
                {t('monitor.cancel.stop')}
              </Button>
            </>
          )}
          {failed && (
            <Button
              id="cancel-force-button"
              type="button"
              variant="contained"
              color="error"
              disabled={loading}
              onClick={() => setConfirmForceOpen(true)}
            >
              {t('monitor.cancel.force')}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      <Dialog
        open={confirmForceOpen}
        onClose={() => setConfirmForceOpen(false)}
        maxWidth="xs"
        fullWidth
        data-testid="cancel-force-confirm"
      >
        <DialogTitle>{t('monitor.cancel.force-title')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2">{t('monitor.cancel.force-confirm')}</Typography>
        </DialogContent>
        <DialogActions>
          <Button type="button" onClick={() => setConfirmForceOpen(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            id="cancel-force-confirm-button"
            type="button"
            variant="contained"
            color="error"
            onClick={() => {
              setConfirmForceOpen(false);
              void startStop('force');
            }}
          >
            {t('monitor.cancel.force')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
