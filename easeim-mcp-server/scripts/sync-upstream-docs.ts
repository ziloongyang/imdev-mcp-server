import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { docsDataDirectory, officialUrlFromSourcePath, type DocumentOrigin, type UpstreamDocs } from '../src/utils/docsDataset.js';
import { markdownFrontmatter } from '../src/utils/docMarkdown.js';
import { extractDocumentName } from '../src/utils/DocumentCitation.js';
import { normalizePlatform, PLATFORM_INPUT_VALUES } from '../src/utils/platform.js';
import type { Platform, Product, SdkVersion } from '../src/types/index.js';

export const upstreamRepository = 'https://github.com/easemob/easemob-doc';
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const platformsV5 = new Set(['android', 'ios', 'web', 'harmonyos', 'flutter', 'react-native']);
const platformsV4 = new Set([...platformsV5, 'applet']);
const legacyPlatforms = new Set(['unity', 'windows', 'electron', 'linux', 'server-side']);
const callkitPlatforms = new Set(['android', 'ios', 'web']);
const products: Record<string, Product> = {
  chatsdk: 'sdk', chatuikit: 'chatuikit', chatroomuikit: 'chatroomuikit', calluikit: 'callkit',
};

interface MappedFile {
  relative: string;
  route: string;
  product?: Product;
  productVersion?: string;
  platform?: Platform;
  sdkVersion?: SdkVersion;
}

function mappedVersioned(sdkVersion: SdkVersion, folder: string, sourcePlatform: string, parts: string[], productVersion?: string): MappedFile {
  if (!PLATFORM_INPUT_VALUES.some(platform => platform === sourcePlatform)) throw new Error('未知文档平台 ' + sourcePlatform);
  const platform = normalizePlatform(sourcePlatform) as Platform;
  return {
    relative: [sdkVersion, folder, sourcePlatform, ...parts].join('/'),
    route: [sdkVersion, folder, platform, ...parts].join('/'),
    product: products[folder], platform, sdkVersion, productVersion,
  };
}

export function mapUpstream(sourcePath: string): MappedFile | undefined {
  const [, group, first, second, ...rest] = sourcePath.split('/');
  if (group === 'product' || group === 'value-added') {
    const relative = sourcePath.slice('docs/'.length);
    return { relative, route: relative };
  }
  if (!second) return;
  if (group === 'v4' && platformsV4.has(first)) return mappedVersioned('4.x', 'chatsdk', first, [second, ...rest]);
  if (group === 'document' && platformsV5.has(first)) return mappedVersioned('5.x', 'chatsdk', first, [second, ...rest]);
  if (group === 'document' && legacyPlatforms.has(first)) return mappedVersioned('4.x', 'chatsdk', first, [second, ...rest]);
  if (group === 'callkit' && /^v[45]$/.test(first)) {
    if (rest.length && callkitPlatforms.has(second)) {
      return mappedVersioned(first === 'v5' ? '5.x' : '4.x', 'calluikit', second, rest, first.slice(1));
    }
    if (rest.length) throw new Error('上游新增了待映射的 CallKit 平台 ' + sourcePath);
    return;
  }
  if (group === 'callkit' && callkitPlatforms.has(first)) {
    return mappedVersioned('4.x', 'calluikit', first, [second, ...rest], first === 'web' ? '2' : '4');
  }
  if (group === 'uikit' && (first === 'chatuikit' || first === 'chatroomuikit') && rest.length) {
    if (/^v[45]$/.test(second)) {
      const [platform, ...files] = rest;
      if (!files.length) return;
      return mappedVersioned(second === 'v5' ? '5.x' : '4.x', first, platform, files, second.slice(1));
    }
    if (/^v\d+$/.test(second)) throw new Error('上游新增了待映射的 UIKit 版本 ' + sourcePath);
    return mappedVersioned('4.x', first, second, rest);
  }
  if (group === 'uikit' && rest.length) throw new Error('上游新增了待映射的 UIKit 产品 ' + sourcePath);
  if (group === 'v4' || group === 'document' || group === 'callkit') {
    throw new Error('上游新增了待映射的平台 ' + sourcePath);
  }
}

