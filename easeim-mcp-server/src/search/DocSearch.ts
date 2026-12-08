/** 版本化、按平台分片加载的正文文档搜索。 */

import * as fs from 'fs';
import * as path from 'path';
import type {
  ApiModule,
  ApiSearchResult,
  DocChunk,
  ErrorCode,
  GuideDoc,
  Platform,
  Product,
  SearchContext,
  SdkVersion,
  AmbiguityDetection,
} from '../types/index.js';
import { AmbiguityDetector } from './AmbiguityDetector.js';
import { QueryExpander } from '../intelligence/QueryExpander.js';
import { InvertedIndex, IndexedDocument } from './InvertedIndex.js';
import { SpellCorrector, QueryCorrectionResult } from '../intelligence/SpellCorrector.js';
import { SearchSuggester, SearchSuggestion } from '../intelligence/SearchSuggester.js';
import { SearchPipeline } from './SearchPipeline.js';
import { normalizePlatform } from '../utils/platform.js';
import { docsDataDirectory, officialUrlForOrigin, type UpstreamDocs } from '../utils/docsDataset.js';

interface DocsShardInfo {
  path: string;
  sdkVersion: SdkVersion;
  platform: Platform;
}

interface DocsManifest {
  schemaVersion: string;
  lastUpdated: string;
  defaultSdkVersion: SdkVersion;
  sdkVersions: SdkVersion[];
  platforms: Platform[];
  shards: Record<string, DocsShardInfo>;
  coverage?: Partial<Record<Platform, Product[]>>;
  migrationGuides?: GuideDoc[];
  upstreamCommit?: string;
  upstreamOnly?: true;
}

interface DocsShard {
  schemaVersion: string;
  sdkVersion: SdkVersion;
  platform: Platform;
  lastUpdated: string;
  guides: GuideDoc[];
  apiModules: ApiModule[];
  chunks: DocChunk[];
  errorCodeIndex: Record<string, ErrorCode>;
}

interface SearchMetadata {
  type: 'api' | 'guide';
  parentId: string;
  title: string;
  description: string;
  sectionTitle?: string;
  platform: Platform;
  sdkVersion: SdkVersion;
  layer: string;
  component?: string;
  docPath: string;
  anchor?: string;
  startLine?: number;
  endLine?: number;
  codeSymbols?: string[];
  navigation?: boolean;
}

interface CachedShard {
  shard: DocsShard;
  index: InvertedIndex;
  lastAccess: number;
}

interface ProcessDocCache {
  manifest: DocsManifest | null;
  upstream?: UpstreamDocs;
  shards: Map<string, CachedShard>;
  maxSize: number;
  accessSequence: number;
  loads: number;
  hits: number;
  spellCorrector: SpellCorrector;
}

let processDocCache: ProcessDocCache | undefined;

function getProcessDocCache(): ProcessDocCache {
  if (processDocCache) return processDocCache;
  const raw = process.env.DOC_SHARD_CACHE_SIZE ?? '16';
  const maxSize = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(maxSize) || maxSize < 1 || maxSize > 64) {
    throw new Error('DOC_SHARD_CACHE_SIZE 必须为 1 至 64 的整数');
  }
  processDocCache = {
    manifest: null, shards: new Map(), maxSize, accessSequence: 0, loads: 0, hits: 0,
    spellCorrector: new SpellCorrector(),
  };
  return processDocCache;
}

export class DocSearch {
  private readonly minApiScore = 2.0;
  private readonly docsDir: string;
  private readonly manifestPath: string;
  // 只共享公开文档派生的数据，不存储查询文本或会话上下文。
  private readonly cache = getProcessDocCache();
  private readonly ambiguityDetector = new AmbiguityDetector();
  private readonly queryExpander = new QueryExpander();
  private readonly spellCorrector = this.cache.spellCorrector;
  private readonly searchSuggester = new SearchSuggester();
  private readonly pipeline: SearchPipeline;

  constructor() {
    this.docsDir = docsDataDirectory();
    this.manifestPath = path.join(this.docsDir, 'manifest.json');
    this.pipeline = new SearchPipeline(this.queryExpander, {
      spellCorrector: this.spellCorrector,
      searchSuggester: this.searchSuggester,
    });
  }

