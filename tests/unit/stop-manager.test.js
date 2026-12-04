import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mock = vi.hoisted(() => {
  const state = {
    processesAlive: true,
    containerRunning: true,
    dockerCalls: []
  };

  const handle = (file, args) => {
    if (file === 'ps') {
      return state.processesAlive
        ? [
            '  100   100 Ss   java -jar nextflow.jar -log /tmp/stop-instance/nextflow.log -name test',
            '  101   100 S    bash -ue .command.run'
          ].join('\n')
        : '';
    }
    if (file === 'docker') {
      state.dockerCalls.push(args);
      if (args[0] === 'ps') {
        const all = args.includes('-a');
        return all || state.containerRunning ? 'abc123\n' : '';
      }
      if (args[0] === 'inspect') {
        return JSON.stringify([
          {
            Id: 'abc123',
            Name: '/nxf-test',
            Config: {
              Image: 'ubuntu:24.04',
              WorkingDir: '/tmp/stop-instance/work/ab/cdef',
              Env: []
            },
            State: {
              Status: state.containerRunning ? 'running' : 'exited',
              Running: state.containerRunning
            }
          }
        ]);
      }
      if (args[0] === 'stop' || args[0] === 'rm') {
        state.containerRunning = false;
        return '';
      }
    }
    throw new Error(`unexpected command: ${file} ${args.join(' ')}`);
  };

  return { state, handle };
});

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    execFile: (file, args, options, callback) => {
      const cb = typeof options === 'function' ? options : callback;
      try {
        cb(null, mock.handle(file, args), '');
      } catch (err) {
        cb(err);
      }
    }
  };
});

import { StopManager, discoverStopTargets } from '../../src/main/stop.js';

describe.skipIf(process.platform === 'win32')('StopManager (POSIX)', () => {
  let killSpy;

  beforeEach(() => {
    mock.state.processesAlive = true;
    mock.state.containerRunning = true;
    mock.state.dockerCalls = [];
    killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 0) {
        if (mock.state.processesAlive) return true;
        throw new Error('ESRCH');
      }
      if (mock.state.processesAlive) mock.state.processesAlive = false;
      return true;
    });
  });

  afterEach(() => {
    killSpy.mockRestore();
  });

  it('discovers the process group and its containers', async () => {
    const targets = await discoverStopTargets('/tmp/stop-instance', [
      { pid: 100, cmd: 'java -jar nextflow.jar -log /tmp/stop-instance/nextflow.log' }
    ]);

    expect(targets.filter((target) => target.kind === 'container')).toHaveLength(1);
    expect(
      targets.filter((target) => target.kind === 'process').map((target) => target.pid)
    ).toEqual([100, 101]);
    // Target ids include the host/WSL namespace so a Windows PID and a WSL PID
    // with the same number cannot collide.
    expect(targets.map((target) => target.id)).toContain('process:host:100');
    expect(targets.map((target) => target.id)).toContain('process:host:101');
  });

  it('does not complete until the process and container are both gone', async () => {
    const manager = new StopManager();
    let completion = null;
    const status = manager.start(
      'instance-1',
      '/tmp/stop-instance',
      [{ pid: 100, cmd: 'java -jar nextflow.jar -log /tmp/stop-instance/nextflow.log' }],
      'graceful',
      (stopped) => {
        completion = { stopped, status: manager.query(status.id) };
      }
    );

    await vi.waitFor(() => expect(completion).not.toBeNull(), { timeout: 10_000 });
    expect(completion.stopped).toBe(true);
    expect(completion.status.phase).toBe('completed');
    expect(completion.status.targets.every((target) => target.state === 'stopped')).toBe(true);
    expect(mock.state.containerRunning).toBe(false);
    expect(mock.state.processesAlive).toBe(false);
  });
});
