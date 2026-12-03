import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { createRequire } from 'module';
import { settings } from './settings.js';
import { getAppVersion } from './updates.js';

const require = createRequire(import.meta.url);

/** Size limits keep a report attachable while still preserving the useful tail. */
const LIMITS = {
  fileBytes: 2 * 1024 * 1024,
  taskBytes: 256 * 1024,
  configBytes: 512 * 1024,
  maxRotatedLogs: 5,
  maxFailedTasks: 25,
  maxRunLogs: 5,
  maxTraceFiles: 5,
  maxAppLogEntries: 500,
  maxAppLogMessageLength: 4000,
  instanceDatabaseBytes: 10 * 1024 * 1024,
  totalBytes: 20 * 1024 * 1024
};

const DOCKER_TIMEOUT_MS = 5000;
const WSL_DOCKER_TIMEOUT_MS = 15000;

export interface DebugReportInstance {
  id: string;
  name: string;
  path: string;
  status?: string;
  launch_time?: string;
  last_update?: string;
  workflow_name?: string;
  workflow_id?: string;
  workflow_version?: string;
  output_path?: string | null;
}

export interface DebugReportAppLog {
  timestamp: string;
  level: string;
  message: string;
}

export interface DebugReportContext {
  instance?: DebugReportInstance;
  configPath?: string;
  documentsPath?: string;
  outputPath?: string;
  resourceRoot?: string;
  instanceDatabasePath?: string;
  appLogs?: DebugReportAppLog[];
  backendLogs?: DebugReportAppLog[];
}

interface TextFile {
  content: string;
  bytes: number;
  truncated: boolean;
}

class DebugReport {
  private parts: string[] = [];
  private length = 0;
  private truncated = false;

  add(text: string): void {
    if (!text) return;
    if (this.length >= LIMITS.totalBytes) {
      this.markTruncated();
      return;
    }
    const remaining = LIMITS.totalBytes - this.length;
    let value = text;
    const size = Buffer.byteLength(value, 'utf8');
    if (size > remaining) {
      value = truncateText(value, remaining) + '\n[REPORT TRUNCATED: size limit reached]\n';
      this.truncated = true;
    }
    this.parts.push(value);
    this.length += Buffer.byteLength(value, 'utf8');
  }

  private markTruncated(): void {
    if (this.truncated) return;
    const marker = '\n[REPORT TRUNCATED: size limit reached]\n';
    this.parts.push(marker);
    this.length += Buffer.byteLength(marker, 'utf8');
    this.truncated = true;
  }

  toString(): string {
    return this.parts.join('');
  }
}