  private loadManifest(): DocsManifest {
    if (this.cache.manifest) return this.cache.manifest;
    try {
      const manifest = JSON.parse(fs.readFileSync(this.manifestPath, 'utf-8')) as DocsManifest;
      if (!manifest.upstreamOnly) throw new Error('文档需要从 GitHub 重新生成');
      this.cache.manifest = manifest;
      return manifest;
    } catch (error) {
      throw new Error(`Failed to load docs manifest: ${error}. 请从仓库根目录运行 npm run docs:daily`);
    }
  }

  private shardKey(sdkVersion: SdkVersion, platform: Platform): string {
    return `${sdkVersion}:${normalizePlatform(platform)}`;
  }

  private upstream(): UpstreamDocs | undefined {
    const commit = this.loadManifest().upstreamCommit;
    if (!commit) return;
    if (!this.cache.upstream) {
      const catalog = JSON.parse(fs.readFileSync(path.join(this.docsDir, 'upstream.json'), 'utf8')) as UpstreamDocs;
      if (!catalog.upstreamOnly || catalog.commit !== commit) throw new Error('文档清单与上游目录不一致');
      this.cache.upstream = catalog;
    }
    return this.cache.upstream;
  }

  private resolveDocumentRoute(docPath: string) {
    const upstream = this.upstream();
    if (!upstream || !Object.hasOwn(upstream.documents, docPath)) return;
    const source = upstream.documents[docPath];
    let target = docPath;
    let destination = source;
    let fragment: string | undefined;
    const visited = new Set<string>();
    while (destination.redirectTo) {
      if (visited.has(target)) throw new Error('文档跳转循环');
      visited.add(target);
      fragment = destination.redirectFragment || fragment;
      target = destination.redirectTo;
      if (!Object.hasOwn(upstream.documents, target)) return;
      destination = upstream.documents[target];
    }
    return { source, target, destination, fragment };
  }

  getOfficialUrl(docPath: string): string | undefined {
    const route = this.resolveDocumentRoute(docPath);
    return route && officialUrlForOrigin(route.destination, route.fragment);
  }

  getOfficialDocument(docPath: string) {
    const upstream = this.upstream();
    const sourcePath = docPath.startsWith('docs/')
      ? Object.keys(upstream?.documents || {}).find(key => upstream?.documents[key].sourcePath === docPath)
      : docPath;
    const route = sourcePath && this.resolveDocumentRoute(sourcePath);
    if (!route) return;
    const officialUrl = officialUrlForOrigin(route.destination, route.fragment);
    if (!officialUrl) return;
    return {
      path: route.target, title: route.destination.title || route.source.title,
      platform: route.destination.platform, sdkVersion: route.destination.sdkVersion,
      officialUrl, readTool: this.documentReadTool(route.target, route.destination),
    };
  }

  findOfficialDocumentPaths(query: string, scope: { platform?: Platform; sdkVersion?: SdkVersion; module?: string }) {
    const normalizedQuery = query.trim().toLowerCase();
    const origins = this.upstream()?.documents || {};
    return Object.entries(origins).flatMap(([docPath, origin]) => {
      if (origin.source !== 'github' || origin.platform !== scope.platform || origin.sdkVersion !== scope.sdkVersion
        || (scope.module && !docPath.startsWith(scope.module + '/'))) return [];
      const name = path.posix.basename(origin.sourcePath).replace(/\.md$/i, '').toLowerCase();
      return [origin.title?.toLowerCase(), name, name + '.md'].includes(normalizedQuery) ? [docPath] : [];
    });
  }

  getDocumentRedirect(docPath: string) {
    const route = this.resolveDocumentRoute(docPath);
    if (!route?.source.redirectTo) return;
    const { source, target, destination, fragment } = route;
    return {
      title: source.title, fragment, officialUrl: officialUrlForOrigin(destination, fragment),
      readTool: this.documentReadTool(target, destination),
    };
  }

  private documentReadTool(docPath: string, destination: { platform?: Platform; sdkVersion?: SdkVersion }) {
    const { platform, sdkVersion } = destination;
    return platform && sdkVersion
      ? { name: 'read_doc', arguments: { path: docPath, platform, sdkVersion } }
      : { name: 'read_general_doc', arguments: { path: docPath } };
  }

