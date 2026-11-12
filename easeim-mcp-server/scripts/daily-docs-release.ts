import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readDocsManifest, resolveUpstreamCommit, syncUpstreamDocs, upstreamRepository } from './sync-upstream-docs.js';
import type { UpstreamDocs } from '../src/utils/docsDataset.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const docsDir = path.join(root, 'easeim-mcp-server/data/docs');
const releaseDir = path.resolve(root, process.env.RELEASE_DIR || 'releases');
const stateFile = path.join(releaseDir, '.docs-daily.json');
const lockDir = path.join(root, 'easeim-mcp-server/.docs-daily.lock');

interface DailyState {
  checkedCommit?: string;
  indexedCommit?: string;
  packagedCommit?: string;
  packagedUpstreamOnly?: true;
}

async function readState(): Promise<DailyState | undefined> {
  try {
    return JSON.parse(await fs.readFile(stateFile, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function saveState(state: DailyState) {
  const temporary = stateFile + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(temporary, stateFile);
}

async function removeLockOwner(owner: string) {
  try {
    await fs.unlink(path.join(lockDir, owner));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    await fs.rmdir(lockDir);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
  }
}

async function acquireDailyLock() {
  const host = hostname();
  const owner = 'owner-' + process.pid + '-' + randomUUID();
  const staging = await fs.mkdtemp(lockDir + '-');
  try {
    await fs.writeFile(path.join(staging, owner), host);
    for (;;) {
      try {
        // The owner file makes a live lock nonempty, so rename cannot replace it.
        await fs.rename(staging, lockDir);
        return () => removeLockOwner(owner);
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
      }

      try {
        const entries = await fs.readdir(lockDir);
        if (!entries.length) continue;
        const [previous] = entries;
        const pid = entries.length === 1 && previous.match(/^owner-([1-9]\d*)-[0-9a-f-]+$/)?.[1];
        if (pid && await fs.readFile(path.join(lockDir, previous), 'utf8') === host) {
          try {
            process.kill(Number(pid), 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
              // Unlink only this owner's unique file, even if another runner reclaimed the lock.
              await removeLockOwner(previous);
              continue;
            }
            if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      throw new Error('已有文档任务在运行或锁归属无法确认，锁目录 ' + lockDir);
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

async function readyManifest() {
  const manifest = await readDocsManifest(docsDir);
  if (!manifest?.upstreamOnly || !manifest.upstreamCommit || !Object.keys(manifest.shards).length) return;
  try {
    const catalog = JSON.parse(await fs.readFile(path.join(docsDir, 'upstream.json'), 'utf8')) as UpstreamDocs;
    if (!catalog.upstreamOnly || catalog.commit !== manifest.upstreamCommit) return;
    for (const name of ['index.json', 'general-index.json']) {
      const stat = await fs.stat(path.join(docsDir, name));
      if (!stat.isFile() || stat.size === 0) return;
    }
    const documents = Object.keys(catalog.documents);
    if (!documents.length) return;
    for (const docPath of documents) {
      const file = path.resolve(docsDir, docPath);
      if (!file.startsWith(docsDir + path.sep) || !(await fs.stat(file)).isFile()) return;
    }
    for (const shard of Object.values(manifest.shards)) {
      const file = path.resolve(docsDir, shard.path);
      if (!file.startsWith(docsDir + path.sep)) return;
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size !== shard.sizeBytes) return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  return manifest;
}

async function pullMarkdown(commit: string, logFd: number) {
  const checkout = path.join(releaseDir, '.docs-upstream');
  const git = (args: string[]) => execFileSync('git', args, {
    stdio: ['ignore', logFd, logFd], timeout: 180_000,
  });
  try {
    await fs.access(path.join(checkout, '.git'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const staging = await fs.mkdtemp(path.join(releaseDir, '.docs-upstream-'));
    try {
      git(['clone', '--filter=blob:none', '--no-checkout', '--depth=1', '--single-branch',
        '--branch', 'doc-v2', upstreamRepository + '.git', staging]);
      git(['-C', staging, 'sparse-checkout', 'set', '--no-cone', '/docs/**/*.[mM][dD]']);
      await fs.rename(staging, checkout);
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  try {
    git(['-C', checkout, 'cat-file', '-e', commit + '^{commit}']);
  } catch {
    git(['-C', checkout, 'fetch', '--depth=1', '--filter=blob:none', '--no-tags', 'origin', commit]);
  }
  git(['-C', checkout, 'checkout', '--detach', '--force', commit]);
  return checkout;
}

async function latestPackage(commit: string, logFd: number): Promise<string | undefined> {
  try {
    const history = await fs.readFile(path.join(releaseDir, '.history'), 'utf8');
    const filename = history.trim().split('\n').at(-1);
    if (!filename?.endsWith('.tar.gz') || filename !== path.basename(filename)) return;
    const artifact = path.join(releaseDir, filename);
    if (!(await fs.stat(artifact)).isFile()) return;
    const member = filename.slice(0, -'.tar.gz'.length) + '/runtime/data/docs/manifest.json';
    try {
      const manifest = JSON.parse(execFileSync('tar', ['-xOzf', artifact, member], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', logFd],
      }));
      if (manifest.upstreamOnly === true && manifest.upstreamCommit === commit) return artifact;
    } catch (error) {
      writeLog(logFd, '无法复用已有发布包 ' + artifact + '。' + String(error));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: { commit: { type: 'string' }, archive: { type: 'string' } } });
  if (values.archive && !values.commit) throw new Error('--archive 需要提供完整的 --commit');
  if (values.commit && !/^[a-f0-9]{40}$/.test(values.commit)) throw new Error('--commit 必须是 40 位 Git SHA');
  const archive = values.archive
    ? path.resolve(process.env.EASEIM_DAILY_CALLER_DIR || process.cwd(), values.archive) : undefined;
  // The release script bundles the repository's data directory.
  delete process.env.EASEIM_DOCS_DIR;
  await fs.mkdir(releaseDir, { recursive: true });
  const releaseLock = await acquireDailyLock();

  let step = '初始化';
  let githubStatus = '尚未检查';
  let shardStatus = '尚未生成';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(releaseDir, '.docs-daily-' + timestamp + '.log');
  let logFile: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    logFile = await fs.open(logPath, 'a', 0o600);
    const logFd = logFile.fd;
    const log = (message: string) => writeLog(logFd, message);
    step = '检查 GitHub';
    const remoteCommit = values.commit || resolveUpstreamCommit(logFd);
    githubStatus = (archive ? '使用本地归档 ' : '已确认提交 ') + remoteCommit.slice(0, 12);
    log('上游提交 ' + remoteCommit);

    step = '检查本地分片';
    let manifest = await readyManifest();
    const initialCommit = manifest?.upstreamCommit;
    let state = await readState();
    if (!state) {
      // The initial snapshot predates this scheduled task and is its baseline.
      state = { packagedCommit: initialCommit, packagedUpstreamOnly: initialCommit ? true : undefined };
      await saveState(state);
    }
    const alreadyChecked = initialCommit && (
      initialCommit === remoteCommit
      || (state.checkedCommit === remoteCommit && state.indexedCommit === initialCommit)
    );
    let changes: { added: number; updated: number; removed: number } | undefined;
    if (!alreadyChecked) {
      step = '拉取 GitHub 文档';
      const checkout = archive ? undefined : await pullMarkdown(remoteCommit, logFd);
      if (checkout) githubStatus = '已拉取提交 ' + remoteCommit.slice(0, 12);
      step = '映射文档及验收分片';
      const result = await syncUpstreamDocs({
        commit: remoteCommit, archive, checkout, skipUnchanged: !!manifest,
      }, log, logFd);
      if (result.status === 'synced') {
        manifest = await readyManifest();
        if (manifest?.upstreamCommit !== remoteCommit) throw new Error('同步后分片清单或提交校验失败');
        changes = result.changes;
        shardStatus = '已生成并通过验收（' + Object.keys(manifest.shards).length + ' 个）';
      }
    }
    const indexedCommit = manifest?.upstreamCommit;
    if (!indexedCommit || !manifest) throw new Error('缺少已验收的文档分片');
    state.checkedCommit = remoteCommit;
    state.indexedCommit = indexedCommit;
    await saveState(state);
    if (!changes) shardStatus = '沿用已验收的 ' + Object.keys(manifest.shards).length + ' 个分片';

    step = '打包及核对发布包';
    let artifact = await latestPackage(indexedCommit, logFd);
    if (artifact && state.packagedUpstreamOnly && state.packagedCommit === indexedCommit && !changes) {
      log('今日无需操作');
      console.log('今日无需操作');
      return;
    }
    if (!artifact) {
      execFileSync('bash', [path.join(root, 'scripts/package-release.sh')], {
        cwd: root, env: { ...process.env, RELEASE_DIR: releaseDir }, stdio: ['ignore', logFd, logFd],
      });
      artifact = await latestPackage(indexedCommit, logFd);
    }
    if (!artifact) throw new Error('发布包内的文档提交与分片清单不一致');
    state.packagedCommit = indexedCommit;
    state.packagedUpstreamOnly = true;
    await saveState(state);
    const update = changes
      ? '新增 ' + changes.added + '、更新 ' + changes.updated + '、移除 ' + changes.removed + ' 篇'
      : '今日无新增，已补齐待打包的文档版本';
    const summary = [
      '今日文档任务完成',
      'GitHub：' + githubStatus,
      '文档：' + update,
      '分片：' + shardStatus,
      '待部署包：' + artifact,
      '日志：' + logPath,
    ].join('\n');
    log(summary);
    console.log(summary);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (logFile) await logFile.appendFile(reason + '\n');
    console.error([
      '今日文档任务失败',
      '失败步骤：' + step,
      'GitHub：' + (step === '检查 GitHub' ? '检查失败' : step === '拉取 GitHub 文档' ? '拉取失败，' + githubStatus : githubStatus),
      '分片：' + shardStatus,
      '待部署包：未就绪',
      '原因：' + reason,
      '日志：' + logPath,
    ].join('\n'));
    process.exitCode = 1;
  } finally {
    try {
      await logFile?.close();
    } finally {
      await releaseLock();
    }
  }
}

function writeLog(fd: number, message: string) {
  // A synchronous write preserves ordering with subprocess output sent to the same descriptor.
  writeSync(fd, message + '\n');
}

await main().catch(error => {
  console.error('今日文档任务失败。' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
