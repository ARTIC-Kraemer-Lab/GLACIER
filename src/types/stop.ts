export type StopMode = 'graceful' | 'force';

export type StopPhase = 'reviewing' | 'stopping' | 'verifying' | 'completed' | 'failed';

export type StopTargetState = 'running' | 'stopping' | 'stopped' | 'failed';

export type StopTargetKind = 'process' | 'container';

export interface StopTarget {
  id: string;
  kind: StopTargetKind;
  label: string;
  detail?: string;
  /** Full command line for process targets, collapsed by the UI by default */
  command?: string;
  state: StopTargetState;
  pid?: number;
  pgid?: number;
  containerId?: string;
  /** Where a process target runs: the host OS or the Windows WSL distro */
  location?: 'host' | 'wsl';
  startedAt?: string;
  stoppedAt?: string;
}

export interface StopStatus {
  id: string;
  instanceId: string;
  mode: StopMode;
  phase: StopPhase;
  targets: StopTarget[];
  message?: string;
  startedAt: string;
  completedAt?: string;
}