  getErrorReferences(platform: Platform, sdkVersion: SdkVersion) {
    const upstream = this.upstream();
    if (!upstream) return [];
    const source = this.errorDocumentPath(platform, sdkVersion);
    const entry = upstream.documents[source];
    const paths = entry?.redirectTo ? [entry.redirectTo] : entry?.references || [];
    return paths.map(target => this.documentReadTool(target, upstream.documents[target]));
  }

  getErrorOfficialUrl(platform: Platform, sdkVersion: SdkVersion) {
    return this.getOfficialUrl(this.errorDocumentPath(platform, sdkVersion));
  }

  private errorDocumentPath(platform: Platform, sdkVersion: SdkVersion) {
    return [sdkVersion, 'chatsdk', normalizePlatform(platform), 'error.md'].join('/');
  }

  private loadShard(info: DocsShardInfo): CachedShard {
    const key = this.shardKey(info.sdkVersion, info.platform);
    const existing = this.cache.shards.get(key);
    if (existing) {
      existing.lastAccess = ++this.cache.accessSequence;
      this.cache.hits += 1;
      return existing;
    }

    const shardPath = path.resolve(this.docsDir, info.path);
    const root = path.resolve(this.docsDir);
    if (!shardPath.startsWith(`${root}${path.sep}`)) throw new Error(`非法分片路径: ${info.path}`);
    const shard = JSON.parse(fs.readFileSync(shardPath, 'utf-8')) as DocsShard;
    const index = new InvertedIndex({
      fieldWeights: {
        name: 6.0,
        title: 5.0,
        sectionTitle: 4.0,
        headings: 4.0,
        codeSymbols: 4.0,
        keywords: 3.0,
        id: 2.5,
        description: 1.5,
        content: 1.0,
      },
    });
    const documents: IndexedDocument[] = [];
    const dictionary: string[] = [];
    const origins = this.upstream()?.documents;

    for (const chunk of shard.chunks || []) {
      documents.push({
        id: chunk.id,
        fields: {
          title: chunk.title,
          sectionTitle: chunk.sectionTitle,
          headings: chunk.headings.join(' '),
          codeSymbols: chunk.codeSymbols.join(' '),
          keywords: chunk.keywords.join(' '),
          content: chunk.content,
        },
        metadata: {
          type: chunk.docType,
          parentId: chunk.parentId,
          title: chunk.title,
          description: this.createSnippet(chunk.content),
          sectionTitle: chunk.sectionTitle,
          platform: chunk.platform,
          sdkVersion: chunk.sdkVersion,
          layer: chunk.layer,
          component: chunk.component,
          docPath: chunk.docPath,
          anchor: chunk.anchor,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          codeSymbols: chunk.codeSymbols,
          navigation: origins?.[chunk.docPath]?.navigation,
        } satisfies SearchMetadata,
      });
      dictionary.push(...chunk.keywords, ...chunk.codeSymbols);
    }

    // 兼容没有正文 chunks 的旧分片。
    if (!documents.length) {
      for (const mod of shard.apiModules || []) {
        documents.push({
          id: mod.id,
          fields: { name: mod.name, id: mod.id, description: mod.description, keywords: mod.keywords.join(' ') },
          metadata: {
            type: 'api', parentId: mod.id, title: mod.name, description: mod.description,
            platform: mod.platform, sdkVersion: mod.sdkVersion, layer: mod.layer,
            component: mod.component, docPath: mod.docPath,
          } satisfies SearchMetadata,
        });
      }
      for (const guide of shard.guides || []) {
        documents.push({
          id: guide.id,
          fields: { title: guide.title, id: guide.id, description: guide.description, keywords: guide.keywords.join(' ') },
          metadata: {
            type: 'guide', parentId: guide.id, title: guide.title, description: guide.description,
            platform: guide.platform, sdkVersion: guide.sdkVersion, layer: guide.layer,
            component: guide.component, docPath: guide.path,
          } satisfies SearchMetadata,
        });
      }
    }

    // 同步构建完成后才发布缓存；同一事件循环中的其他会话只会看到完整索引。
    index.build(documents);
    this.spellCorrector.addWords(dictionary);
    for (const chunk of shard.chunks || []) this.spellCorrector.addCamelCaseWords(chunk.sectionTitle);
    this.evictOldestShardIfNeeded();
    const cached = { shard, index, lastAccess: ++this.cache.accessSequence };
    this.cache.shards.set(key, cached);
    this.cache.loads += 1;
    return cached;
  }