function mapUpstreamPaths(names: string[]) {
  const sources = new Map<string, MappedFile>();
  for (const sourcePath of names) {
    if (sourcePath.split('/').some(part => !part || part === '.' || part === '..' || /[\\\r\u0000]/.test(part))) {
      throw new Error('上游包含非法路径 ' + sourcePath);
    }
    const mapped = mapUpstream(sourcePath);
    if (mapped) {
      if (sources.has(sourcePath)) throw new Error('上游包含重复路径 ' + sourcePath);
      sources.set(sourcePath, mapped);
    }
  }
  for (const [version, platforms] of [['4.x', platformsV4], ['5.x', platformsV5]] as const) {
    for (const platform of platforms) {
      if (![...sources.values()].some(doc => doc.relative.startsWith([version, 'chatsdk', platform, ''].join('/')))) {
        throw new Error('上游缺少预期的 SDK 文档范围 ' + version + '/' + platform);
      }
    }
  }
  return sources;
}

async function unpackMarkdown(archive: string, commit: string, work: string, logFd?: number) {
  const prefix = 'easemob-doc-' + commit + '/';
  const list = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const names = list.split('\n').filter(name => name.startsWith(prefix + 'docs/') && /\.md$/i.test(name));
  if (!names.length) throw new Error('归档中缺少该提交的 docs 目录');
  const sources = mapUpstreamPaths(names.map(name => name.slice(prefix.length)));
  const memberList = path.join(work, 'members.txt');
  await fs.writeFile(memberList, [...sources.keys()].map(name => prefix + name).join('\n') + '\n');
  execFileSync('tar', ['-xzf', archive, '-C', work, '-T', memberList], {
    stdio: logFd === undefined ? 'inherit' : ['ignore', logFd, logFd],
  });
  return { extracted: await fs.realpath(path.join(work, prefix)), sources };
}

