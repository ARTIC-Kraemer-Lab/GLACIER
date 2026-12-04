import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import { ProcessDescriptor } from '../types/types.js';
import { StopMode, StopStatus, StopTarget, StopTargetState } from '../types/stop.js';

const is_windows = process.platform === 'win32';
const WSL_DISTRO = 'glacier';
const COMMAND_TIMEOUT_MS = 10_000;

/**
 * Run a command and resolve with stdout/stderr. This deliberately avoids
 * promisify(execFile) so tests and callers get the same shape on every Node
 * version.
 */
function execFileAsync(
  file: string,
  args: string[],
  options: Record<string, any> = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({
        stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
        stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
      });
    });
  });
}

interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  workingDir: string;
  state: string;
  running: boolean;
}

interface LocalProcess {
  pid: number;
  pgid: number;
  stat: string;
  command: string;
}

export function toPosixPath(value: string): string {
  return value
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):\//, (_, drive: string) => `/mnt/${drive.toLowerCase()}/`);
}

function canonicalPath(value: string): string {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return value;
  }
}

function instancePosixPath(instancePath: string): string {
  if (is_windows) return toPosixPath(canonicalPath(instancePath));
  return canonicalPath(path.resolve(instancePath));
}

function instanceWorkDir(instancePath: string): string {
  if (is_windows) return toPosixPath(canonicalPath(path.join(instancePath, 'work')));
  return canonicalPath(path.join(instancePath, 'work'));
}

function normalisePath(value: string): string {
  const normalised = value.replace(/\\/g, '/').replace(/\/+$/, '');
  return is_windows ? normalised.toLowerCase() : normalised;
}