  private evictOldestShardIfNeeded(): void {
    if (this.cache.shards.size < this.cache.maxSize) return;
    let oldestKey: string | undefined;
    let oldestTime = Number.POSITIVE_INFINITY;
    for (const [key, cached] of this.cache.shards) {
      if (cached.lastAccess < oldestTime) {
        oldestTime = cached.lastAccess;
        oldestKey = key;
      }
    }
    if (oldestKey) this.cache.shards.delete(oldestKey);
  }

  private getTargetShardInfos(context?: SearchContext): DocsShardInfo[] {
    const manifest = this.loadManifest();
    const normalizedPlatform = context?.platform ? normalizePlatform(context.platform) : undefined;
    return Object.values(manifest.shards).filter(info =>
      (!context?.sdkVersion || info.sdkVersion === context.sdkVersion)
      && (!normalizedPlatform || normalizePlatform(info.platform) === normalizedPlatform)
    );
  }

  private createSnippet(content: string): string {
    return content.replace(/^#{1,6}\s+.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 360);
  }

  getAvailableSdkVersions(): SdkVersion[] {
    return [...this.loadManifest().sdkVersions];
  }

  getProductCoverage() {
    return this.loadManifest().coverage;
  }

  hasDocumentScope(platform: string, sdkVersion: string): boolean {
    return Object.values(this.loadManifest().shards).some(info =>
      info.sdkVersion === sdkVersion && normalizePlatform(info.platform) === normalizePlatform(platform));
  }

  /** Enumerate actual indexed migration guides, without a top-k cutoff. */
  getMigrationGuides(sdkVersion: SdkVersion, platforms?: string[], product = 'sdk'): GuideDoc[] {
    const guides = this.loadManifest().migrationGuides ?? this.getTargetShardInfos({ sdkVersion })
      .filter(info => !platforms?.length || platforms.includes(normalizePlatform(info.platform)))
      .flatMap(info => this.loadShard(info).shard.guides)
      .filter(guide => /migration|迁移/i.test(`${guide.path} ${guide.title}`));
    return guides.filter(guide => guide.sdkVersion === sdkVersion && guide.product === product
      && (!platforms?.length || platforms.includes(normalizePlatform(guide.platform))))
      .map(guide => ({ ...guide, keywords: [...(guide.keywords || [])] }))
      .sort((a, b) => a.platform.localeCompare(b.platform) || a.path.localeCompare(b.path));
  }

  getCacheStats() {
    return {
      scope: 'process' as const, cachedShards: Array.from(this.cache.shards.keys()),
      cacheSize: this.cache.shards.size, maxSize: this.cache.maxSize,
      loads: this.cache.loads, hits: this.cache.hits,
    };
  }

  clearCache(): void {
    // 进程级操作：影响所有 DocSearch 实例；会话关闭时不应调用。
    this.cache.shards.clear();
  }

  lookupError(code: number, platform: Platform, sdkVersion: SdkVersion): ErrorCode | null {
    const info = this.loadManifest().shards[this.shardKey(sdkVersion, platform)];
    const error = info ? this.loadShard(info).shard.errorCodeIndex[String(code)] : undefined;
    return error ? structuredClone(error) : null;
  }

  searchApi(query: string, context?: SearchContext, limit = 10): {
    results: ApiSearchResult[];
    ambiguity: AmbiguityDetection;
    expandedTerms?: string[];
    spellCorrection?: QueryCorrectionResult;
    suggestion?: SearchSuggestion;
  } {
    const targetShards = this.getTargetShardInfos(context).map(info => this.loadShard(info));
    const exactSymbol = query.trim().toLowerCase();
    const prepared = this.pipeline.prepareQuery(query);
    const candidates = targetShards.flatMap(cached => {
      return cached.index.search(
        prepared.expandedQueryStr,
        Math.max(limit * 5, 30),
        metadata => (metadata?.type === 'api' || metadata?.type === 'guide')
          && (!context?.layer || metadata.layer === context.layer)
          && (!context?.component || metadata.component === context.component)
      );
    });

    const results: ApiSearchResult[] = candidates.map(candidate => {
      const metadata = candidate.metadata as SearchMetadata;
      return {
        name: metadata.sectionTitle && metadata.sectionTitle !== metadata.title
          ? `${metadata.title} / ${metadata.sectionTitle}` : metadata.title,
        module: metadata.parentId,
        moduleName: metadata.title,
        description: metadata.description,
        docPath: metadata.docPath,
        score: (metadata.navigation ? candidate.score * 0.4 : candidate.score)
          + (metadata.codeSymbols?.some(symbol => symbol.toLowerCase() === exactSymbol) ? 50 : 0),
        platform: metadata.platform,
        sdkVersion: metadata.sdkVersion,
        layer: metadata.layer as ApiSearchResult['layer'],
        component: metadata.component as ApiSearchResult['component'],
        sectionTitle: metadata.sectionTitle,
        anchor: metadata.anchor,
        startLine: metadata.startLine,
        endLine: metadata.endLine,
      };
    });
    const limitedResults = this.truncateApiResults(this.rerankApiResults(query, results), limit);
    return {
      results: limitedResults,
      ambiguity: this.ambiguityDetector.detectApiAmbiguity(query, limitedResults, context),
      expandedTerms: prepared.expandedQuery.synonymsUsed.length ? prepared.expandedQuery.expanded : undefined,
      spellCorrection: prepared.spellCorrection,
      suggestion: this.pipeline.buildSuggestion(query, limitedResults, {
        correctedQuery: prepared.spellCorrection?.correctedQuery,
        expandedTerms: prepared.expandedQuery.expanded,
      }),
    };
  }

  private rerankApiResults(query: string, results: ApiSearchResult[]): ApiSearchResult[] {
    const normalized = query.toLowerCase().trim();
    return results.map(result => {
      let bonus = 0;
      const name = result.name.toLowerCase();
      if (name === normalized) bonus += 50;
      if (name.includes(normalized)) bonus += 20;
      if (result.module.toLowerCase().includes(normalized)) bonus += 10;
      if (result.description.toLowerCase().includes(normalized)) bonus += 5;
      if (normalized.includes(name)) bonus += 10;
      return { ...result, score: result.score + bonus };
    }).sort((a, b) => b.score - a.score);
  }

  private truncateApiResults(results: ApiSearchResult[], limit: number): ApiSearchResult[] {
    if (!results.length || results[0].score < this.minApiScore) return [];
    const threshold = Math.max(this.minApiScore, results[0].score * 0.45);
    return results.filter(result => result.score >= threshold).slice(0, limit);
  }

  searchGuide(query: string, context?: SearchContext, limit = 5): {
    results: Array<{ id: string; title: string; description: string; path: string; score: number; platform: Platform; sdkVersion: SdkVersion; sectionTitle?: string; startLine?: number; endLine?: number }>;
    spellCorrection?: QueryCorrectionResult;
  } {
    const targetShards = this.getTargetShardInfos(context).map(info => this.loadShard(info));
    const prepared = this.pipeline.prepareQuery(query);
    const results = targetShards.flatMap(cached => cached.index.search(
      prepared.expandedQueryStr,
      limit,
      metadata => metadata?.type === 'guide'
        && (!context?.layer || metadata.layer === context.layer)
        && (!context?.component || metadata.component === context.component)
    )).sort((a, b) => b.score - a.score).slice(0, limit).map(result => {
      const metadata = result.metadata as SearchMetadata;
      return {
        id: result.docId, title: metadata.title, description: metadata.description, path: metadata.docPath,
        score: result.score, platform: metadata.platform, sdkVersion: metadata.sdkVersion,
        sectionTitle: metadata.sectionTitle, startLine: metadata.startLine, endLine: metadata.endLine,
      };
    });
    return { results, spellCorrection: prepared.spellCorrection };
  }

  getGuidePath(topic: string, platform: Platform, sdkVersion: SdkVersion): string | null {
    const info = this.loadManifest().shards[this.shardKey(sdkVersion, platform)];
    if (!info) return null;
    const normalizedTopic = topic.toLowerCase();
    const guides = [...this.loadShard(info).shard.guides]
      .sort((a, b) => Number(b.product === 'sdk') - Number(a.product === 'sdk'));
    const guide = guides.find(candidate => path.posix.basename(candidate.path, '.md').toLowerCase() === normalizedTopic
      || candidate.title.toLowerCase() === normalizedTopic) ?? guides.find(candidate =>
      candidate.id.toLowerCase().includes(normalizedTopic)
      || candidate.title.toLowerCase().includes(normalizedTopic)
      || candidate.keywords.some(keyword => keyword.includes(normalizedTopic))
    );
    return guide?.path || null;
  }

  readDoc(docPath: string, startLine?: number, endLine?: number): string | null {
    try {
      const root = path.resolve(this.docsDir);
      const fullPath = path.resolve(root, docPath);
      if (fullPath !== root && !fullPath.startsWith(`${root}${path.sep}`)) return null;
      const content = fs.readFileSync(fullPath, 'utf-8');
      if (startLine === undefined && endLine === undefined) return content;
      const lines = content.split('\n');
      const start = Math.max(1, Math.floor(startLine || 1));
      const end = Math.min(lines.length, Math.floor(endLine || lines.length));
      if (start > end) return null;
      return lines.slice(start - 1, end).join('\n');
    } catch {
      return null;
    }
  }

  isDocumentInScope(docPath: string, platform: Platform, sdkVersion: SdkVersion): boolean {
    const upstream = this.upstream();
    if (upstream) {
      const origin = Object.hasOwn(upstream.documents, docPath) && upstream.documents[docPath];
      return !!origin && origin.sdkVersion === sdkVersion && origin.platform === normalizePlatform(platform);
    }
    const info = this.loadManifest().shards[this.shardKey(sdkVersion, platform)];
    if (!info) return false;
    const shard = this.loadShard(info).shard;
    return shard.apiModules.some(doc => doc.docPath === docPath) || shard.guides.some(doc => doc.path === docPath);
  }

  diagnose(symptom: string, platform: Platform, sdkVersion: SdkVersion): ErrorCode[] {
    const info = this.loadManifest().shards[this.shardKey(sdkVersion, platform)];
    if (!info) return [];
    const errors = this.loadShard(info).shard.errorCodeIndex;
    const queryTerms = this.queryExpander.expand(symptom).expanded.map(term => term.toLowerCase());
    const originalTerms = symptom.toLowerCase().split(/\s+/);
    const symptomMap: Record<string, number[]> = {
      '消息发送失败': [500, 501, 502, 503, 504, 505, 506, 507, 508], '发送失败': [500, 501, 502, 503, 504, 505, 506, 507, 508],
      '消息被拦截': [508], '被拉黑': [508, 221], '敏感词': [507], '禁言': [506], '不在群里': [505], '群已解散': [504],
      '登录失败': [200, 201, 202, 203, 204, 205, 206, 207], '登录超时': [200, 201], 'token无效': [204, 206],
      'token过期': [206], '密码错误': [204], '用户不存在': [204], '账号被封禁': [207, 305],
      '连接失败': [300, 301, 302, 303], '网络断开': [300, 301], '网络超时': [300], '服务器错误': [302, 303],
      '加群失败': [600, 601, 602, 603], '群满了': [602], '群不存在': [600], '权限不足': [403], '参数错误': [400], '服务未开通': [1000],
    };
    const matched = new Map<number, { error: ErrorCode; score: number }>();
    for (const [key, codes] of Object.entries(symptomMap)) {
      if (!symptom.includes(key) && !key.includes(symptom)) continue;
      for (const code of codes) if (errors[String(code)]) matched.set(code, { error: errors[String(code)], score: 100 });
    }
    for (const error of Object.values(errors)) {
      if (matched.has(error.code)) continue;
      const searchable = [error.name, error.brief, error.description, ...error.causes, ...error.solutions].join(' ').toLowerCase();
      let score = 0;
      for (const term of originalTerms) if (term.length >= 2 && searchable.includes(term)) score += 20;
      for (const term of queryTerms) if (term.length >= 2 && searchable.includes(term)) score += 10;
      if (score) matched.set(error.code, { error, score });
    }
    return Array.from(matched.values()).sort((a, b) => b.score - a.score).slice(0, 5).map(item => structuredClone(item.error));
  }
}
