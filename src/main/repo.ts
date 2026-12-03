import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { uniqueNamesGenerator, adjectives, animals } from 'unique-names-generator';

interface WorkflowData {
  parameters?: Record<string, any>;
}

interface Params {
  [key: string]: any;
}

export interface ICloneRepo {
  owner: string;
  repo: string;
  version: string;
  url: string;
  path: string;
}

export function parseRepoUrl(repoUrl: string): { owner: string; repo: string; url: string } {
  // Interpret repository reference as short-form or full URL
  let owner: string = '';
  let repo: string = '';
  try {
    // Try to parse as full URL
    const url = new URL(repoUrl);
    if (!url.hostname.includes('github.com')) throw new Error();
    [owner, repo] = url.pathname
      .replace(/^\//, '')
      .replace(/\.git$/, '')
      .split('/');
  } catch {
    // Fallback to short form
    if (!repoUrl.includes('/') || repoUrl.split('/').length !== 2) {
      throw new Error('Invalid repo format. Use either "owner/repo" or full GitHub URL.');
    }
    [owner, repo] = repoUrl.replace(/\.git$/, '').split('/');
  }
  const url = `https://github.com/${owner}/${repo}.git`;
  return { owner, repo, url };
}

export function sortTagsBySemver(tags: string[]): string[] {
  const parseSemver = (tag: string): number[] => {
    const start = tag.match(/\d/);
    if (!start) return [0];
    const cleaned = tag.slice(start.index);
    return cleaned.split('.').map((p) => parseInt(p.match(/^\d+/)?.[0] || '0', 10));
  };
  return [...tags].sort((a, b) => {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  });
}

/**
 * Resolve the branch or tag that cloneRepo would check out for a repository.
 * Shared by the clone and by catalogue preflight validation so both agree.
 */
export async function resolveRepoVersion(
  repoUrl: string,
  ver: string | null = null
): Promise<string> {
  const { url } = parseRepoUrl(repoUrl);
  return resolveVersionForUrl(url, ver);
}

async function resolveVersionForUrl(url: string, ver: string | null = null): Promise<string> {
  let version = ver || (await getDefaultBranch(url));
  if (version === null || version === '' || version === 'latest') {
    const tags = (await getRepoTags(url)) || [];
    if (tags.length === 0) {
      version = 'main';
    } else {
      const sorted = sortTagsBySemver(tags);
      version = sorted[sorted.length - 1];
    }
  }
  return version;
}

/**
 * Check whether a file exists at a branch, tag or commit on GitHub without
 * cloning the repository. Returns false only for a definitive 404: transient
 * network failures return true so the caller can fall back to cloning and
 * validating the checkout locally.
 */
export async function remoteFileExists(
  repoUrl: string,
  ref: string,
  filePath: string
): Promise<boolean> {
  const { owner, repo } = parseRepoUrl(repoUrl);
  const encodedRef = ref.split('/').map(encodeURIComponent).join('/');
  const encodedFile = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodedRef}/${encodedFile}`;
  try {
    const response = await fetch(url, { method: 'HEAD' });
    return response.status !== 404;
  } catch {
    // The preflight is best-effort; the post-clone validation is authoritative.
    return true;
  }
}

export async function cloneRepo(
  repoUrl: string,
  workflowDir: string,
  ver: string | null = null,
  dirSuffix?: string,
  targetDir?: string
): Promise<ICloneRepo> {
  const { owner, repo, url } = parseRepoUrl(repoUrl);

  // Determine the version to clone
  const version = await resolveVersionForUrl(url, ver);

  // Determine and create the target directory
  const suffix = dirSuffix || version;
  const targetDirFinal = targetDir || path.join(workflowDir, owner, repo + '@' + suffix);
  if (fs.existsSync(targetDirFinal)) {
    if (dirSuffix === 'latest' || targetDir) {
      // Remove and re-clone to switch to the selected version
      fs.rmSync(targetDirFinal, { recursive: true, force: true });
    } else {
      return {
        owner: owner,
        repo: repo,
        version: version,
        url: url,
        path: targetDirFinal
      } as ICloneRepo;
    }
  }
  fs.mkdirSync(targetDirFinal, { recursive: true });

  // Clone
  try {
    await git.clone({
      fs,
      http,
      dir: targetDirFinal,
      url: url,
      ref: version, // branch or tag
      singleBranch: true,
      depth: 1
    });
  } catch (err: unknown) {
    fs.rmSync(targetDirFinal, { recursive: true, force: true }); // Clean up on failure
    throw err;
  }

  return {
    owner: owner,
    repo: repo,
    version: version,
    url: url,
    path: targetDirFinal
  } as ICloneRepo;
}

async function getDefaultBranch(url: string) {
  const info = await git.getRemoteInfo({ http, url }); // e.g. "refs/heads/main"
  const head = info.HEAD;
  if (!head) return 'main'; // Fallback if HEAD not found
  return head.replace('refs/heads/', '');
}

export async function syncRepo(path: string) {
  try {
    const branch = await git.currentBranch({ fs, dir: path, fullname: false });
    if (!branch) return { status: 'ok', updated: false };
    const headBefore = await git.resolveRef({ fs, dir: path, ref: branch });
    await git.pull({
      fs,
      http,
      dir: path,
      ref: branch,
      singleBranch: true,
      fastForwardOnly: true,
      author: {
        name: 'GLACIER',
        email: 'noreply@localhost'
      }
    });
    const headAfter = await git.resolveRef({ fs, dir: path, ref: branch });
    return { status: 'ok', updated: headBefore !== headAfter };
  } catch (err: unknown) {
    if (err instanceof Error) {
      return { status: 'error', message: err.message };
    }
    return { status: 'error', message: String(err) };
  }
}

export async function deleteRepo(repoPath: string) {
  try {
    await fs.promises.rm(repoPath, { recursive: true, force: true });
  } catch (err: unknown) {
    if (err instanceof Error) {
      throw new Error(`Failed to delete repo at ${repoPath}: ${err.message}`);
    }
    throw new Error(`Failed to delete repo at ${repoPath}: ${String(err)}`);
  }
}

export async function getRepoTags(url: string) {
  const { url: full_url } = parseRepoUrl(url);
  try {
    const info = await git.getRemoteInfo({ http, url: full_url });
    return Object.keys(info.refs?.tags ?? {}).reverse();
  } catch {
    console.info(`Failed to fetch tags from ${url}`);
    return [];
  }
}

export async function getRepoBranches(url: string) {
  const { url: full_url } = parseRepoUrl(url);
  try {
    const info = await git.getRemoteInfo({ http, url: full_url });
    return Object.keys(info.refs?.heads ?? {});
  } catch {
    console.info(`Failed to fetch branches from ${url}`);
    return [];
  }
}

// Map of remote branch name -> commit SHA for a repository URL.
export async function getRemoteBranchHeads(url: string): Promise<Record<string, string>> {
  const { url: full_url } = parseRepoUrl(url);
  try {
    const info = await git.getRemoteInfo({ http, url: full_url });
    return info.refs?.heads ?? {};
  } catch {
    console.info(`Failed to fetch remote heads from ${url}`);
    return {};
  }
}

// Current branch name of a local repository (null when detached or unreadable).
export async function getRepoBranch(dir: string): Promise<string | null> {
  try {
    const branch = await git.currentBranch({ fs, dir, fullname: false });
    return branch || null;
  } catch {
    return null;
  }
}

// Commit SHA that a local repository is currently checked out at.
export async function getRepoHeadCommit(dir: string): Promise<string | null> {
  try {
    return await git.resolveRef({ fs, dir, ref: 'HEAD' });
  } catch {
    return null;
  }
}

export async function getWorkflowParams(repoPath: string) {
  const yamlPath = path.join(repoPath, 'workflow.yaml');

  try {
    if (!fs.existsSync(yamlPath)) {
      return {};
    }

    const fileContents = fs.readFileSync(yamlPath, 'utf8');
    const data = yaml.load(fileContents) as WorkflowData;

    // Assuming the YAML has a 'parameters' section as in your sample
    if (data && typeof data === 'object' && data.parameters) {
      const params: Params = {};

      for (const [key, val] of Object.entries(data.parameters)) {
        params[key] = val.default !== undefined ? val.default : '';
      }

      return params;
    }

    return {};
  } catch (err) {
    console.error(`Failed to read workflow params from ${yamlPath}:`, err);
    return {};
  }
}

export async function getWorkflowSchema(repoPath: string) {
  const schemaPath = path.join(repoPath, 'nextflow_schema.json');
  try {
    if (!fs.existsSync(schemaPath)) {
      throw new Error(`Schema file not found at ${schemaPath}`);
    }

    const fileContents = fs.readFileSync(schemaPath, 'utf8');
    const schema = JSON.parse(fileContents);
    return schema;
  } catch (err) {
    console.log(`Failed to read workflow schema from ${schemaPath}:`, err);
    return {};
  }
}

export async function getWorkflowGlacierConfig(repoPath: string): Promise<any | null> {
  const configPath = path.join(repoPath, 'glacier.json');
  try {
    if (!fs.existsSync(configPath)) return null;
    const content = fs.readFileSync(configPath, 'utf8');
    return JSON.parse(content);
  } catch {
    return null;
  }
}

export async function isValidWorkflowRepo(repoPath: string) {
  const nextflowSchemaPath = path.join(repoPath, 'nextflow_schema.json');
  const dockerfilePath = path.join(repoPath, 'Dockerfile');

  const nextflowExists = await fs.promises
    .stat(nextflowSchemaPath)
    .then(() => true)
    .catch(() => false);
  const dockerExists = await fs.promises
    .stat(dockerfilePath)
    .then(() => true)
    .catch(() => false);

  return nextflowExists || dockerExists;
}

export function generateUniqueName(existingNames: string[]) {
  const existingNamesSet = new Set(existingNames);
  let newName = '';
  do {
    newName = uniqueNamesGenerator({
      dictionaries: [adjectives, animals],
      separator: '-',
      length: 2
    });
  } while (existingNamesSet.has(newName));
  return newName;
}
