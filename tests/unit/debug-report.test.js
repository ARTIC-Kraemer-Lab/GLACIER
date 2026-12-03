import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const dockerMock = vi.hoisted(() => ({
  info: vi.fn(),
  version: vi.fn()
}));

vi.mock('../../src/runners/docker/docker.js', () => ({
  docker: dockerMock
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    execFile: vi.fn((_command, _args, _options, callback) => {
      const done = typeof _options === 'function' ? _options : callback;
      done?.(new Error('docker CLI not available'), '', '');
    })
  };
});

import { collectDebugReport } from '../../src/main/diagnostics.js';
import { Collection } from '../../src/main/collection.js';

let tmpDir;
let instanceDir;
let outputDir;

function write(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function context(overrides = {}) {
  return {
    instance: {
      id: 'calm-raven',
      name: 'calm-raven',
      path: instanceDir,
      status: 'failed',
      launch_time: '2026-12-03T10:00:00.000Z',
      last_update: '2026-12-03T10:05:00.000Z',
      workflow_name: 'exit1',
      workflow_id: 'glacier/exit1',
      workflow_version: 'main',
      output_path: outputDir
    },
    configPath: path.join(tmpDir, 'library'),
    documentsPath: tmpDir,
    outputPath: path.join(tmpDir, 'output'),
    resourceRoot: path.join(tmpDir, 'bundle'),
    instanceDatabasePath: path.join(tmpDir, 'instances.json'),
    appLogs: [
      { timestamp: '2026-12-03T20:00:00.000Z', level: 'info', message: 'Launching workflow' },
      { timestamp: '2026-12-03T20:00:05.000Z', level: 'error', message: 'Workflow failed' }
    ],
    backendLogs: [
      { timestamp: '2026-12-03T19:59:59.000Z', level: 'info', message: 'Parsing collection' },
      { timestamp: '2026-12-03T20:00:01.000Z', level: 'info', message: 'Spawning nextflow' }
    ],
    ...overrides
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glacier-debug-test-'));
  instanceDir = path.join(tmpDir, 'instances', 'glacier', 'exit1@main', 'calm-raven');
  outputDir = path.join(tmpDir, 'output', 'glacier', 'exit1@main', 'calm-raven');

  dockerMock.info.mockResolvedValue({
    NCPU: 4,
    MemTotal: 8 * 1024 * 1024 * 1024,
    OperatingSystem: 'Docker Desktop',
    Architecture: 'x86_64',
    KernelVersion: '6.10.0',
    Driver: 'overlay2',
    CgroupVersion: '2',
    DefaultRuntime: 'runc',
    Name: 'test-host'
  });
  dockerMock.version.mockResolvedValue({
    Client: { Version: '27.0.0', ApiVersion: '1.46' },
    Server: { Version: '27.0.0', ApiVersion: '1.46' }
  });

  write(path.join(tmpDir, 'bundle', '.nextflow-version'), '26.10.7\n');
  write(path.join(instanceDir, 'glacier-params.json'), '{"outdir":"/tmp/out"}\n');
  write(path.join(instanceDir, 'glacier-profile.json'), '{"profile":"docker"}\n');
  write(path.join(instanceDir, 'nextflow.config'), 'process { resourceLimits { cpus = 2 } }\n');
  write(path.join(instanceDir, 'user.config'), '// custom\n');
  write(path.join(instanceDir, 'stdout.log'), 'Launching workflow\n');
  write(path.join(instanceDir, 'stderr.log'), 'WARN something\n');
  write(
    path.join(instanceDir, 'nextflow.log'),
    [
      'Dec-03 10:00:00.000 [main] DEBUG nextflow.Nextflow - Nextflow version 26.10.7',
      'Dec-03 10:00:01.000 [Task monitor] ERROR nextflow.processor.TaskProcessor - Command exit status: 1',
      'Dec-03 10:00:02.000 [main] INFO  nextflow.Session - Work dir: /tmp/work'
    ].join('\n')
  );
  write(path.join(instanceDir, 'nextflow.log.1'), 'older run\n');

  const taskDir = path.join(instanceDir, 'work', 'ab', 'cdef12');
  write(path.join(taskDir, '.exitcode'), '1\n');
  write(
    path.join(taskDir, '.command.sh'),
    '#!/bin/bash\nset -euo pipefail\necho "This process will exit with code 1"\nexit 1\n'
  );
  write(
    path.join(taskDir, '.command.run'),
    'docker run --memory 2g --platform linux/amd64 image\nnxf_main() { true; }\n'
  );
  write(path.join(taskDir, '.command.err'), 'OutOfMemoryError: killed\n');
  write(path.join(taskDir, '.command.log'), 'task log line\n');
  write(path.join(taskDir, '.command.trace'), 'task_id\thash\tstatus\n1\tcdef12\tCOMPLETED\n');

  write(path.join(outputDir, 'execution', 'trace.txt'), 'name\tstatus\nFAILER\tFAILED\n');
  write(path.join(outputDir, 'pipeline_info', 'trace.txt'), 'name\tstatus\nFAILER\tFAILED\n');
  write(path.join(outputDir, 'run.run_log.txt'), 'pipeline run log\n');

  write(
    path.join(tmpDir, 'instances.json'),
    JSON.stringify(
      {
        version: 2,
        runs: [
          {
            id: 'calm-raven',
            workflow: 'glacier/exit1@main',
            runs: [{ datetime: '2026-12-03T10:00:00.000Z', status: 'failed' }]
          }
        ]
      },
      null,
      2
    )
  );
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('log report', () => {
  it('collects environment, Docker, logs and failed work tasks', async () => {
    const report = await collectDebugReport(context());

    expect(report).toContain('GLACIER log report');
    expect(report).toContain('PRIVACY WARNING');
    expect(report).toContain('26.10.7');
    expect(report).toContain('Docker client version: 27.0.0');
    expect(report).toContain('Docker server version: 27.0.0');
    expect(report).toContain('Docker CPUs: 4');
    expect(report).toContain('glacier-params.json');
    expect(report).toContain('"profile":"docker"');
    expect(report).toContain('stdout.log');
    expect(report).toContain('nextflow.log.1');
    expect(report).toContain('Instance database entry');
    expect(report).toContain('FAILED WORK-DIRECTORY TASKS');
    expect(report).toContain('exit code: 1');
    expect(report).toContain('This process will exit with code 1');
    expect(report).toContain('OutOfMemoryError: killed');
    expect(report).toContain('--memory 2g');
    expect(report).toContain('run.run_log.txt');
    expect(report).toContain('trace.txt');
    expect(report).toContain('APPLICATION EVENT LOG (THIS SESSION)');
    expect(report).toContain('[2026-12-03T20:00:00.000Z] [info] Launching workflow');
    expect(report).toContain('[2026-12-03T20:00:05.000Z] [error] Workflow failed');
    expect(report).toContain('BACKEND LOG (THIS SESSION)');
    expect(report).toContain('[2026-12-03T19:59:59.000Z] [info] Parsing collection');
    expect(report).toContain('[2026-12-03T20:00:01.000Z] [info] Spawning nextflow');
    expect(report).toContain('END OF REPORT');
  });

  it('still produces a report when Docker and files are missing', async () => {
    dockerMock.info.mockRejectedValue(new Error('Cannot connect to Docker'));
    dockerMock.version.mockRejectedValue(new Error('Cannot connect to Docker'));
    fs.rmSync(instanceDir, { recursive: true, force: true });
    fs.rmSync(outputDir, { recursive: true, force: true });

    const report = await collectDebugReport(context({ instanceDatabasePath: undefined }));

    expect(report).toContain('Docker API unavailable: Cannot connect to Docker');
    expect(report).toContain('No work directory found.');
    expect(report).toContain('No output directory found');
    expect(report).toContain('END OF REPORT');
  });

  it('supports an application-wide report without an instance', async () => {
    const report = await collectDebugReport(context({ instance: undefined }));

    expect(report).toContain('Scope: application-wide (no specific instance)');
    expect(report).toContain('No instance supplied.');
    expect(report).toContain('END OF REPORT');
  });

  it('notes when no in-app messages were recorded', async () => {
    const report = await collectDebugReport(context({ appLogs: [] }));

    expect(report).toContain('APPLICATION EVENT LOG (THIS SESSION)');
    expect(report).toContain('No in-app messages recorded.');
  });

  it('truncates very large log files with a marker', async () => {
    write(path.join(instanceDir, 'stderr.log'), 'A'.repeat(3 * 1024 * 1024));

    const report = await collectDebugReport(context());

    expect(report).toContain('[TRUNCATED: showing first');
    expect(report.length).toBeLessThan(3 * 1024 * 1024);
  });

  it('Collection.collectDebugInfo writes the report and appends .txt', async () => {
    Collection['singleton'] = undefined;
    const collection = Collection.getInstance();
    collection.root_path = tmpDir;
    collection.documents_root_path = tmpDir;
    collection.workflows = [];
    const instance = {
      id: 'calm-raven',
      name: 'calm-raven',
      path: instanceDir,
      status: 'failed',
      workflow_version: {
        name: 'exit1',
        parent_id: 'glacier/exit1',
        version: 'main',
        path: path.join(tmpDir, 'workflows', 'glacier', 'exit1@main')
      }
    };
    collection.workflow_instances = [instance];

    const destination = path.join(tmpDir, 'debug-report');
    const result = await collection.collectDebugInfo(instance, destination);

    expect(result.path).toBe(`${destination}.txt`);
    expect(result.bytes).toBeGreaterThan(0);
    expect(fs.readFileSync(result.path, 'utf8')).toContain('GLACIER log report');
  });
});