async function checkoutMarkdown(checkout: string, commit: string) {
  const extracted = await fs.realpath(checkout);
  const list = execFileSync('git', ['-C', extracted, 'ls-tree', '-r', '--name-only', '-z', commit, '--', 'docs/'], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  const sources = mapUpstreamPaths(list.split('\0').filter(name => /\.md$/i.test(name)));
  return { extracted, sources };
}

function resolvePageUri(sourcePath: string, pageUri: string) {
  const [href, fragment] = pageUri.split('#', 2);
  if (/^(?:[\w+.-]+:|\/\/)/.test(href)) throw new Error('无法解析外部跳转 ' + pageUri);
  const pathname = decodeURI(href.split('?', 1)[0]);
  const normalized = pathname.startsWith('/')
    ? path.posix.normalize('docs' + pathname) : path.posix.join(path.posix.dirname(sourcePath), pathname);
  const document = normalized.endsWith('/') ? normalized + 'README.md' : normalized.replace(/\.html$/, '.md');
  return { document, fragment };
}

async function requireRegularFile(root: string, file: string) {
  if (!(await fs.lstat(file)).isFile() || !((await fs.realpath(file)).startsWith(root + path.sep))) {
    throw new Error('归档成员不是普通文档 ' + file);
  }
}

async function saveDocument(raw: string, file: string, content: Buffer) {
  const output = path.join(raw, file);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, content, { flag: 'wx' });
}

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
async function prepareCorpus(extracted: string, sources: Map<string, MappedFile>, commit: string, raw: string) {
  const documents: Record<string, DocumentOrigin> = Object.create(null);
  const counts = { upstream: 0, redirects: 0 };
  for (const [sourcePath, mapped] of sources) {
    const file = path.join(extracted, sourcePath);
    await requireRegularFile(extracted, file);
    const content = await fs.readFile(file);
    const hash = sha256(content);
    const markdown = content.toString('utf8');
    const { pageUri, navigation } = markdownFrontmatter(markdown);
    if (documents[mapped.route]) throw new Error('文档路径冲突 ' + mapped.route);
    const origin: DocumentOrigin = {
      sourcePath, source: 'github', sha256: hash, officialUrl: officialUrlFromSourcePath(sourcePath),
      title: extractDocumentName(markdown), platform: mapped.platform,
      sdkVersion: mapped.sdkVersion, product: mapped.product, productVersion: mapped.productVersion,
      ...(navigation ? { navigation } : {}),
    };
    if (pageUri) {
      const target = resolvePageUri(sourcePath, pageUri);
      origin.redirectTo = sources.get(target.document)?.route;
      if (!origin.redirectTo) throw new Error(sourcePath + ' 指向未映射页面 ' + target.document);
      if (target.fragment) origin.redirectFragment = target.fragment;
      counts.redirects++;
    } else if (mapped.product === 'sdk' && /\/error(?:s|_codes?)?\.md$/i.test(sourcePath)) {
      const references = [...markdown.matchAll(/\]\((\/(?!\/)[^\s)]+\/error\.html)\)/g)]
        .map(match => sources.get(resolvePageUri(sourcePath, match[1]).document)?.route)
        .filter((route): route is string => !!route && route !== mapped.route);
      if (references.length) origin.references = [...new Set(references)];
    }
    documents[mapped.route] = origin;
    await saveDocument(raw, mapped.relative, content);
    counts.upstream++;
  }
  for (const [route, origin] of Object.entries(documents)) {
    const visited = new Set([route]);
    let next = origin.redirectTo;
    while (next) {
      if (visited.has(next)) throw new Error('文档跳转循环 ' + route);
      visited.add(next);
      next = documents[next].redirectTo;
    }
  }

  const metadata: UpstreamDocs = { repository: upstreamRepository, commit, upstreamOnly: true, documents };
  await fs.writeFile(path.join(raw, 'upstream.json'), JSON.stringify(metadata, null, 2) + '\n');
  return { metadata, report: { commit, ...counts } };
}

async function download(archive: string, commit: string) {
  const response = await fetch('https://codeload.github.com/easemob/easemob-doc/tar.gz/' + commit, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body) throw new Error('GitHub 归档下载失败 ' + response.status);
  await pipeline(response.body, createWriteStream(archive, { flags: 'wx' }));
}

async function publish(stage: string, destination: string, work: string) {
  const lock = destination + '.sync-lock';
  const previous = destination === docsDataDirectory() && !process.env.EASEIM_DOCS_DIR
    ? path.resolve(destination, '../../.docs-previous') : destination + '.previous';
  const oldBackup = path.join(work, 'previous-backup');
  await fs.mkdir(lock);
  let movedBackup = false;
  let movedCurrent = false;
  try {
    movedBackup = await renameIfPresent(previous, oldBackup);
    movedCurrent = await renameIfPresent(destination, previous);
    await fs.rename(stage, destination);
  } catch (error) {
    if (movedCurrent) await fs.rename(previous, destination);
    if (movedBackup) await fs.rename(oldBackup, previous);
    throw error;
  } finally {
    await fs.rmdir(lock);
  }
}

