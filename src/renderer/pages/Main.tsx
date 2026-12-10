import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Box,
  Drawer,
  List,
  ListItem,
  ListItemText,
  Typography,
  Snackbar,
  Paper,
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Chip
} from '@mui/material';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import LibraryIcon from '@mui/icons-material/Apps';
import InstancesIcon from '@mui/icons-material/Storage';
import SettingsIcon from '@mui/icons-material/Settings';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemButton from '@mui/material/ListItemButton';
import { useTranslation } from 'react-i18next';

import LibraryPage from './Library/Library';
import CatalogueLoadingResultsDialog from './CatalogueLoadingResultsDialog';
import InstancesPage from './Instances';
import SettingsPage from './Settings/Settings';
import UpdateBanner from '../components/UpdateBanner';
import PipelineCheckpointDialog from '../components/PipelineCheckpointDialog';
import { SettingsKey } from '../../types/settings.js';
import { API } from '../services/api.js';
import { recordAppLog } from '../services/appLog.js';
import { recordStatusTransitions } from '../services/statusTransitions.js';

type navbar_page = 'library' | 'instances' | 'settings';
type severityLevels = 'info' | 'success' | 'warning' | 'error';

/** Sentinel id for the in-memory instance shown before anything is written to disk */
const DRAFT_INSTANCE_ID = '__draft__';

