import { describe, it, expect } from 'vitest';
import { isPathWithin, parsePsOutput, summarizeCommand, toPosixPath } from '../../src/main/stop.js';

describe('stop helpers', () => {
  it('parses ps output including commands with spaces and skips zombies', () => {
    const output = [
      '  123   120 Ss   /usr/bin/java -jar nextflow.jar -log /tmp/i/nextflow.log',
      '  124   120 S    /bin/bash -ue .command.run',
      '  125   120 Z    [bash] <defunct>',
      '  126   120 Sl   tee .command.out'
    ].join('\n');

    const processes = parsePsOutput(output);
    expect(processes).toHaveLength(3);
    expect(processes[0]).toMatchObject({
      pid: 123,
      pgid: 120,
      command: '/usr/bin/java -jar nextflow.jar -log /tmp/i/nextflow.log'
    });
    expect(processes.map((proc) => proc.pid)).not.toContain(125);
  });

  it('matches container work directories by instance work prefix only', () => {
    const workDir = '/tmp/instances/owner/repo@v1/instance-1/work';
    expect(isPathWithin(workDir, `${workDir}/ab/cdef`)).toBe(true);
    expect(isPathWithin(workDir, workDir)).toBe(true);
    expect(isPathWithin(workDir, '/tmp/instances/owner/repo@v1/instance-10/work/ab')).toBe(false);
    expect(isPathWithin(workDir, '/tmp/instances/owner/repo@v1/instance-1/workbench')).toBe(false);
  });

  it('maps Windows paths into the WSL filesystem', () => {
    expect(toPosixPath('C:\\Users\\me\\Documents\\GLACIER')).toBe(
      '/mnt/c/Users/me/Documents/GLACIER'
    );
    expect(toPosixPath('d:/data/work')).toBe('/mnt/d/data/work');
  });

  it('summarises long process commands', () => {
    expect(
      summarizeCommand(
        '/usr/bin/java -jar /app/nextflow.jar run /workflow -name brave-lion-mx8x0uy2'
      )
    ).toBe('Nextflow run brave-lion-mx8x0uy2');
    expect(summarizeCommand('/bin/bash -ue .command.run')).toBe('Nextflow task wrapper');
    expect(summarizeCommand('docker run -i --cpu-shares 1024 ubuntu')).toBe(
      'Docker task container'
    );
    expect(summarizeCommand('x'.repeat(150))).toHaveLength(100);
  });
});
