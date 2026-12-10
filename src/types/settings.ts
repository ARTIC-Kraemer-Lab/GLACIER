// Keep in sync with main/store.js
export const SettingsKey = {
  ConfigPath: 'configPath',
  DocumentsPath: 'documentsPath',
  DarkMode: 'darkMode',
  PermitAddCatalogues: 'permitAddCatalogues',
  PermitCatalogueModifications: 'permitCatalogueModifications',
  PermitImportShards: 'permitImportShards',
  PermitAddRepos: 'permitAddRepos',
  PermitParamOverride: 'permitParamOverride',
  InstanceSortBy: 'instanceSortBy',
  InstanceSortDir: 'instanceSortDir',
  ShowLogPanel: 'showLogPanel',
  AutoStoreDir: 'autoStoreDir',
  NextflowSyntaxParser: 'nextflowSyntaxParser',
  AutoOutdir: 'autoOutdir',
  AlwaysShowDescriptions: 'alwaysShowDescriptions',
  RememberLastParams: 'rememberLastParams',
  PipelineCheckpointDefault: 'pipelineCheckpointDefault',
  KeepRunningInBackground: 'keepRunningInBackground',
  OutputPath: 'outputPath',
  StoreDirPath: 'storeDirPath',
  ResourceLimitsCpu: 'resourceLimitsCpu',
  ResourceLimitsMemory: 'resourceLimitsMemory',
  CustomNextflowConfig: 'customNextflowConfig',
  ExtraPaths: 'extraPaths'
} as const;

export type SettingsKey = (typeof SettingsKey)[keyof typeof SettingsKey];