function section(title: string): string {
  return `\n\n==================== ${title} ====================\n`;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]} (${bytes} bytes)`;
}

/** Truncate to a UTF-8 byte budget without splitting a code point. */
function truncateText(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  // Move back off a continuation byte so the decoded string stays valid.
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}

/**
 * Read a text file for inclusion in the report. When the file is too large we
 * keep the beginning and the end: Nextflow puts the version/config header at
 * the top of nextflow.log and the failure at the bottom.
 */
function readTextFile(filePath: string, maxBytes: number): TextFile | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const bytes = stat.size;
    if (bytes <= maxBytes) {
      return { content: fs.readFileSync(filePath, 'utf8'), bytes, truncated: false };
    }
    const headBytes = Math.min(16 * 1024, Math.floor(maxBytes / 4));
    const tailBytes = Math.max(0, maxBytes - headBytes);
    const head = Buffer.alloc(headBytes);
    const tail = Buffer.alloc(tailBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, head, 0, headBytes, 0);
      fs.readSync(fd, tail, 0, tailBytes, Math.max(0, bytes - tailBytes));
    } finally {
      fs.closeSync(fd);
    }
    const content = `${head.toString('utf8')}\n\n----- [TRUNCATED: showing first ${formatBytes(
      headBytes
    )} and last ${formatBytes(tailBytes)} of ${formatBytes(bytes)}] -----\n\n${tail.toString(
      'utf8'
    )}`;
    return { content, bytes, truncated: true };
  } catch {
    return null;
  }
}

function listFiles(dirPath: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function statMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function getElectronLogsDir(): string | null {
  try {
    const electron = require('electron');
    const app = electron?.app;
    if (app?.getPath) return app.getPath('logs');
  } catch {
    // Not running under Electron (or the app is not ready yet).
  }
  return null;
}

function runCommand(
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout || ''}${stderr || ''}`.trim();
        if (error) {
          const reason = error.killed
            ? `timed out after ${timeoutMs}ms`
            : error.message || 'command failed';
          resolve({ ok: false, output: output ? `${output}\n(${reason})` : reason });
        } else {
          resolve({ ok: true, output });
        }
      }
    );
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function header(context: DebugReportContext): string {
  const lines = [
    'GLACIER log report',
    '===================',
    `Collected: ${new Date().toISOString()}`,
    `GLACIER version: ${getAppVersion()}`,
    `Host: ${os.hostname()}`,
    `Platform: ${os.platform()} ${os.release()} (${os.arch()})`,
    '',
    'PRIVACY WARNING',
    'This report contains local file paths, workflow parameter values and possibly',
    'sample identifiers. Review it before sharing it with anyone.',
    ''
  ];
  if (context.instance) {
    lines.push(
      `Instance: ${context.instance.name} (${context.instance.id})`,
      `Workflow: ${context.instance.workflow_name ?? 'unknown'} ${
        context.instance.workflow_version ?? ''
      }`.trim(),
      `Status: ${context.instance.status ?? 'unknown'}`
    );
  } else {
    lines.push('Scope: application-wide (no specific instance)');
  }
  lines.push('');
  return lines.join('\n');
}

async function environmentSection(context: DebugReportContext): Promise<string> {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model ?? 'unknown';
  const cpuSpeed = cpus[0]?.speed ? `${cpus[0].speed} MHz` : 'unknown';
  let nextflowVersion = 'not found';
  if (context.resourceRoot) {
    const marker = path.join(context.resourceRoot, '.nextflow-version');
    const file = readTextFile(marker, 4096);
    if (file) nextflowVersion = file.content.trim();
  }
  if (nextflowVersion === 'not found') {
    // Client-server mode uses Nextflow from PATH rather than the bundled jar.
    const result = await runCommand('nextflow', ['-version'], DOCKER_TIMEOUT_MS);
    const match = result.output.match(/version\s+([0-9][^\s]*)/i);
    nextflowVersion = result.ok
      ? (match?.[1] ?? result.output.split('\n')[0] ?? 'found (version unknown)')
      : `not found: ${result.output}`;
  }

  return [
    section('1. MACHINE AND GLACIER'),
    `OS: ${os.type()} ${os.release()} ${os.version()}`,
    `Platform: ${os.platform()} (${os.arch()})`,
    `CPU: ${cpuModel} (${cpus.length} cores, ${cpuSpeed})`,
    `Memory: ${formatBytes(os.totalmem())} total, ${formatBytes(os.freemem())} free`,
    `Uptime: ${Math.round(os.uptime())} seconds`,
    `Electron: ${process.versions.electron ?? 'not running under Electron'}`,
    `Chrome: ${process.versions.chrome ?? 'n/a'}`,
    `Node: ${process.versions.node}`,
    `V8: ${process.versions.v8}`,
    `Executable: ${process.execPath}`,
    `Working directory: ${process.cwd()}`,
    `Config path: ${context.configPath ?? 'unknown'}`,
    `Documents path: ${context.documentsPath ?? 'unknown'}`,
    `Output path: ${context.outputPath ?? 'unknown'}`,
    `Nextflow version: ${nextflowVersion}`,
    `Resource root: ${context.resourceRoot ?? 'unknown'}`
  ].join('\n');
}

