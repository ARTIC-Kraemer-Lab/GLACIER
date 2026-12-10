import React, { useEffect, useRef } from 'react';
import {
  Box,
  Typography,
  TextField,
  Switch,
  Checkbox,
  FormControlLabel,
  Select,
  Stack,
  MenuItem,
  Paper,
  Tab,
  Tabs,
  Button,
  Alert
} from '@mui/material';
import EnvironmentPage from './Environment.js';
import LicensesPage from './Licenses.js';
import CollectDebugDialog from '../../components/CollectDebugDialog.js';
import { API } from '../../services/api.js';
import { recordAppLog } from '../../services/appLog.js';
import { SettingsKey } from '../../../types/settings.js';
import { useTranslation } from 'react-i18next';

export default function SettingsPage({
  darkMode,
  setDarkMode,
  collectionsPath,
  documentsPath,
  permitAddCatalogues,
  setPermitAddCatalogues,
  permitCatalogueModifications,
  setPermitCatalogueModifications,
  permitImportShards,
  setPermitImportShards,
  permitAddRepos,
  setPermitAddRepos,
  showHiddenParams,
  setShowHiddenParams,
  showLogPanel,
  onShowLogPanelChange,
  autoStoreDir,
  setAutoStoreDir,
  nextflowSyntaxParser,
  setNextflowSyntaxParser,
  autoOutdir,
  setAutoOutdir,
  outputPath,
  setOutputPath,
  storeDirPath,
  setStoreDirPath,
  resourceLimitsCpu,
  setResourceLimitsCpu,
  resourceLimitsMemory,
  setResourceLimitsMemory,
  customNextflowConfig,
  setCustomNextflowConfig,
  navigateToPage,
  setNavigateToPage,
  onReopenSetup
}) {
  const { t, i18n } = useTranslation();

  const [language, setLanguage] = React.useState(i18n.language?.split('-')[0] || 'en');
  const [tabValue, setTabValue] = React.useState(0);
  const [permitParamOverride, setPermitParamOverride] = React.useState(false);
  const [rememberLastParams, setRememberLastParams] = React.useState(true);
  const [pipelineCheckpointAsk, setPipelineCheckpointAsk] = React.useState(false);
  const [keepRunningInBackground, setKeepRunningInBackground] = React.useState(false);
  const [alwaysShowDescriptions, setAlwaysShowDescriptions] = React.useState(true);
  const [debugDialogOpen, setDebugDialogOpen] = React.useState(false);
  const [debugSavedPath, setDebugSavedPath] = React.useState<string | null>(null);
  const configRef = useRef(customNextflowConfig);
  const cpuRef = useRef(resourceLimitsCpu);
  const memRef = useRef(resourceLimitsMemory);

  const configInputProps = React.useMemo(
    () => ({ input: { sx: { fontFamily: 'monospace', fontSize: '0.85rem' } } }),
    []
  );
  const readOnlyPathSx = {
    '& .MuiInputBase-root': { backgroundColor: 'action.hover' },
    '& .MuiInputBase-input': { cursor: 'default' }
  };

  const recordSettingFailure = (key: string, result: any) => {
    recordAppLog(
      `Failed to save setting ${key}: ${result?.error?.message ?? 'Unknown error'}`,
      'error'
    );
  };

  const handleLanguageChange = (e) => {
    const newLang = e.target.value;
    setLanguage(newLang);
    i18n.changeLanguage(newLang);
  };

  const handlePermitAddCatalogues = (value) => {
    setPermitAddCatalogues(value);
    API.settingsSet(SettingsKey.PermitAddCatalogues, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.PermitAddCatalogues, result);
    });
  };

  const handlePermitCatalogueModifications = (value) => {
    setPermitCatalogueModifications(value);
    API.settingsSet(SettingsKey.PermitCatalogueModifications, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.PermitCatalogueModifications, result);
    });
  };

  const handlePermitImportShards = (value) => {
    setPermitImportShards(value);
    API.settingsSet(SettingsKey.PermitImportShards, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.PermitImportShards, result);
    });
  };

  const handlePermitAddRepos = (value) => {
    setPermitAddRepos(value);
    API.settingsSet(SettingsKey.PermitAddRepos, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.PermitAddRepos, result);
    });
  };

  const handleDarkMode = (value) => {
    setDarkMode(value);
    API.settingsSet(SettingsKey.DarkMode, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.DarkMode, result);
    });
  };

  const handlePermitParamOverride = (value) => {
    setPermitParamOverride(value);
    API.settingsSet(SettingsKey.PermitParamOverride, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.PermitParamOverride, result);
    });
  };

  const handleRememberLastParams = (value) => {
    setRememberLastParams(value);
    API.settingsSet(SettingsKey.RememberLastParams, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.RememberLastParams, result);
    });
  };

  const handleAlwaysShowDescriptions = (value) => {
    setAlwaysShowDescriptions(value);
    API.settingsSet(SettingsKey.AlwaysShowDescriptions, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.AlwaysShowDescriptions, result);
    });
  };

  const handlePipelineCheckpointAsk = (value) => {
    setPipelineCheckpointAsk(value);
    API.settingsSet(SettingsKey.PipelineCheckpointDefault, value ? 'ask' : 'auto').then(
      (result) => {
        if (!result.ok) recordSettingFailure(SettingsKey.PipelineCheckpointDefault, result);
      }
    );
  };

  const handleKeepRunningInBackground = (value) => {
    setKeepRunningInBackground(value);
    API.settingsSet(SettingsKey.KeepRunningInBackground, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.KeepRunningInBackground, result);
    });
  };

  const handleAutoStoreDir = (value) => {
    setAutoStoreDir(value);
    API.settingsSet(SettingsKey.AutoStoreDir, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.AutoStoreDir, result);
    });
  };

  const handleAutoOutdir = (value) => {
    setAutoOutdir(value);
    API.settingsSet(SettingsKey.AutoOutdir, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.AutoOutdir, result);
    });
  };

  const pickStorageFolder = () =>
    API.pickDirectory({
      title: t('setup.pick-folder-title', 'Select folder')
    });

  const handlePickOutputPath = async () => {
    const result = await pickStorageFolder();
    if (result.ok && result.data) {
      setOutputPath(result.data);
      API.setOutputPath(result.data).then((saveResult) => {
        if (!saveResult.ok) {
          recordAppLog(`Failed to set output path: ${saveResult.error.message}`, 'error');
        }
      });
    }
  };

  const handlePickStoreDirPath = async () => {
    const result = await pickStorageFolder();
    if (result.ok && result.data) {
      setStoreDirPath(result.data);
      API.setStoreDirPath(result.data).then((saveResult) => {
        if (!saveResult.ok) {
          recordAppLog(`Failed to set store directory: ${saveResult.error.message}`, 'error');
        }
      });
    }
  };

  const handleResourceLimitsCpu = (value) => {
    setResourceLimitsCpu(value);
    API.settingsSet(SettingsKey.ResourceLimitsCpu, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.ResourceLimitsCpu, result);
    });
  };

  const handleResourceLimitsMemory = (value) => {
    setResourceLimitsMemory(value);
    API.settingsSet(SettingsKey.ResourceLimitsMemory, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.ResourceLimitsMemory, result);
    });
  };

  const handleCustomNextflowConfig = (value) => {
    setCustomNextflowConfig(value);
    API.settingsSet(SettingsKey.CustomNextflowConfig, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.CustomNextflowConfig, result);
    });
  };

  const handleNextflowSyntaxParser = (value) => {
    setNextflowSyntaxParser(value);
    API.settingsSet(SettingsKey.NextflowSyntaxParser, value).then((result) => {
      if (!result.ok) recordSettingFailure(SettingsKey.NextflowSyntaxParser, result);
    });
  };

  useEffect(() => {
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
    API.settingsGet(SettingsKey.PermitParamOverride).then((result) => {
      if (result.ok) setPermitParamOverride(result.data);
    });
    API.settingsGet(SettingsKey.RememberLastParams).then((result) => {
      if (result.ok && result.data !== undefined) setRememberLastParams(result.data);
    });
    API.settingsGet(SettingsKey.AlwaysShowDescriptions).then((result) => {
      if (result.ok && typeof result.data === 'boolean') setAlwaysShowDescriptions(result.data);
    });
    API.settingsGet(SettingsKey.PipelineCheckpointDefault).then((result) => {
      if (result.ok) setPipelineCheckpointAsk(result.data === 'ask');
    });
    API.settingsGet(SettingsKey.KeepRunningInBackground).then((result) => {
      if (result.ok && typeof result.data === 'boolean') setKeepRunningInBackground(result.data);
    });
  }, []);

  useEffect(() => {
    if (navigateToPage === 'environment') {
      setTabValue(4);
      setNavigateToPage('');
    } else if (navigateToPage === 'troubleshooting') {
      setTabValue(5);
      setNavigateToPage('');
    }
  }, [navigateToPage]);

  const TabPanel = (props) => {
    const { children, value, index, ...other } = props;
    return (
      <Box
        role="tabpanel"
        hidden={value !== index}
        id={`vertical-tabpanel-${index}`}
        aria-labelledby={`vertical-tab-${index}`}
        sx={{ width: '100%' }}
        {...other}
      >
        {value === index && <Box sx={{ p: 3, width: '100%' }}>{children}</Box>}
      </Box>
    );
  };

  return (
    <Paper
      sx={{
        flexGrow: 1,
        display: 'flex',
        height: '100%'
      }}
    >
      <Tabs
        orientation="vertical"
        variant="scrollable"
        value={tabValue}
        onChange={(_, newValue) => setTabValue(newValue)}
        sx={{ borderRight: 1, borderColor: 'divider' }}
      >
        <Tab id="settings-general-panel" label={t('settings.general')} />
        <Tab id="settings-library-panel" label={t('settings.library')} />
        <Tab id="settings-visual-panel" label={t('settings.visual-options')} />
        <Tab id="settings-language-panel" label={t('settings.language-select')} />
        <Tab id="settings-environment-panel" label={t('settings.environment-options')} />
        <Tab id="settings-troubleshooting-panel" label={t('settings.troubleshooting')} />
        <Tab id="settings-advanced-panel" label={t('settings.advanced-options')} />
        <Tab id="settings-licenses-panel" label={t('settings.licenses')} />
      </Tabs>

      <TabPanel value={tabValue} index={0}>
        <Box sx={{ mt: 2 }}>
          <Typography variant="h6">
            {t('settings.storage-locations', 'Storage locations')}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {t(
              'settings.storage-locations-desc',
              'Configuration and run data are changed together so GLACIER can re-initialise both paths.'
            )}
          </Typography>
          <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
            <TextField
              id="settings-config-folder"
              label={t('settings.config-folder', 'Config folder')}
              helperText={t(
                'settings.config-folder-help',
                'Catalogues and cloned workflow repositories.'
              )}
              value={collectionsPath || ''}
              fullWidth
              size="small"
              slotProps={{ input: { readOnly: true } }}
              sx={{ ...readOnlyPathSx, mb: 2 }}
            />
            <TextField
              id="settings-data-folder"
              label={t('settings.data-folder', 'Data folder')}
              helperText={t(
                'settings.data-folder-help',
                'Instance records, logs, work directories, and reports.'
              )}
              value={documentsPath || ''}
              fullWidth
              size="small"
              slotProps={{ input: { readOnly: true } }}
              sx={{ ...readOnlyPathSx, mb: 2 }}
            />
            <Button variant="contained" id="settings-reopen-setup" onClick={onReopenSetup}>
              {t('settings.change-storage-locations', 'Change storage locations')}
            </Button>
          </Paper>

          <Typography variant="h6">{t('settings.output-locations', 'Output locations')}</Typography>
          <Paper variant="outlined" sx={{ p: 2 }}>
            <FormControlLabel
              control={
                <Checkbox
                  checked={autoOutdir}
                  onChange={(e) => handleAutoOutdir(e.target.checked)}
                />
              }
              label={t('settings.auto-outdir', 'Auto-resolve outdir parameter')}
            />
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 2 }}>
              <TextField
                id="settings-output-folder"
                label={t('settings.output-folder', 'Output folder')}
                helperText={t(
                  'settings.output-folder-help',
                  'Default location for pipeline outputs (outdir).'
                )}
                value={outputPath || ''}
                fullWidth
                size="small"
                disabled={!autoOutdir}
                slotProps={{ input: { readOnly: true } }}
                sx={readOnlyPathSx}
              />
              <Button
                variant="outlined"
                onClick={handlePickOutputPath}
                disabled={!autoOutdir}
                sx={{ mt: 0.5 }}
              >
                {t('setup.browse', 'Browse')}
              </Button>
            </Box>
            <FormControlLabel
              control={
                <Checkbox
                  checked={autoStoreDir}
                  onChange={(e) => handleAutoStoreDir(e.target.checked)}
                />
              }
              label={t('settings.auto-store-dir')}
            />
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
              <TextField
                id="settings-store-dir-folder"
                label={t('settings.store-dir-folder', 'Store dir folder')}
                helperText={t(
                  'settings.store-dir-folder-help',
                  'Shared workflow reference data used by the store_dir parameter.'
                )}
                value={storeDirPath || ''}
                fullWidth
                size="small"
                disabled={!autoStoreDir}
                slotProps={{ input: { readOnly: true } }}
                sx={readOnlyPathSx}
              />
              <Button
                variant="outlined"
                onClick={handlePickStoreDirPath}
                disabled={!autoStoreDir}
                sx={{ mt: 0.5 }}
              >
                {t('setup.browse', 'Browse')}
              </Button>
            </Box>
          </Paper>
        </Box>
      </TabPanel>

      <TabPanel value={tabValue} index={1}>
        <Stack spacing={2} sx={{ mt: 2 }}>
          <FormControlLabel
            control={
              <Switch
                id="settings-permit-add-catalogues"
                checked={permitAddCatalogues}
                onChange={(_, checked) => handlePermitAddCatalogues(checked)}
              />
            }
            label={t('settings.permit-add-catalogues')}
          />
          <FormControlLabel
            control={
              <Switch
                id="settings-permit-catalogue-modifications"
                checked={permitCatalogueModifications}
                onChange={(_, checked) => handlePermitCatalogueModifications(checked)}
              />
            }
            label={t('settings.permit-catalogue-modifications')}
          />
          <FormControlLabel
            control={
              <Switch
                id="settings-permit-import-shards"
                checked={permitImportShards}
                onChange={(_, checked) => handlePermitImportShards(checked)}
              />
            }
            label={t('settings.permit-import-shards')}
          />
          <FormControlLabel
            control={
              <Switch
                id="settings-permit-add-repos"
                checked={permitAddRepos}
                onChange={(_, checked) => handlePermitAddRepos(checked)}
              />
            }
            label={t('settings.permit-add-repos')}
          />
        </Stack>
      </TabPanel>

      <TabPanel value={tabValue} index={2}>
        <Stack spacing={2}>
          <FormControlLabel
            control={
              <Switch checked={darkMode} onChange={(_, checked) => handleDarkMode(checked)} />
            }
            label={t('settings.dark-mode')}
          />
          <FormControlLabel
            control={
              <Switch checked={showLogPanel} onChange={() => onShowLogPanelChange(!showLogPanel)} />
            }
            label={t('settings.show-log-panel')}
          />
        </Stack>
      </TabPanel>

      <TabPanel value={tabValue} index={3}>
        <Select
          labelId="settings-language-select-label"
          id="settings-language-select"
          value={language}
          label={t('settings.language-select')}
          onChange={handleLanguageChange}
        >
          <MenuItem value="en">English</MenuItem>
          <MenuItem value="fr">Français</MenuItem>
        </Select>
      </TabPanel>

      {/* Update useEffect if environment tab index changes */}
      <TabPanel value={tabValue} index={4}>
        <EnvironmentPage />
      </TabPanel>

      <TabPanel value={tabValue} index={5}>
        <Stack spacing={2}>
          <Typography variant="h6">{t('diagnostics.title')}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('diagnostics.application-description')}
          </Typography>
          <Alert severity="info">{t('diagnostics.privacy-warning')}</Alert>
          <Box>
            <Button
              id="settings-collect-debug"
              variant="outlined"
              onClick={() => setDebugDialogOpen(true)}
            >
              {t('diagnostics.action')}
            </Button>
          </Box>
          {debugSavedPath && (
            <Alert severity="success" onClose={() => setDebugSavedPath(null)}>
              {t('diagnostics.saved', { path: debugSavedPath })}
            </Alert>
          )}
        </Stack>
      </TabPanel>

      <TabPanel value={tabValue} index={6}>
        <Stack spacing={2}>
          <Box>
            <Typography variant="body2" sx={{ mb: 1, color: 'text.secondary' }}>
              {t('settings.nextflow-syntax-parser-desc')}
            </Typography>
            <Select
              id="settings-nextflow-syntax-parser"
              value={nextflowSyntaxParser}
              onChange={(e) => handleNextflowSyntaxParser(e.target.value)}
              size="small"
              sx={{ minWidth: 200 }}
            >
              <MenuItem value="1">v1</MenuItem>
              <MenuItem value="2">v2</MenuItem>
            </Select>
          </Box>
          <FormControlLabel
            control={
              <Switch
                checked={permitParamOverride}
                onChange={(_, checked) => handlePermitParamOverride(checked)}
              />
            }
            label={t('settings.permit-param-override')}
          />
          <FormControlLabel
            control={
              <Switch
                checked={showHiddenParams}
                onChange={() => setShowHiddenParams(!showHiddenParams)}
              />
            }
            label={t('settings.show-hidden-params')}
          />
          <FormControlLabel
            control={
              <Switch
                checked={rememberLastParams}
                onChange={(_, checked) => handleRememberLastParams(checked)}
              />
            }
            label={t('settings.remember-last-params')}
          />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('settings.remember-last-params-desc')}
          </Typography>
          <FormControlLabel
            control={
              <Switch
                checked={alwaysShowDescriptions}
                onChange={(_, checked) => handleAlwaysShowDescriptions(checked)}
              />
            }
            label={t('settings.always-show-descriptions')}
          />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('settings.always-show-descriptions-desc')}
          </Typography>
          <FormControlLabel
            control={
              <Switch
                checked={pipelineCheckpointAsk}
                onChange={(_, checked) => handlePipelineCheckpointAsk(checked)}
              />
            }
            label={t('settings.pipeline-checkpoint-ask')}
          />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('settings.pipeline-checkpoint-ask-desc')}
          </Typography>
          <FormControlLabel
            control={
              <Switch
                checked={keepRunningInBackground}
                onChange={(_, checked) => handleKeepRunningInBackground(checked)}
              />
            }
            label={t('settings.keep-running-in-background')}
          />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('settings.keep-running-in-background-desc')}
          </Typography>
          <Typography variant="body2" sx={{ mt: 2, mb: 1, color: 'text.secondary' }}>
            {t('settings.resource-limits-desc')}
          </Typography>
          <Box sx={{ display: 'flex', gap: 2 }}>
            <TextField
              label={t('settings.resource-limits-cpu')}
              type="number"
              defaultValue={resourceLimitsCpu}
              onChange={(e) => {
                cpuRef.current = parseInt(e.target.value) || 0;
              }}
              onBlur={() => {
                handleResourceLimitsCpu(cpuRef.current);
                API.writeWslconfig(cpuRef.current, memRef.current);
              }}
              size="small"
              slotProps={{ htmlInput: { min: 0 } }}
              sx={{ width: 120 }}
            />
            <TextField
              label={t('settings.resource-limits-memory')}
              type="number"
              defaultValue={resourceLimitsMemory}
              onChange={(e) => {
                memRef.current = parseInt(e.target.value) || 0;
              }}
              onBlur={() => {
                handleResourceLimitsMemory(memRef.current);
                API.writeWslconfig(cpuRef.current, memRef.current);
              }}
              size="small"
              slotProps={{
                htmlInput: { min: 0 },
                input: { endAdornment: <Typography variant="caption">GB</Typography> }
              }}
              sx={{ width: 140 }}
            />
          </Box>
          <Typography variant="body2" sx={{ mt: 2, mb: 1, color: 'text.secondary' }}>
            {t('settings.custom-nextflow-config-desc')}
          </Typography>
          <TextField
            label={t('settings.custom-nextflow-config')}
            defaultValue={customNextflowConfig}
            onChange={(e) => {
              configRef.current = e.target.value;
            }}
            onBlur={() => handleCustomNextflowConfig(configRef.current)}
            multiline
            rows={6}
            size="small"
            sx={{ width: '100%' }}
            slotProps={configInputProps}
          />
        </Stack>
      </TabPanel>

      <TabPanel value={tabValue} index={7}>
        <LicensesPage />
      </TabPanel>

      <CollectDebugDialog
        open={debugDialogOpen}
        onClose={() => setDebugDialogOpen(false)}
        onSaved={(path) => setDebugSavedPath(path)}
      />
    </Paper>
  );
}