export function isPathWithin(base: string, candidate: string): boolean {
  const b = normalisePath(base);
  const c = normalisePath(candidate);
  return c === b || c.startsWith(`${b}/`);
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function isAlreadyGoneError(err: any): boolean {
  const text = `${err?.stderr ?? ''} ${err?.message ?? ''}`;
  return /no such process|could not be found|not found/i.test(text);
}

async function runDocker(args: string[], timeout = COMMAND_TIMEOUT_MS): Promise<string> {
  if (is_windows) {
    const command = ['docker', ...args].map(shQuote).join(' ');
    const { stdout } = await execFileAsync(
      'wsl.exe',
      ['-d', WSL_DISTRO, '-u', 'root', '--', 'bash', '-lc', command],
      { timeout, maxBuffer: 20 * 1024 * 1024 }
    );
    return stdout;
  }
  const { stdout } = await execFileAsync('docker', args, {
    timeout,
    maxBuffer: 20 * 1024 * 1024
  });
  return stdout;
}

async function listContainerIds(all: boolean): Promise<string[]> {
  const stdout = await runDocker(['ps', ...(all ? ['-a'] : []), '-q', '--no-trunc']);
  return stdout
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

async function inspectContainers(ids: string[]): Promise<any[]> {
  if (ids.length === 0) return [];
  try {
    const stdout = await runDocker(['inspect', ...ids]);
    return JSON.parse(stdout);
  } catch {
    return [];
  }
}

function containerWorkingDir(info: any): string {
  if (typeof info?.Config?.WorkingDir === 'string' && info.Config.WorkingDir) {
    return info.Config.WorkingDir;
  }
  const env: string[] = info?.Config?.Env ?? [];
  const taskWorkdir = env.find((entry) => entry.startsWith('NXF_TASK_WORKDIR='));
  return taskWorkdir ? taskWorkdir.slice('NXF_TASK_WORKDIR='.length) : '';
}

function toContainerInfo(info: any): ContainerInfo {
  return {
    id: String(info?.Id ?? ''),
    name: String(info?.Name ?? '').replace(/^\//, ''),
    image: String(info?.Config?.Image ?? ''),
    workingDir: containerWorkingDir(info),
    state: String(info?.State?.Status ?? 'unknown'),
    running: info?.State?.Running === true
  };
}

async function discoverContainers(instancePath: string, all = false): Promise<ContainerInfo[]> {
  try {
    const ids = await listContainerIds(all);
    const infos = await inspectContainers(ids);
    const workDirs = [
      instanceWorkDir(instancePath),
      is_windows ? toPosixPath(path.join(instancePath, 'work')) : path.resolve(instancePath, 'work')
    ];
    return infos
      .map(toContainerInfo)
      .filter(
        (container) =>
          container.id &&
          container.workingDir &&
          workDirs.some((workDir) => isPathWithin(workDir, container.workingDir))
      )
      .filter((container) => all || container.running);
  } catch {
    return [];
  }
}

export function parsePsOutput(stdout: string): LocalProcess[] {
  const processes: LocalProcess[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
    if (!match) continue;
    const [, pid, pgid, stat, command] = match;
    if (stat.startsWith('Z')) continue;
    processes.push({
      pid: Number(pid),
      pgid: Number(pgid),
      stat,
      command
    });
  }
  return processes;
}

async function listProcesses(): Promise<LocalProcess[]> {
  const normaliseOutput = (stdout: string) => stdout.replace(/^\uFEFF/, '').replace(/\0/g, '');
  try {
    if (is_windows) {
      const { stdout } = await execFileAsync(
        'wsl.exe',
        ['-d', WSL_DISTRO, '--', 'ps', '-eo', 'pid=,pgid=,stat=,args='],
        { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024 }
      );
      return parsePsOutput(normaliseOutput(stdout));
    }
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,pgid=,stat=,command='], {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 20 * 1024 * 1024
    });
    return parsePsOutput(normaliseOutput(stdout));
  } catch {
    return [];
  }
}

async function discoverLocalProcesses(instancePath: string): Promise<LocalProcess[]> {
  const all = await listProcesses();
  const bases = [
    normalisePath(instancePosixPath(instancePath)),
    normalisePath(is_windows ? toPosixPath(instancePath) : path.resolve(instancePath))
  ];
  const referencesBase = (command: string, base: string): boolean => {
    let index = command.indexOf(base);
    while (index !== -1) {
      const next = command[index + base.length];
      if (next === undefined || next === '/' || next === ' ' || next === '"' || next === "'") {
        return true;
      }
      index = command.indexOf(base, index + 1);
    }
    return false;
  };
  const matching = all.filter((proc) => {
    const command = normalisePath(proc.command);
    return bases.some((base) => referencesBase(command, base));
  });
  if (matching.length === 0) return [];
  const pgids = new Set(matching.map((proc) => proc.pgid).filter((pgid) => pgid > 0));
  return all.filter((proc) => pgids.has(proc.pgid));
}

function isPidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function newTarget(
  id: string,
  kind: StopTarget['kind'],
  label: string,
  detail: string,
  state: StopTargetState,
  extra: Partial<StopTarget> = {}
): StopTarget {
  const now = new Date().toISOString();
  return {
    id,
    kind,
    label,
    detail,
    state,
    startedAt: now,
    ...extra
  };
}

function targetFromContainer(container: ContainerInfo): StopTarget {
  return newTarget(
    `container:${container.id}`,
    'container',
    `Container ${container.name || container.id.slice(0, 12)}`,
    container.image,
    container.running ? 'running' : 'stopped',
    {
      containerId: container.id
    }
  );
}

export function summarizeCommand(command: string): string {
  if (!command) return '';
  if (/nextflow\.jar|(^|\s)nextflow\s/.test(command)) {
    const name = command.match(/-name\s+(\S+)/);
    return name ? `Nextflow run ${name[1]}` : 'Nextflow process';
  }
  if (command.includes('.command.run')) return 'Nextflow task wrapper';
  if (/docker run/.test(command)) return 'Docker task container';
  const trimmed = command.trim();
  return trimmed.length > 100 ? `${trimmed.slice(0, 97)}...` : trimmed;
}

function targetFromLocalProcess(proc: LocalProcess): StopTarget {
  const isNextflow = /nextflow/i.test(proc.command);
  const location = is_windows ? 'wsl' : 'host';
  return newTarget(
    `process:${location}:${proc.pid}`,
    'process',
    isNextflow ? `Nextflow process ${proc.pid}` : `Process ${proc.pid}`,
    summarizeCommand(proc.command),
    'running',
    {
      pid: proc.pid,
      pgid: proc.pgid,
      command: proc.command,
      location
    }
  );
}

export async function discoverStopTargets(
  instancePath: string,
  descriptors: ProcessDescriptor[] = []
): Promise<StopTarget[]> {
  const targets: StopTarget[] = [];
  const knownPids = new Set<string>();

  const containers = await discoverContainers(instancePath);
  for (const container of containers) {
    targets.push(targetFromContainer(container));
  }

  for (const descriptor of descriptors) {
    if (descriptor.containerId) {
      if (!targets.some((target) => target.containerId === descriptor.containerId)) {
        const infos = await inspectContainers([descriptor.containerId]);
        const info = infos.length > 0 ? toContainerInfo(infos[0]) : null;
        if (info && info.running) {
          targets.push(targetFromContainer(info));
        }
      }
    } else if (descriptor.pid > 0 && isPidAlive(descriptor.pid)) {
      knownPids.add(`host:${descriptor.pid}`);
      targets.push(
        newTarget(
          `process:host:${descriptor.pid}`,
          'process',
          `Nextflow process ${descriptor.pid}`,
          summarizeCommand(descriptor.cmd ?? ''),
          'running',
          {
            pid: descriptor.pid,
            pgid: is_windows ? undefined : descriptor.pid,
            command: descriptor.cmd,
            location: 'host'
          }
        )
      );
    }
  }

  const localProcesses = await discoverLocalProcesses(instancePath);
  for (const proc of localProcesses) {
    const location = is_windows ? 'wsl' : 'host';
    if (knownPids.has(`${location}:${proc.pid}`)) continue;
    knownPids.add(`${location}:${proc.pid}`);
    targets.push(targetFromLocalProcess(proc));
  }

  return targets;
}

async function updateTargets(
  instancePath: string,
  previous: StopTarget[],
  descriptors: ProcessDescriptor[]
): Promise<{ targets: StopTarget[]; remaining: StopTarget[] }> {
  const containers = await discoverContainers(instancePath);
  const containerById = new Map(containers.map((container) => [container.id, container]));
  const localProcesses = await discoverLocalProcesses(instancePath);
  const localByPid = new Map(localProcesses.map((proc) => [proc.pid, proc]));

  const targets: StopTarget[] = [];
  const seen = new Set<string>();

  const update = (target: StopTarget, running: boolean): StopTarget => {
    const now = new Date().toISOString();
    const next: StopTarget = { ...target };
    if (running) {
      next.state = target.state === 'stopped' ? 'running' : target.state;
    } else if (target.state !== 'stopped') {
      next.state = 'stopped';
      next.stoppedAt = now;
    }
    return next;
  };

  for (const target of previous) {
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    if (target.kind === 'container' && target.containerId) {
      targets.push(update(target, containerById.has(target.containerId)));
    } else if (target.kind === 'process' && target.pid) {
      const running =
        target.location === 'wsl'
          ? localByPid.has(target.pid)
          : localByPid.has(target.pid) || isPidAlive(target.pid);
      targets.push(update(target, running));
    } else {
      targets.push(target);
    }
  }

  for (const container of containers) {
    const id = `container:${container.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    targets.push(targetFromContainer(container));
  }

  for (const proc of localProcesses) {
    const id = `process:${is_windows ? 'wsl' : 'host'}:${proc.pid}`;
    if (seen.has(id)) continue;
    seen.add(id);
    targets.push(targetFromLocalProcess(proc));
  }

  for (const descriptor of descriptors) {
    if (descriptor.containerId || descriptor.pid <= 0) continue;
    const id = `process:host:${descriptor.pid}`;
    if (seen.has(id)) continue;
    if (!isPidAlive(descriptor.pid)) continue;
    seen.add(id);
    targets.push(
      newTarget(
        id,
        'process',
        `Nextflow process ${descriptor.pid}`,
        summarizeCommand(descriptor.cmd ?? ''),
        'running',
        {
          pid: descriptor.pid,
          pgid: is_windows ? undefined : descriptor.pid,
          command: descriptor.cmd,
          location: 'host'
        }
      )
    );
  }

  const remaining = targets.filter(
    (target) => target.state === 'running' || target.state === 'stopping'
  );
  return { targets, remaining };
}

async function stopLocalProcesses(targets: StopTarget[], mode: StopMode): Promise<void> {
  const signal = mode === 'force' ? 'KILL' : 'INT';
  const processTargets = targets.filter(
    (target) => target.kind === 'process' && target.pid && !target.containerId
  );
  const wslPids = processTargets
    .filter((target) => target.location === 'wsl')
    .map((target) => target.pid as number);
  const wslPgids = [
    ...new Set(
      processTargets
        .filter((target) => target.location === 'wsl' && target.pgid)
        .map((target) => target.pgid as number)
    )
  ];
  const hostPids = processTargets
    .filter((target) => target.location !== 'wsl')
    .map((target) => target.pid as number);
  const hostPgids = [
    ...new Set(
      processTargets
        .filter((target) => target.location !== 'wsl' && target.pgid)
        .map((target) => target.pgid as number)
    )
  ];

  if (is_windows) {
    const wslSignal = async (value: string) => {
      try {
        await execFileAsync(
          'wsl.exe',
          [
            '-d',
            WSL_DISTRO,
            '-u',
            'root',
            '--',
            'bash',
            '-lc',
            `kill -${signal} -- ${shQuote(value)}`
          ],
          { timeout: COMMAND_TIMEOUT_MS }
        );
      } catch (err: any) {
        if (!isAlreadyGoneError(err)) {
          console.warn(`Failed to signal WSL process ${value}:`, err?.message ?? err);
        }
      }
    };
    for (const pgid of wslPgids) await wslSignal(`-${pgid}`);
    for (const pid of wslPids) await wslSignal(String(pid));

    // The Windows cmd.exe/wsl.exe wrapper is outside the Linux process table.
    // Only force it once the Linux side has been asked to stop, so Nextflow
    // gets a chance to clean up first.
    if (mode === 'force') {
      for (const pid of hostPids) {
        try {
          await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            timeout: COMMAND_TIMEOUT_MS
          });
        } catch (err: any) {
          if (!isAlreadyGoneError(err)) {
            console.warn(`Failed to terminate Windows wrapper ${pid}:`, err?.message ?? err);
          }
        }
      }
    }
    return;
  }

  const posixSignal = mode === 'force' ? 'SIGKILL' : 'SIGINT';
  for (const pgid of hostPgids) {
    try {
      process.kill(-pgid, posixSignal);
    } catch {
      /* group may already be gone */
    }
  }
  for (const pid of hostPids) {
    try {
      process.kill(pid, posixSignal);
    } catch {
      /* already gone */
    }
  }
}

async function stopContainers(targets: StopTarget[], mode: StopMode): Promise<void> {
  const ids = [
    ...new Set(
      targets
        .filter((target) => target.kind === 'container' && target.containerId)
        .map((target) => target.containerId as string)
    )
  ];
  if (ids.length === 0) return;
  try {
    if (mode === 'force') {
      await runDocker(['rm', '-f', ...ids]);
    } else {
      await runDocker(['stop', '-t', '2', ...ids]);
    }
  } catch {
    /* next verification pass reports what remains */
  }
}

async function cleanupStoppedContainers(instancePath: string): Promise<void> {
  const containers = await discoverContainers(instancePath, true);
  const ids = containers.filter((container) => !container.running).map((container) => container.id);
  if (ids.length === 0) return;
  try {
    await runDocker(['rm', '-f', ...ids]);
  } catch {
    /* best effort */
  }
}

async function removeAllContainers(instancePath: string): Promise<void> {
  const containers = await discoverContainers(instancePath, true);
  const ids = containers.map((container) => container.id);
  if (ids.length === 0) return;
  try {
    await runDocker(['rm', '-f', ...ids]);
  } catch {
    /* best effort */
  }
}

export async function stopDiscoveredTargets(
  instancePath: string,
  targets: StopTarget[],
  mode: StopMode
): Promise<void> {
  await stopLocalProcesses(targets, mode);
  await stopContainers(targets, mode);
  if (mode === 'force') {
    await removeAllContainers(instancePath);
  }
}

export class StopManager {
  private sessions = new Map<string, StopStatus>();

  async inspect(
    instanceId: string,
    instancePath: string,
    descriptors: ProcessDescriptor[]
  ): Promise<StopStatus> {
    const targets = await discoverStopTargets(instancePath, descriptors);
    return {
      id: `inspect-${Date.now()}`,
      instanceId,
      mode: 'graceful',
      phase: 'reviewing',
      targets,
      startedAt: new Date().toISOString()
    };
  }

  start(
    instanceId: string,
    instancePath: string,
    descriptors: ProcessDescriptor[],
    mode: StopMode,
    onComplete: (stopped: boolean, status: StopStatus) => void
  ): StopStatus {
    const id = `stop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const status: StopStatus = {
      id,
      instanceId,
      mode,
      phase: 'stopping',
      targets: [],
      startedAt: new Date().toISOString()
    };
    this.sessions.set(id, status);
    void this.run(instancePath, descriptors, mode, status, onComplete);
    return status;
  }

  query(id: string): StopStatus | null {
    return this.sessions.get(id) ?? null;
  }

  private async run(
    instancePath: string,
    descriptors: ProcessDescriptor[],
    mode: StopMode,
    status: StopStatus,
    onComplete: (stopped: boolean, status: StopStatus) => void
  ): Promise<void> {
    try {
      const initial = await discoverStopTargets(instancePath, descriptors);
      status.targets = initial.map((target) =>
        target.state === 'running' ? { ...target, state: 'stopping' } : target
      );
      status.phase = 'stopping';

      if (initial.length === 0) {
        status.phase = 'completed';
        status.message = 'No running processes or containers found.';
        status.completedAt = new Date().toISOString();
        onComplete(true, status);
        return;
      }

      await stopDiscoveredTargets(instancePath, initial, mode);

      const knownTargetIds = new Set(status.targets.map((target) => target.id));
      const timeoutMs = 15_000;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const { targets, remaining } = await updateTargets(
          instancePath,
          status.targets,
          descriptors
        );
        status.targets = targets;
        if (remaining.length === 0) {
          await cleanupStoppedContainers(instancePath);
          status.phase = 'completed';
          status.completedAt = new Date().toISOString();
          onComplete(true, status);
          return;
        }
        // A Nextflow task can start between the initial discovery and the
        // signal reaching Nextflow. Stop anything newly discovered on the
        // next verification pass instead of waiting for it to time out.
        const newlyDiscovered = remaining.filter((target) => !knownTargetIds.has(target.id));
        for (const target of remaining) knownTargetIds.add(target.id);
        if (newlyDiscovered.length > 0) {
          await stopDiscoveredTargets(instancePath, newlyDiscovered, mode);
        }
        status.phase = 'verifying';
      }

      status.phase = 'failed';
      status.message = 'Some processes or containers did not stop.';
      status.completedAt = new Date().toISOString();
      onComplete(false, status);
    } catch (err: any) {
      status.phase = 'failed';
      status.message = err?.message ?? 'Failed to stop workflow.';
      status.completedAt = new Date().toISOString();
      onComplete(false, status);
    }
  }
}