async function dockerSection(): Promise<string> {
  const lines = [section('2. DOCKER AND WSL')];
  let dockerReachable = false;

  try {
    const { docker } = await import('../runners/docker/docker.js');
    const [info, version] = await Promise.all([
      withTimeout(docker.info(), DOCKER_TIMEOUT_MS, 'docker info'),
      withTimeout(docker.version(), DOCKER_TIMEOUT_MS, 'docker version')
    ]);
    dockerReachable = true;
    const remoteVersion = version as any;
    const details = info as any;
    // dockerode's version() returns the server version as a flat object; some
    // deployments wrap it in { Client, Server }.
    const server = remoteVersion?.Server ?? remoteVersion ?? {};
    const client = remoteVersion?.Client ?? {};
    const serverVersion = server.Version ?? details?.ServerVersion ?? 'unknown';
    const serverApi = server.ApiVersion ?? remoteVersion?.ApiVersion ?? 'unknown';
    if (client.Version) {
      lines.push(
        `Docker client version: ${client.Version} (API ${client.ApiVersion ?? 'unknown'})`
      );
    }
    lines.push(
      `Docker server version: ${serverVersion} (API ${serverApi})`,
      `Docker OS/arch: ${details?.OperatingSystem ?? 'unknown'} / ${details?.Architecture ?? 'unknown'}`,
      `Docker kernel: ${details?.KernelVersion ?? 'unknown'}`,
      `Docker CPUs: ${details?.NCPU ?? 'unknown'}`,
      `Docker memory: ${details?.MemTotal ? formatBytes(details.MemTotal) : 'unknown'}`,
      `Docker storage driver: ${details?.Driver ?? 'unknown'}`,
      `Docker cgroup version: ${details?.CgroupVersion ?? 'unknown'}`,
      `Docker runtime: ${details?.DefaultRuntime ?? 'unknown'}`,
      `Docker host name: ${details?.Name ?? 'unknown'}`
    );
  } catch (err) {
    lines.push(`Docker API unavailable: ${errorMessage(err)}`);
  }

  const cliVersion = await runCommand('docker', ['--version'], DOCKER_TIMEOUT_MS);
  lines.push(
    `Docker CLI: ${cliVersion.ok ? cliVersion.output : `unavailable: ${cliVersion.output}`}`
  );

  if (!dockerReachable) {
    // Docker Desktop may be reachable through the CLI even when the SDK call
    // fails, so include the CLI view as a fallback.
    const result = await runCommand(
      'docker',
      [
        'info',
        '--format',
        'CPUs={{.NCPU}} MemoryBytes={{.MemTotal}} OS={{.OperatingSystem}} Arch={{.Architecture}} Server={{.ServerVersion}} Driver={{.Driver}}'
      ],
      DOCKER_TIMEOUT_MS
    );
    lines.push(`Docker CLI info: ${result.ok ? result.output : `unavailable: ${result.output}`}`);
  }

  if (process.platform === 'win32') {
    lines.push('', '--- WSL configuration ---');
    appendFile(lines, '.wslconfig', path.join(os.homedir(), '.wslconfig'), LIMITS.configBytes);
    const wslVersion = await runCommand('wsl', ['--version'], DOCKER_TIMEOUT_MS);
    lines.push(`wsl --version:\n${wslVersion.output || '(no output)'}`);
    const wslStatus = await runCommand('wsl', ['--status'], DOCKER_TIMEOUT_MS);
    lines.push(`wsl --status:\n${wslStatus.output || '(no output)'}`);
    const dockerInWsl = await runCommand(
      'wsl',
      [
        '-d',
        'glacier',
        '--',
        'docker',
        'info',
        '--format',
        'CPUs={{.NCPU}} MemoryBytes={{.MemTotal}} OS={{.OperatingSystem}} Arch={{.Architecture}} Server={{.ServerVersion}} Driver={{.Driver}}'
      ],
      WSL_DOCKER_TIMEOUT_MS
    );
    lines.push(`Docker inside WSL distro "glacier":\n${dockerInWsl.output || '(no output)'}`);
  }

  return lines.join('\n');
}

function appendFile(lines: string[], title: string, filePath: string, maxBytes: number): void {
  const file = readTextFile(filePath, maxBytes);
  if (!file) {
    lines.push(`\n----- ${title}: ${filePath} -----\n[NOT FOUND OR UNREADABLE]`);
    return;
  }
  lines.push(`\n----- ${title}: ${filePath} -----\n${file.content}`);
}

