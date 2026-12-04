import React from 'react';
import {
  Box,
  Typography,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions
} from '@mui/material';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { API } from '../../services/api.js';
import { WorkflowStatus } from '../../../types/types.js';
import { useTranslation } from 'react-i18next';
import CollectDebugDialog from '../../components/CollectDebugDialog.js';
import CancelWorkflowDialog from './CancelWorkflowDialog.js';

type ExecutionAction = 'resume' | 'restart';

const ACTION_LABEL: Record<ExecutionAction, string> = {
  resume: 'monitor.execution.resume',
  restart: 'monitor.execution.restart'
};

const ACTION_CONFIRM: Record<ExecutionAction, string> = {
  resume: 'monitor.execution.resume-confirm',
  restart: 'monitor.execution.restart-confirm'
};

export default function HeaderMenu({ instance, logMessage, onRestart, onRefresh }) {
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = React.useState<null | HTMLElement>(null);
  const [busy, setBusy] = React.useState(false);
  // Execution action awaiting confirmation in the in-app dialog. A native
  // window.confirm cannot be driven reliably by automation on every platform.
  const [pendingAction, setPendingAction] = React.useState<ExecutionAction | null>(null);
  // Held until the menu's exit transition completes, so focus moves cleanly
  // from the menu into the dialog.
  const [queuedAction, setQueuedAction] = React.useState<ExecutionAction | null>(null);
  const [debugDialogOpen, setDebugDialogOpen] = React.useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false);

  React.useEffect(() => {
    setBusy(false);
    setPendingAction(null);
    setQueuedAction(null);
    setDebugDialogOpen(false);
    setCancelDialogOpen(false);
  }, [instance.id]);

  const handleExecutionActionsMenuClose = () => {
    setAnchorEl(null);
  };

  const requestExecutionAction = (action: ExecutionAction) => {
    // Move focus out of the closing menu so it is never inside an aria-hidden
    // ancestor while the confirmation dialog takes over.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    handleExecutionActionsMenuClose();
    setQueuedAction(action);
  };

  const handleExecutionActionsMenuExited = () => {
    if (queuedAction) {
      setPendingAction(queuedAction);
      setQueuedAction(null);
    }
  };

  const closeConfirm = () => {
    setPendingAction(null);
  };

  const performExecutionResume = async () => {
    const result = await API.runWorkflow(instance, {}, { resume: true });
    if (!result.ok) {
      logMessage(`Resume failed: ${result.error.message}`);
      return;
    }
    logMessage(`${t('monitor.execution.resuming')}: ${instance.id}.`);
    if (onRefresh) onRefresh();
  };

  const stopWithVerification = async (mode: 'graceful' | 'force'): Promise<boolean> => {
    const started = await API.startWorkflowStop(instance, mode);
    if (!started.ok) {
      logMessage(`Stop failed: ${started.error.message}`);
      return false;
    }
    const stopId = started.data.id;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const status = await API.queryWorkflowStopStatus(stopId);
      if (!status.ok || !status.data) {
        logMessage(`Stop status failed: ${status.ok ? 'not found' : status.error.message}`);
        return false;
      }
      if (status.data.phase === 'completed') return true;
      if (status.data.phase === 'failed') {
        logMessage(status.data.message ?? t('monitor.execution.cancel-unconfirmed'));
        return false;
      }
    }
    logMessage(t('monitor.execution.cancel-unconfirmed'));
    return false;
  };

  const performExecutionRestart = async () => {
    if (instance.status === WorkflowStatus.Running) {
      const stopped = await stopWithVerification('graceful');
      if (!stopped) {
        logMessage(t('monitor.execution.cancel-unconfirmed'));
        return;
      }
    }
    logMessage(`${t('monitor.execution.restarting')}: ${instance.id}.`);
    if (onRestart) onRestart(instance.id);
  };

  const handleConfirm = () => {
    const action = pendingAction;
    if (!action) return;
    setPendingAction(null);
    switch (action) {
      case 'resume':
        performExecutionResume();
        break;
      case 'restart':
        performExecutionRestart();
        break;
    }
  };

  const handleOpenResultsFolder = () => {
    API.openResultsFolder(instance);
  };

  return (
    <Box display="flex" justifyContent="space-between" alignItems="center" p={2}>
      <Button
        id="execution-actions-button"
        aria-controls={anchorEl ? 'execution-actions' : undefined}
        aria-haspopup="true"
        aria-expanded={anchorEl ? 'true' : undefined}
        onClick={(event) => setAnchorEl(event.currentTarget)}
        variant="contained"
      >
        {t('monitor.execution.actions')}
      </Button>
      <Menu
        id="execution-actions"
        aria-labelledby="execution-actions-label"
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={handleExecutionActionsMenuClose}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        // Do not pull focus back to the actions button when the menu closes:
        // the confirmation dialog opens straight away and owns focus.
        disableRestoreFocus
        slotProps={{ transition: { onExited: handleExecutionActionsMenuExited } }}
      >
        {instance.status === WorkflowStatus.Running && (
          <MenuItem
            id="execution-cancel"
            disabled={busy}
            onClick={() => {
              handleExecutionActionsMenuClose();
              setCancelDialogOpen(true);
            }}
          >
            {t('monitor.execution.cancel')}
          </MenuItem>
        )}
        {instance.status !== WorkflowStatus.Running && (
          <MenuItem
            id="execution-resume"
            disabled={busy}
            onClick={() => requestExecutionAction('resume')}
          >
            {t('monitor.execution.resume')}
          </MenuItem>
        )}
        <MenuItem
          id="execution-restart"
          disabled={busy}
          onClick={() => requestExecutionAction('restart')}
        >
          {t('monitor.execution.restart')}
        </MenuItem>
        <MenuItem
          id="execution-collect-debug"
          disabled={busy}
          onClick={() => {
            handleExecutionActionsMenuClose();
            setDebugDialogOpen(true);
          }}
        >
          {t('diagnostics.action')}
        </MenuItem>
      </Menu>

      <CollectDebugDialog
        open={debugDialogOpen}
        onClose={() => setDebugDialogOpen(false)}
        instance={instance}
        logMessage={logMessage}
      />

      <CancelWorkflowDialog
        open={cancelDialogOpen}
        instance={instance}
        onClose={() => setCancelDialogOpen(false)}
        onRefresh={onRefresh ?? (() => {})}
        logMessage={logMessage}
      />

      <Dialog
        data-testid="execution-confirm-dialog"
        open={pendingAction !== null}
        onClose={closeConfirm}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>{pendingAction ? t(ACTION_LABEL[pendingAction]) : ''}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {pendingAction ? t(ACTION_CONFIRM[pendingAction]) : ''}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button id="execution-confirm-dismiss" onClick={closeConfirm}>
            {t('common.cancel')}
          </Button>
          <Button
            id="execution-confirm-okay"
            variant="contained"
            color={pendingAction === 'force-cancel' ? 'error' : 'primary'}
            onClick={handleConfirm}
          >
            {t('monitor.execution.confirm')}
          </Button>
        </DialogActions>
      </Dialog>

      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          px: 2
        }}
      >
        <Typography variant="h6" sx={{ textAlign: 'center' }} data-testid="instance-name">
          {instance.name}
        </Typography>
        <Typography variant="subtitle1" sx={{ textAlign: 'center' }}>
          {instance.workflow_version.name}
        </Typography>
      </Box>

      <Button
        id="open-results-folder-button"
        onClick={() => handleOpenResultsFolder()}
        variant="contained"
      >
        {t('monitor.open-results-folder')}
      </Button>
    </Box>
  );
}