export default function MainPage({ darkMode, setDarkMode }) {
  const { t } = useTranslation();

  const [collectionsPath, setCollectionsPath] = useState('');
  const [documentsPath, setDocumentsPath] = useState('');
  const [showPathDialog, setShowPathDialog] = useState(false);
  // True only when a required path is missing, i.e. first-run setup. Reopening
  // the dialog from Settings can be cancelled without changing anything.
  const [setupRequired, setSetupRequired] = useState(false);
  const [pendingConfigPath, setPendingConfigPath] = useState('');
  const [pendingDocumentsPath, setPendingDocumentsPath] = useState('');
  const [permitAddCatalogues, setPermitAddCatalogues] = useState(true);
  const [permitCatalogueModifications, setPermitCatalogueModifications] = useState(true);
  const [permitImportShards, setPermitImportShards] = useState(true);
  const [permitAddRepos, setPermitAddRepos] = useState(true);
  const [drawerOpen] = useState(true);
  const [view, setView] = useState<navbar_page>('library');
  const [instancesList, setInstancesList] = useState([]);
  const [pipelineRuns, setPipelineRuns] = useState([]);
  const [log, setLog] = useState([]);
  const [severity, setSeverity] = useState<severityLevels>('info');
  const [message, setMessage] = useState('');
  const [showHiddenParams, setShowHiddenParams] = useState(false);
  const [showLogPanel, setShowLogPanel] = useState(false);
  const [autoStoreDir, setAutoStoreDir] = useState(false);
  const [nextflowSyntaxParser, setNextflowSyntaxParser] = useState('1');
  const [autoOutdir, setAutoOutdir] = useState(true);
  const [outputPath, setOutputPath] = useState('');
  const [storeDirPath, setStoreDirPath] = useState('');
  const [resourceLimitsCpu, setResourceLimitsCpu] = useState(0);
  const [resourceLimitsMemory, setResourceLimitsMemory] = useState(0);
  const [customNextflowConfig, setCustomNextflowConfig] = useState('');
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState('');
  // Instance prepared for a workflow but not yet written to disk. It is
  // materialised as soon as the user edits a parameter or launches it.
  const [draftInstance, setDraftInstance] = useState<{
    instance: any;
    params: Record<string, unknown>;
    defaults?: Record<string, unknown>;
    managed?: Record<string, unknown>;
    lastRunFrom?: string | null;
    schema?: Record<string, any>;
    warnings?: string[];
    entry?: any;
    workflow_id: string;
    version: string;
    /** Set once the draft has been written to disk */
    materialized?: any;
  } | null>(null);
  const draftRef = useRef(draftInstance);
  draftRef.current = draftInstance;
  const materializingRef = useRef<Promise<any> | null>(null);
  const materializedDraftRef = useRef<any>(null);
  const [navigateToSettingsPage, setNavigateToSettingsPage] = useState('');
  const [catalogueParseResults, setCatalogueParseResults] = useState([]);
  const [showCatalogueParseErrors, setShowCatalogueParseErrors] = useState(false);
  const [wslMismatch, setWslMismatch] = useState<{
    storedCpu: number;
    storedMem: number;
    fileCpu?: number;
    fileMem?: number;
  } | null>(null);
  const [wslMismatchDismissed, setWslMismatchDismissed] = useState(false);

  const instancesRequestRef = useRef(0);
  const observedStatusesRef = useRef<Map<string, string>>(new Map());

  const refreshInstancesList = useCallback(async () => {
    const requestId = ++instancesRequestRef.current;
    try {
      const result = await API.listWorkflowInstances();
      // Ignore stale responses so an older list cannot overwrite a newer one
      // (e.g. reverting a just-launched instance to 'created').
      if (!result.ok || requestId !== instancesRequestRef.current) return;

      observedStatusesRef.current = recordStatusTransitions(
        observedStatusesRef.current,
        result.data
      );

      setInstancesList(
        result.data.map((instance) => ({
          instance: instance,
          name: instance.name
        }))
      );
    } catch (err: any) {
      recordAppLog(`Could not refresh instances: ${err?.message ?? String(err)}`, 'warn');
    }
  }, []);

  const refreshPipelineRuns = useCallback(async () => {
    try {
      const result = await API.listPipelineRuns();
      if (result.ok) setPipelineRuns(result.data ?? []);
    } catch (err: any) {
      recordAppLog(`Could not refresh pipelines: ${err?.message ?? String(err)}`, 'warn');
    }
  }, []);

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      recordAppLog(
        `Renderer error: ${event.message || 'Unknown error'}${
          event.filename ? ` (${event.filename}:${event.lineno})` : ''
        }`,
        'error'
      );
    };
    const handleRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const message =
        reason instanceof Error ? reason.message : String(reason ?? 'Unknown rejection');
      recordAppLog(`Unhandled rejection: ${message}`, 'error');
    };
    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleRejection);
    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleRejection);
    };
  }, []);

  useEffect(() => {
    (async () => {
      API.settingsGet(SettingsKey.DarkMode).then((result) => {
        if (result.ok) setDarkMode(result.data);
      });
      API.settingsGet(SettingsKey.PermitAddCatalogues).then((result) => {
        if (result.ok && result.data !== undefined) setPermitAddCatalogues(result.data);
      });
      API.settingsGet(SettingsKey.PermitCatalogueModifications).then((result) => {
        if (result.ok && result.data !== undefined) setPermitCatalogueModifications(result.data);
      });
      API.settingsGet(SettingsKey.PermitImportShards).then((result) => {
        if (result.ok && result.data !== undefined) setPermitImportShards(result.data);
      });
      API.settingsGet(SettingsKey.PermitAddRepos).then((result) => {
        if (result.ok && result.data !== undefined) setPermitAddRepos(result.data);
      });
      API.settingsGet(SettingsKey.ShowLogPanel).then((result) => {
        if (result.ok) setShowLogPanel(result.data);
      });
      API.settingsGet(SettingsKey.AutoStoreDir).then((result) => {
        if (result.ok) setAutoStoreDir(result.data);
      });
      API.settingsGet(SettingsKey.NextflowSyntaxParser).then((result) => {
        if (result.ok) setNextflowSyntaxParser(result.data);
      });
      API.settingsGet(SettingsKey.AutoOutdir).then((result) => {
        if (result.ok) setAutoOutdir(result.data);
      });
      API.getOutputPath().then((result) => {
        if (result.ok) setOutputPath(result.data);
      });
      API.getStoreDirPath().then((result) => {
        if (result.ok) setStoreDirPath(result.data);
      });
      API.settingsGet(SettingsKey.ResourceLimitsCpu).then((result) => {
        if (result.ok) setResourceLimitsCpu(result.data);
      });
      API.settingsGet(SettingsKey.ResourceLimitsMemory).then((result) => {
        if (result.ok) setResourceLimitsMemory(result.data);
      });
      API.settingsGet(SettingsKey.CustomNextflowConfig).then((result) => {
        if (result.ok) setCustomNextflowConfig(result.data);
      });
      const r = await API.init();
      if (!r.ok) {
        console.error('Init failed:', r.error.message);
        recordAppLog(`Initialisation failed: ${r.error.message}`, 'error');
      }
      const parseResults = await API.getCatalogueParseResults();
      if (parseResults.ok) {
        const failures = parseResults.data.filter((res) => !res.success);
        if (failures.length > 0) {
          setCatalogueParseResults(parseResults.data);
          setShowCatalogueParseErrors(true);
        }
      }
      // Check WSL config mismatch on startup
      API.checkWslConfig().then((result) => {
        if (result.ok && result.data) {
          const d = result.data;
          const storedActive = d.storedCpu > 0 || d.storedMem > 0;
          const fileSet = d.fileCpu !== undefined || d.fileMem !== undefined;
          if (storedActive && fileSet && (d.storedCpu !== d.fileCpu || d.storedMem !== d.fileMem)) {
            setWslMismatch(d);
            recordAppLog(
              `WSL resource mismatch: GLACIER settings cpu=${d.storedCpu}, memory=${d.storedMem}GB; .wslconfig cpu=${
                d.fileCpu ?? 'unset'
              }, memory=${d.fileMem ?? 'unset'}GB`,
              'warn'
            );
          }
        }
      });
      const pathResult = await API.getCollectionsPath();
      if (pathResult.ok) setCollectionsPath(pathResult.data);

      const dPathResult = await API.getDocumentsPath();
      if (dPathResult.ok) setDocumentsPath(dPathResult.data);

      const missing = r.data || {};
      setSetupRequired(Boolean(missing.config || missing.documents));
      if (missing.config || missing.documents) {
        const defaultPaths = await API.getDefaultPaths();
        setPendingConfigPath(
          missing.config && defaultPaths.ok
            ? defaultPaths.data.config
            : pathResult.ok
              ? pathResult.data
              : ''
        );
        setPendingDocumentsPath(
          missing.documents && defaultPaths.ok
            ? defaultPaths.data.documents
            : dPathResult.ok
              ? dPathResult.data
              : ''
        );
        setShowPathDialog(true);
        recordAppLog(
          `Configuration or documents directory missing (config=${
            missing.config ? 'missing' : 'ok'
          }, documents=${missing.documents ? 'missing' : 'ok'}); setup dialog shown`,
          'warn'
        );
      }

      recordAppLog(
        `App initialised (config=${pathResult.ok ? pathResult.data : 'unknown'}, documents=${
          dPathResult.ok ? dPathResult.data : 'unknown'
        })`
      );
      refreshInstancesList();
      refreshPipelineRuns();
    })();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      refreshPipelineRuns();
    }, 5000);
    return () => clearInterval(timer);
  }, [refreshPipelineRuns]);

  // Opening a workflow no longer creates an instance on disk. A draft is shown
  // instead and only materialised on first edit or launch, so browsing the
  // library does not leave empty instances behind.
  const createWorkflowInstance = async (repo) => {
    let result;
    try {
      result = await API.prepareWorkflowInstance(repo.id, repo.version, repo.entry);
    } catch (err: any) {
      logMessage(`Failed to open workflow: ${err?.message ?? 'Unknown error'}`, 'error');
      return;
    }
    if (!result.ok) {
      logMessage(`Failed to open workflow: ${result.error?.message ?? 'Unknown error'}`, 'error');
      return;
    }
    const prepared = result.data;
    materializedDraftRef.current = null;
    setDraftInstance({
      ...prepared,
      instance: { ...prepared.instance, id: DRAFT_INSTANCE_ID }
    });
    setView('instances');
    setItem(DRAFT_INSTANCE_ID);
  };

  const openPipelineRun = async (catalogueSource, pipelineName) => {
    let result;
    try {
      result = await API.createPipelineRun(catalogueSource, pipelineName);
    } catch (err: any) {
      logMessage(`Failed to open pipeline: ${err?.message ?? 'Unknown error'}`, 'error');
      return;
    }
    if (!result.ok) {
      logMessage(`Failed to open pipeline: ${result.error?.message ?? 'Unknown error'}`, 'error');
      return;
    }
    const run = result.data;
    setView('instances');
    setItem(`pipeline:${run.id}`);
    refreshPipelineRuns();
    refreshInstancesList();
  };

  const continueWaitingPipeline = async (runId, unattended = false) => {
    const result = await API.continuePipelineRun(runId, { unattended });
    if (!result.ok) {
      logMessage(`Failed to continue pipeline: ${result.error?.message ?? 'Unknown error'}`, 'error');
    }
    refreshPipelineRuns();
    refreshInstancesList();
  };

  const reviewWaitingPipeline = async (runId) => {
    setView('instances');
    setItem(`pipeline:${runId}`);
    refreshPipelineRuns();
  };

  const stopWaitingPipeline = async (runId) => {
    const result = await API.cancelPipelineRun(runId);
    if (!result.ok) {
      logMessage(`Failed to stop pipeline: ${result.error?.message ?? 'Unknown error'}`, 'error');
    }
    refreshPipelineRuns();
    refreshInstancesList();
  };

  // Create the draft's instance on disk, keeping the reserved name and the
  // parameters entered so far. Concurrent callers share a single creation.
  //
  // Materialising from an edit keeps the Parameters page mounted (and the
  // input focused) by leaving the draft instance untouched; `activate` is used
  // on launch to switch to the real instance, which happens outside typing.
  const materializeDraft = useCallback(
    async (params?: Record<string, unknown>, activate = false) => {
      const activateInstance = (instance: any) => {
        setDraftInstance(null);
        setItem(instance.id);
      };

      // Already written to disk: reuse it so repeated saves never create a
      // second instance, even after the draft has been activated.
      if (materializedDraftRef.current) {
        const instance = materializedDraftRef.current;
        if (activate) activateInstance(instance);
        return instance;
      }

      const draft = draftRef.current;
      if (!draft) return null;

      if (materializingRef.current) {
        const instance = await materializingRef.current;
        if (instance && activate) activateInstance(instance);
        return instance;
      }

      const run = (async () => {
        let result;
        try {
          result = await API.createWorkflowInstance(draft.workflow_id, draft.version, {
            name: draft.instance.name,
            params: params ?? draft.params,
            entry: draft.entry
          });
        } catch (err: any) {
          logMessage(`Failed to create instance: ${err?.message ?? 'Unknown error'}`, 'error');
          return null;
        }
        if (!result.ok) {
          logMessage(
            `Failed to create instance: ${result.error?.message ?? 'Unknown error'}`,
            'error'
          );
          return null;
        }
        return result.data;
      })();
      materializingRef.current = run;

      let instance;
      try {
        instance = await run;
      } finally {
        materializingRef.current = null;
      }
      if (!instance) return null;

      // Ignore the result if the user has since opened another workflow.
      if (draftRef.current === draft) materializedDraftRef.current = instance;
      setInstancesList((prev) => [
        ...prev.filter((entry) => entry.instance.id !== instance.id),
        { instance, name: instance.name }
      ]);
      if (activate) {
        // Launch: switch to the real instance (expected remount, no typing).
        activateInstance(instance);
      } else {
        // Keep the mounted Parameters page (and its input focus) by recording
        // the instance alongside the unchanged draft instance.
        setDraftInstance((prev) =>
          prev && prev.instance.id === DRAFT_INSTANCE_ID
            ? { ...prev, materialized: instance }
            : prev
        );
      }
      return instance;
    },
    []
  );

  const navigateToSettingsEnv = () => {
    setView('settings');
    setNavigateToSettingsPage('environment');
  };

  const pickStorageFolder = () =>
    API.pickDirectory({
      title: t('setup.pick-folder-title', 'Select folder')
    });

  const handlePickConfigDir = async () => {
    const result = await pickStorageFolder();
    if (result.ok && result.data) setPendingConfigPath(result.data);
  };

  const handlePickDocumentsDir = async () => {
    const result = await pickStorageFolder();
    if (result.ok && result.data) setPendingDocumentsPath(result.data);
  };

  const handleDefaults = async () => {
    const result = await API.getDefaultPaths();
    if (result.ok && result.data) {
      setPendingConfigPath(result.data.config);
      setPendingDocumentsPath(result.data.documents);
    }
  };

  const handleConfirmPaths = async () => {
    const configResult = await API.setConfigPath(pendingConfigPath);
    if (!configResult.ok) {
      recordAppLog(`Failed to set config path: ${configResult.error.message}`, 'error');
    }
    const documentsResult = await API.setDocumentsPath(pendingDocumentsPath);
    if (!documentsResult.ok) {
      recordAppLog(`Failed to set documents path: ${documentsResult.error.message}`, 'error');
    }
    setCollectionsPath(pendingConfigPath);
    setDocumentsPath(pendingDocumentsPath);
    setSetupRequired(false);
    setShowPathDialog(false);
    const initResult = await API.init();
    if (!initResult.ok) {
      recordAppLog(`Initialisation after path change failed: ${initResult.error.message}`, 'error');
    } else {
      recordAppLog(
        `Paths changed and app re-initialised (config=${pendingConfigPath}, documents=${pendingDocumentsPath})`
      );
    }
    const parseResults = await API.getCatalogueParseResults();
    if (parseResults.ok) {
      const failures = parseResults.data.filter((res) => !res.success);
      if (failures.length > 0) {
        setCatalogueParseResults(parseResults.data);
        setShowCatalogueParseErrors(true);
      }
    }
    const pathResult = await API.getCollectionsPath();
    if (pathResult.ok) setCollectionsPath(pathResult.data);
    refreshInstancesList();
  };

  const handleRemoveInvalidCatalogue = async (source) => {
    if (!window.confirm(t('error.confirm-remove-failed-catalogue', { source }))) return;
    const result = await API.removeInvalidCatalogue(source);
    if (!result.ok) {
      logMessage(
        t('error.remove-failed-catalogue-error', { source, error: result.error.message }),
        'error'
      );
      return;
    }

    // Remove the row immediately so a failed result refresh cannot leave a
    // stale Remove button pointing at a directory that no longer exists.
    const remaining = catalogueParseResults.filter((res) => res.success || res.source !== source);
    setCatalogueParseResults(remaining);
    if (!remaining.some((res) => !res.success)) {
      setShowCatalogueParseErrors(false);
    }

    const parseResults = await API.getCatalogueParseResults();
    if (parseResults.ok) {
      setCatalogueParseResults(parseResults.data);
      if (!parseResults.data.some((res) => !res.success)) {
        setShowCatalogueParseErrors(false);
      }
    }
    logMessage(t('error.remove-failed-catalogue-success', { source }), 'success');
  };

  const handleRestartWsl = () => {
    API.restartWsl().then((result) => {
      setWslMismatch(null);
      setWslMismatchDismissed(true);
      logMessage(
        result.ok
          ? 'WSL restarted successfully. Close and reopen the terminal to apply changes.'
          : `Failed to restart WSL: ${result.error?.message || 'Unknown error'}`,
        result.ok ? 'info' : 'error'
      );
    });
  };

  const handleDismissWslMismatch = () => {
    setWslMismatch(null);
    setWslMismatchDismissed(true);
  };

  const handleShowLogPanel = (value: boolean) => {
    setShowLogPanel(value);
    API.settingsSet(SettingsKey.ShowLogPanel, value);
  };

  const logMessage = (text, level: severityLevels = 'info') => {
    recordAppLog(text, level);
    setLog((prevLog) => [...prevLog, text]);
    setMessage(text);
    setSeverity(level);
    setOpen(true);
    const consoleFn =
      level === 'error' ? console.error : level === 'warning' ? console.warn : console.log;
    consoleFn(text);
  };

  return (
    <Box sx={{ display: 'flex', height: '100vh' }}>
      <Drawer
        variant="permanent"
        open={drawerOpen}
        sx={{
          width: drawerOpen ? 200 : 56,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: drawerOpen ? 200 : 56,
            overflowX: 'hidden',
            transition: (theme) =>
              theme.transitions.create('width', {
                easing: theme.transitions.easing.sharp,
                duration: theme.transitions.duration.enteringScreen
              })
          }
        }}
      >
        <List
          sx={(theme) => ({
            '& .MuiListItemButton-root.Mui-selected': {
              boxShadow: `inset 4px 0 0 ${theme.palette.primary.main}`,
              '& .MuiListItemIcon-root': {
                color: theme.palette.text.primary
              },
              '& .MuiListItemText-root': {
                color: theme.palette.text.primary
              },
              '&:hover': {
                backgroundColor: theme.palette.action.selected
              }
            }
          })}
        >
          <ListItem disablePadding>
            <ListItemButton
              id="sidebar-library-button"
              selected={view === 'library'}
              onClick={() => setView('library')}
            >
              <ListItemIcon>
                <LibraryIcon />
              </ListItemIcon>
              {drawerOpen && <ListItemText primary={t('sidebar.library')} />}
            </ListItemButton>
          </ListItem>
          <ListItem disablePadding>
            <ListItemButton
              id="sidebar-instances-button"
              selected={view === 'instances'}
              onClick={() => {
                setItem('');
                setView('instances');
              }}
            >
              <ListItemIcon>
                <InstancesIcon />
              </ListItemIcon>
              {drawerOpen && (
                <ListItemText
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      <span>{t('sidebar.instances')}</span>
                      {pipelineRuns.filter((run) => run.status === 'waiting').length > 0 && (
                        <Chip
                          size="small"
                          color="warning"
                          label={pipelineRuns.filter((run) => run.status === 'waiting').length}
                        />
                      )}
                    </Box>
                  }
                />
              )}
            </ListItemButton>
          </ListItem>
          <ListItem disablePadding>
            <ListItemButton
              id="sidebar-settings-button"
              selected={view === 'settings'}
              onClick={() => setView('settings')}
            >
              <ListItemIcon>
                <SettingsIcon />
              </ListItemIcon>
              {drawerOpen && <ListItemText primary={t('sidebar.settings')} />}
            </ListItemButton>
          </ListItem>
        </List>
      </Drawer>

      <PipelineCheckpointDialog
        pipelineRuns={pipelineRuns}
        onContinue={continueWaitingPipeline}
        onReview={reviewWaitingPipeline}
        onStop={stopWaitingPipeline}
      />

      {wslMismatch && !wslMismatchDismissed && (
        <Alert
          severity="warning"
          sx={{ position: 'fixed', bottom: 16, right: 16, zIndex: 9999, maxWidth: 500 }}
          onClose={handleDismissWslMismatch}
          action={
            <Button color="inherit" size="small" onClick={handleRestartWsl}>
              Restart WSL
            </Button>
          }
        >
          GLACIER resource limits ({wslMismatch.storedCpu || '∞'} CPUs,{' '}
          {wslMismatch.storedMem || '∞'} GB) don't match WSL config ({wslMismatch.fileCpu ?? '∞'}{' '}
          CPUs, {wslMismatch.fileMem ?? '∞'} GB).{' '}
          {wslMismatch.fileCpu === undefined && wslMismatch.fileMem === undefined
            ? 'No .wslconfig found.'
            : ''}
        </Alert>
      )}

      <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <UpdateBanner />
        <PanelGroup direction="vertical" style={{ flex: 1, minHeight: 0, width: '100%' }}>
          <Panel>
            <Paper
              variant="outlined"
              sx={{ width: '100%', height: '100%', overflowY: 'auto', minHeight: 0, p: 3 }}
              square
            >
              {view === 'library' ? (
                <LibraryPage
                  createWorkflowInstance={createWorkflowInstance}
                  openPipelineRun={openPipelineRun}
                  permitAddCatalogues={permitAddCatalogues}
                  permitCatalogueModifications={permitCatalogueModifications}
                  permitImportShards={permitImportShards}
                  permitAddRepos={permitAddRepos}
                  navigateToSettingsEnv={navigateToSettingsEnv}
                  logMessage={logMessage}
                />
              ) : view === 'instances' ? (
                <InstancesPage
                  instancesList={instancesList}
                  pipelineRuns={pipelineRuns}
                  refreshInstancesList={refreshInstancesList}
                  refreshPipelineRuns={refreshPipelineRuns}
                  logMessage={logMessage}
                  item={item}
                  setItem={setItem}
                  showHiddenParams={showHiddenParams}
                  draftInstance={draftInstance}
                  materializeDraft={materializeDraft}
                />
              ) : view === 'settings' ? (
                <SettingsPage
                  darkMode={darkMode}
                  setDarkMode={setDarkMode}
                  collectionsPath={collectionsPath}
                  documentsPath={documentsPath}
                  permitAddCatalogues={permitAddCatalogues}
                  setPermitAddCatalogues={setPermitAddCatalogues}
                  permitCatalogueModifications={permitCatalogueModifications}
                  setPermitCatalogueModifications={setPermitCatalogueModifications}
                  permitImportShards={permitImportShards}
                  setPermitImportShards={setPermitImportShards}
                  permitAddRepos={permitAddRepos}
                  setPermitAddRepos={setPermitAddRepos}
                  showHiddenParams={showHiddenParams}
                  setShowHiddenParams={setShowHiddenParams}
                  showLogPanel={showLogPanel}
                  onShowLogPanelChange={handleShowLogPanel}
                  autoStoreDir={autoStoreDir}
                  setAutoStoreDir={setAutoStoreDir}
                  nextflowSyntaxParser={nextflowSyntaxParser}
                  setNextflowSyntaxParser={setNextflowSyntaxParser}
                  autoOutdir={autoOutdir}
                  setAutoOutdir={setAutoOutdir}
                  outputPath={outputPath}
                  setOutputPath={setOutputPath}
                  storeDirPath={storeDirPath}
                  setStoreDirPath={setStoreDirPath}
                  resourceLimitsCpu={resourceLimitsCpu}
                  setResourceLimitsCpu={setResourceLimitsCpu}
                  resourceLimitsMemory={resourceLimitsMemory}
                  setResourceLimitsMemory={setResourceLimitsMemory}
                  customNextflowConfig={customNextflowConfig}
                  setCustomNextflowConfig={setCustomNextflowConfig}
                  navigateToPage={navigateToSettingsPage}
                  setNavigateToPage={setNavigateToSettingsPage}
                  onReopenSetup={() => {
                    setPendingConfigPath(collectionsPath);
                    setPendingDocumentsPath(documentsPath);
                    setShowPathDialog(true);
                  }}
                />
              ) : null}
            </Paper>
          </Panel>

          {showLogPanel && <PanelResizeHandle />}

          {showLogPanel && (
            <Panel defaultSize={10} minSize={2} collapsible>
              <Paper
                variant="outlined"
                sx={{ width: '100%', height: '100%', overflowY: 'auto' }}
                square
              >
                <Box
                  id="logMessage"
                  component="pre"
                  sx={{ m: 0, fontSize: '0.75rem', whiteSpace: 'pre-wrap' }}
                >
                  {log.map((line, index) => (
                    <Typography
                      key={index}
                      variant="body2"
                      color={severity === 'error' ? 'error.main' : 'text.primary'}
                    >
                      {line}
                    </Typography>
                  ))}
                </Box>
              </Paper>
            </Panel>
          )}
        </PanelGroup>
      </Box>

      <Dialog
        open={showPathDialog}
        onClose={() => {
          if (!setupRequired) setShowPathDialog(false);
        }}
        maxWidth="sm"
        fullWidth
        data-testid="storage-locations-dialog"
      >
        <DialogTitle>
          {setupRequired
            ? t('setup.title', 'Welcome to GLACIER')
            : t('setup.locations-title', 'Storage locations')}
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ mb: 2 }}>
            {setupRequired
              ? t('setup.description', 'Choose where to store your files.')
              : t(
                  'setup.locations-description',
                  'Change where GLACIER stores its configuration and run data.'
                )}
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 2 }}>
            <TextField
              id="setup-config-folder"
              label={t('setup.config-folder', 'Config folder')}
              helperText={t(
                'setup.config-folder-help',
                'Catalogues and cloned workflow repositories.'
              )}
              value={pendingConfigPath}
              onChange={(e) => setPendingConfigPath(e.target.value)}
              fullWidth
              size="small"
            />
            <Button variant="outlined" onClick={handlePickConfigDir} sx={{ mt: 0.5 }}>
              {t('setup.browse', 'Browse')}
            </Button>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 1 }}>
            <TextField
              id="setup-documents-folder"
              label={t('setup.data-folder', 'Data folder')}
              helperText={t(
                'setup.data-folder-help',
                'Instance records, logs, work directories, and reports.'
              )}
              value={pendingDocumentsPath}
              onChange={(e) => setPendingDocumentsPath(e.target.value)}
              fullWidth
              size="small"
            />
            <Button variant="outlined" onClick={handlePickDocumentsDir} sx={{ mt: 0.5 }}>
              {t('setup.browse', 'Browse')}
            </Button>
          </Box>
          <Alert severity="warning" sx={{ mt: 1 }}>
            {t(
              'setup.storage-warning',
              'Choose a local folder. Avoid cloud-synced folders such as OneDrive, iCloud Drive, Dropbox, or Google Drive, and macOS-protected folders such as Documents, Desktop, or Downloads; Docker and Nextflow may not be able to access them.'
            )}
          </Alert>
        </DialogContent>
        <DialogActions>
          {!setupRequired && (
            <Button id="setup-cancel-button" onClick={() => setShowPathDialog(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
          )}
          <Button onClick={handleDefaults}>
            {t('setup.defaults', 'Use recommended locations')}
          </Button>
          <Button
            variant="contained"
            onClick={handleConfirmPaths}
            id="setup-continue-button"
            disabled={!pendingConfigPath || !pendingDocumentsPath}
          >
            {setupRequired
              ? t('setup.continue', 'Continue')
              : t('setup.update', 'Update locations')}
          </Button>
        </DialogActions>
      </Dialog>

      <CatalogueLoadingResultsDialog
        open={showCatalogueParseErrors}
        results={catalogueParseResults}
        onClose={() => setShowCatalogueParseErrors(false)}
        onRemove={handleRemoveInvalidCatalogue}
      />

      <Snackbar open={open} autoHideDuration={3000} onClose={() => setOpen(false)}>
        <Alert onClose={() => setOpen(false)} severity={severity} sx={{ width: '100%' }}>
          {message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