function settingsSection(): string {
  const keys = [
    'autoOutdir',
    'autoStoreDir',
    'outputPath',
    'storeDirPath',
    'resourceLimitsCpu',
    'resourceLimitsMemory',
    'customNextflowConfig',
    'extraPaths',
    'nextflowSyntaxParser',
    'showLogPanel',
    'darkMode'
  ];
  const lines = [section('3. GLACIER SETTINGS')];
  for (const key of keys) {
    let value: unknown;
    try {
      value = settings.get(key as any);
    } catch (err) {
      value = `<unavailable: ${errorMessage(err)}>`;
    }
    if (value === undefined) value = '(not set)';
    const rendered = typeof value === 'string' && value.length > 0 ? value : JSON.stringify(value);
    lines.push(`${key}: ${rendered}`);
  }
  return lines.join('\n');
}

function instanceSection(context: DebugReportContext): string {
  const instance = context.instance;
  if (!instance) {
    return `${section('4. INSTANCE')}No instance supplied.`;
  }
  const lines = [
    section('4. INSTANCE'),
    `Name: ${instance.name}`,
    `ID: ${instance.id}`,
    `Status: ${instance.status ?? 'unknown'}`,
    `Workflow: ${instance.workflow_name ?? 'unknown'}`,
    `Workflow ID: ${instance.workflow_id ?? 'unknown'}`,
    `Workflow version: ${instance.workflow_version ?? 'unknown'}`,
    `Instance path: ${instance.path}`,
    `Output path: ${instance.output_path ?? 'not found / autoOutdir disabled'}`,
    `Launched: ${instance.launch_time ?? 'unknown'}`,
    `Last update: ${instance.last_update ?? 'unknown'}`
  ];

  if (context.instanceDatabasePath && fs.existsSync(context.instanceDatabasePath)) {
    try {
      const size = fs.statSync(context.instanceDatabasePath).size;
      if (size > LIMITS.instanceDatabaseBytes) {
        lines.push(
          '',
          `Instance database is too large to parse (${formatBytes(
            size
          )}); open it directly if process handles are needed.`
        );
      } else {
        // Parse the full database rather than a truncated slice: the entry may
        // be anywhere in the file and partial JSON is not parseable.
        const db = JSON.parse(fs.readFileSync(context.instanceDatabasePath, 'utf8'));
        const run = Array.isArray(db?.runs)
          ? db.runs.find((entry: any) => entry?.id === instance.id)
          : undefined;
        lines.push(
          '',
          '--- Instance database entry (process handles and run history) ---',
          run ? JSON.stringify(run, null, 2) : '(no entry for this instance)'
        );
      }
    } catch (err) {
      lines.push('', `Could not parse instance database: ${errorMessage(err)}`);
    }
  }
  return lines.join('\n');
}

function launchFilesSection(context: DebugReportContext): string {
  const instance = context.instance;
  if (!instance) return '';
  return [
    section('5. LAUNCH FILES'),
    (() => {
      const lines: string[] = [];
      const files: Array<[string, string, number]> = [
        ['glacier-params.json', 'parameters passed to Nextflow', LIMITS.configBytes],
        ['glacier-profile.json', 'execution profile', LIMITS.configBytes],
        ['glacier-run-mode.json', 'normal or test run marker', LIMITS.configBytes],
        ['glacier-instance.json', 'instance provenance and applied defaults', LIMITS.configBytes],
        ['glacier-schema.json', 'effective workflow schema snapshot', LIMITS.configBytes],
        ['nextflow.config', 'GLACIER-generated Nextflow config', LIMITS.configBytes],
        ['user.config', 'custom Nextflow config', LIMITS.configBytes]
      ];
      for (const [name, title, maxBytes] of files) {
        appendFile(lines, title, path.join(instance.path, name), maxBytes);
      }
      return lines.join('\n');
    })()
  ].join('\n');
}