async function renameIfPresent(from: string, to: string) {
  try {
    await fs.rename(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return false;
  }
}

export function resolveUpstreamCommit(logFd?: number) {
  const commit = execFileSync('git', ['ls-remote', '--exit-code', upstreamRepository + '.git', 'refs/heads/doc-v2'], {
    encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', logFd ?? 'inherit'],
  }).trim().split(/\s+/, 1)[0];
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('GitHub 返回的 doc-v2 提交无效');
  return commit;
}

export async function readDocsManifest(directory: string) {
  try {
    return JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')) as {
      upstreamCommit?: string; upstreamOnly?: true; shards: Record<string, { path: string; sizeBytes: number }>;
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function compareCorpora(next: UpstreamDocs, previous?: UpstreamDocs) {
  const changes = { added: 0, updated: 0, removed: 0 };
  const oldDocuments = previous?.documents || {};
  for (const [route, origin] of Object.entries(next.documents)) {
    if (!Object.hasOwn(oldDocuments, route)) changes.added++;
    else {
      const storedOrigin = Object.fromEntries(Object.entries(origin).filter(([, value]) => value !== undefined));
      if (!isDeepStrictEqual(oldDocuments[route], storedOrigin)) changes.updated++;
    }
  }
  for (const route of Object.keys(oldDocuments)) {
    if (!Object.hasOwn(next.documents, route)) changes.removed++;
  }
  return changes;
}

async function readPublishedCatalog(directory: string) {
  const manifest = await readDocsManifest(directory);
  if (!manifest?.upstreamCommit || !Object.keys(manifest.shards).length) return;
  try {
    const catalog = JSON.parse(await fs.readFile(path.join(directory, 'upstream.json'), 'utf8')) as UpstreamDocs;
    if (catalog.commit === manifest.upstreamCommit) return catalog;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function syncUpstreamDocs(options: {
  commit: string; archive?: string; checkout?: string; output?: string; preview?: boolean; skipUnchanged?: boolean;
}, log: (message: string) => void = console.log, logFd?: number) {
  const { commit } = options;
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('--commit 必须是 40 位 Git SHA');
  const destination = options.output ? path.resolve(options.output) : docsDataDirectory();
  const parent = path.dirname(destination);
  await fs.mkdir(parent, { recursive: true });
  const work = await fs.mkdtemp(path.join(parent, '.docs-sync-'));
  try {
    const archive = options.archive ? path.resolve(options.archive) : path.join(work, 'upstream.tar.gz');
    if (!options.archive && !options.checkout) {
      try {
        await download(archive, commit);
      } catch (error) {
        throw new Error('GitHub 文档归档下载失败。' + (error instanceof Error ? error.message : String(error)), { cause: error });
      }
    }
    const raw = path.join(work, 'raw');
    const { extracted, sources } = options.checkout
      ? await checkoutMarkdown(options.checkout, commit) : await unpackMarkdown(archive, commit, work, logFd);
    const { metadata, report } = await prepareCorpus(extracted, sources, commit, raw);
    const previous = await readPublishedCatalog(destination);
    const changes = compareCorpora(metadata, previous);
    log(JSON.stringify({ ...report, changes }, null, 2));
    if (options.preview) return { status: 'preview' as const, changes };
    if (options.skipUnchanged && previous?.upstreamOnly && !changes.added && !changes.updated && !changes.removed) {
      return { status: 'unchanged' as const, changes };
    }
    const stage = path.join(work, 'data');
    const env = { ...process.env, EASEIM_RAW_DOCS_DIR: raw, EASEIM_DOCS_DIR: stage };
    for (const script of ['generate-docs-index.ts', 'generate-doc-shards.ts', '../tests/test-upstream-docs.ts']) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', path.join('scripts', script)], {
        cwd: packageRoot, stdio: logFd === undefined ? 'inherit' : ['ignore', logFd, logFd], env,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('文档构建或验收失败 ' + script);
    }
    await publish(stage, destination, work);
    log('文档已发布到 ' + destination);
    return { status: 'synced' as const, changes };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    archive: { type: 'string' }, commit: { type: 'string' }, output: { type: 'string' },
    preview: { type: 'boolean' },
  } });
  if (values.archive && !values.commit) throw new Error('--archive 需要提供完整的 --commit');
  await syncUpstreamDocs({ ...values, commit: values.commit || resolveUpstreamCommit() });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
