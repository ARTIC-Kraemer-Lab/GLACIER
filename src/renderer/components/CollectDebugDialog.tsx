import React from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { API } from '../services/api.js';
import { getAppLogs } from '../services/appLog.js';

interface CollectDebugDialogProps {
  open: boolean;
  onClose: () => void;
  instance?: any;
  logMessage?: (message: string, level?: string) => void;
  onSaved?: (path: string) => void;
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

export default function CollectDebugDialog({
  open,
  onClose,
  instance,
  logMessage,
  onSaved
}: CollectDebugDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleCollect = async () => {
    setError(null);
    const name = instance?.name ? `-${instance.name}` : '';
    const defaultPath = `glacier-logs${name}-${timestampForFilename()}.txt`;
    const saveResult = await API.showSaveDialog({
      defaultPath,
      filters: [{ name: 'Text report', extensions: ['txt'] }]
    });
    if (!saveResult.ok) {
      // The web file-browser fallback reports cancellation as an error.
      if (saveResult.error?.message === 'User cancelled') {
        onClose();
        return;
      }
      setError(saveResult.error?.message ?? 'Unable to choose a destination.');
      return;
    }
    if (!saveResult.data) {
      onClose();
      return;
    }

    setBusy(true);
    try {
      const appLogs = getAppLogs();
      const result = await API.collectDebugInfo(instance ?? null, saveResult.data, appLogs);
      if (!result.ok) {
        const message = result.error?.message ?? 'Unknown error';
        setError(message);
        logMessage?.(t('diagnostics.failed', { error: message }), 'error');
        return;
      }
      const savedPath = result.data?.path ?? saveResult.data;
      const message = t('diagnostics.saved', { path: savedPath });
      logMessage?.(message, 'success');
      onSaved?.(savedPath);
      onClose();
    } catch (err: any) {
      const message = err?.message ?? String(err);
      setError(message);
      logMessage?.(t('diagnostics.failed', { error: message }), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('diagnostics.title')}</DialogTitle>
      <DialogContent>
        <Alert severity="warning" sx={{ mb: 2 }}>
          {t('diagnostics.privacy-warning')}
        </Alert>
        <DialogContentText>
          {instance
            ? t('diagnostics.instance-description', {
                name: instance.name,
                workflow: instance.workflow_version?.name ?? ''
              })
            : t('diagnostics.application-description')}
        </DialogContentText>
        {error && (
          <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button id="collect-debug-cancel" onClick={handleClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button id="collect-debug-save" variant="contained" onClick={handleCollect} disabled={busy}>
          {busy ? t('diagnostics.collecting') : t('diagnostics.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