function logFilesSection(context: DebugReportContext): string {
  const instance = context.instance;
  if (!instance) return '';
  const lines = [section('6. NEXTFLOW AND APPLICATION LOGS')];
  appendFile(lines, 'stdout', path.join(instance.path, 'stdout.log'), LIMITS.fileBytes);
  appendFile(lines, 'stderr', path.join(instance.path, 'stderr.log'), LIMITS.fileBytes);

  const nextflowLogs = listFiles(instance.path)
    .filter((entry) => entry.isFile() && entry.name.startsWith('nextflow.log'))
    .map((entry) => path.join(instance.path, entry.name))
    .sort((a, b) => statMtime(b) - statMtime(a))
    .slice(0, LIMITS.maxRotatedLogs);
  if (nextflowLogs.length === 0) {
    lines.push('\nNo nextflow.log files found.');
  }
  for (const logFile of nextflowLogs) {
    appendFile(lines, 'nextflow.log', logFile, LIMITS.fileBytes);
  }

  const logsDir = getElectronLogsDir();
  if (logsDir) {
    appendFile(lines, 'application crash log', path.join(logsDir, 'crash.log'), LIMITS.fileBytes);
  }
  return lines.join('\n');
}

function findTraceFiles(outputPath: string, maxFiles: number): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (found.length >= maxFiles || depth > 6) return;
    for (const entry of listFiles(dir)) {
      if (found.length >= maxFiles) return;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'work' || entry.name === '.git') continue;
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && /^trace.*\.txt$/i.test(entry.name)) {
        found.push(fullPath);
      }
    }
  };
  walk(outputPath, 0);
  return found;
}

function outputSection(context: DebugReportContext): string {
  const instance = context.instance;
  if (!instance) return '';
  const lines = [section('7. OUTPUT LOGS AND TRACE')];
  const outputPath = instance.output_path;
  if (!outputPath || !fs.existsSync(outputPath)) {
    lines.push('No output directory found (autoOutdir may be disabled).');
    return lines.join('\n');
  }

  const runLogs = listFiles(outputPath)
    .filter((entry) => entry.isFile() && entry.name.endsWith('.run_log.txt'))
    .map((entry) => path.join(outputPath, entry.name))
    .sort()
    .slice(0, LIMITS.maxRunLogs);
  if (runLogs.length === 0) {
    lines.push('\nNo *.run_log.txt files found in the output directory.');
  }
  for (const runLog of runLogs) {
    appendFile(lines, 'run log', runLog, LIMITS.fileBytes);
  }

  const traceFiles = findTraceFiles(outputPath, LIMITS.maxTraceFiles);
  if (traceFiles.length === 0) {
    lines.push('\nNo trace*.txt files found in the output directory.');
  }
  for (const traceFile of traceFiles) {
    appendFile(lines, 'trace', traceFile, LIMITS.fileBytes);
  }

  const topLevel = listFiles(outputPath)
    .map((entry) => `${entry.isDirectory() ? 'dir ' : 'file'} ${entry.name}`)
    .sort();
  lines.push('\n--- Output directory listing ---', ...topLevel);
  return lines.join('\n');
}

function workTaskSection(context: DebugReportContext): string {
  const instance = context.instance;
  if (!instance) return '';
  const lines = [section('8. FAILED WORK-DIRECTORY TASKS')];
  const workDir = path.join(instance.path, 'work');
  if (!fs.existsSync(workDir)) {
    lines.push('No work directory found.');
    return lines.join('\n');
  }

  const failed: Array<{ dir: string; exitCode: string }> = [];
  for (const prefix of listFiles(workDir)) {
    if (!prefix.isDirectory()) continue;
    const prefixDir = path.join(workDir, prefix.name);
    for (const task of listFiles(prefixDir)) {
      if (!task.isDirectory()) continue;
      const taskDir = path.join(prefixDir, task.name);
      const exitPath = path.join(taskDir, '.exitcode');
      if (!fs.existsSync(exitPath)) continue;
      let exitCode = '';
      try {
        exitCode = fs.readFileSync(exitPath, 'utf8').trim();
      } catch {
        continue;
      }
      if (exitCode === '0') continue;
      failed.push({ dir: taskDir, exitCode: exitCode || 'unknown' });
    }
  }

  if (failed.length === 0) {
    lines.push('No non-zero .exitcode files found under work/.');
    return lines.join('\n');
  }

  failed.sort((a, b) => a.dir.localeCompare(b.dir));
  lines.push(`Failed tasks: ${failed.length}`);
  if (failed.length > LIMITS.maxFailedTasks) {
    lines.push(
      `Only the first ${LIMITS.maxFailedTasks} failed tasks are included; ${failed.length - LIMITS.maxFailedTasks} omitted.`
    );
  }

  for (const task of failed.slice(0, LIMITS.maxFailedTasks)) {
    const relative = path.relative(instance.path, task.dir);
    lines.push(`\n\n##### ${relative} (exit code: ${task.exitCode}) #####`);

    const entries = listFiles(task.dir)
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const fullPath = path.join(task.dir, entry.name);
        let size = 0;
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          /* ignore */
        }
        return `${entry.name} (${formatBytes(size)})`;
      })
      .sort();
    lines.push(`Files: ${entries.join(', ') || '(none)'}`);

    appendFile(lines, '.command.sh', path.join(task.dir, '.command.sh'), LIMITS.taskBytes);
    appendFile(lines, '.command.err', path.join(task.dir, '.command.err'), LIMITS.taskBytes);
    appendFile(lines, '.command.log', path.join(task.dir, '.command.log'), LIMITS.taskBytes);
    appendFile(lines, '.command.trace', path.join(task.dir, '.command.trace'), LIMITS.taskBytes);

    try {
      const runPath = path.join(task.dir, '.command.run');
      const runFile = readTextFile(runPath, LIMITS.taskBytes);
      if (runFile) {
        const relevant = runFile.content
          .split(/\r?\n/)
          .filter((line) =>
            /docker run|--memory|--platform|--cpus|NXF_|nvidia|containerOptions/i.test(line)
          )
          .join('\n');
        lines.push(
          `\n----- .command.run (runtime flags) -----\n${relevant || '(no matching flags)'}`
        );
      }
    } catch {
      /* best effort */
    }
  }
  return lines.join('\n');
}

function eventLogSection(
  title: string,
  logs: DebugReportAppLog[] | undefined,
  emptyMessage: string
): string {
  const lines = [section(title)];
  const entries = Array.isArray(logs) ? logs.slice(-LIMITS.maxAppLogEntries) : [];
  if (entries.length === 0) {
    lines.push(emptyMessage);
    return lines.join('\n');
  }

  lines.push(`Messages: ${entries.length} (oldest first)`);
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : 'unknown time';
    const level = typeof entry.level === 'string' && entry.level ? entry.level : 'info';
    let message = typeof entry.message === 'string' ? entry.message : String(entry.message ?? '');
    if (message.length > LIMITS.maxAppLogMessageLength) {
      message = `${message.slice(0, LIMITS.maxAppLogMessageLength)}…`;
    }
    lines.push(`[${timestamp}] [${level}] ${message.replace(/\r?\n/g, '\n    ')}`);
  }
  return lines.join('\n');
}

/**
 * Collect a single human-readable log report for one instance, or for the
 * application as a whole when no instance is supplied.
 */
export async function collectDebugReport(context: DebugReportContext): Promise<string> {
  const report = new DebugReport();
  report.add(header(context));
  report.add(await environmentSection(context));
  report.add(await dockerSection());
  report.add(settingsSection());
  report.add(instanceSection(context));
  report.add(launchFilesSection(context));
  report.add(logFilesSection(context));
  report.add(outputSection(context));
  report.add(workTaskSection(context));
  report.add(
    eventLogSection(
      '9. APPLICATION EVENT LOG (THIS SESSION)',
      context.appLogs,
      'No in-app messages recorded.'
    )
  );
  report.add(
    eventLogSection(
      '10. BACKEND LOG (THIS SESSION)',
      context.backendLogs,
      'No backend messages recorded.'
    )
  );
  report.add('\n\n==================== END OF REPORT ====================\n');
  return report.toString();
}
