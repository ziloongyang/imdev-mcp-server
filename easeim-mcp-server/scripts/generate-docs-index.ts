#!/usr/bin/env node
/** 根据上游同步准备好的临时目录生成版本化文档索引。 */

import * as fs from 'fs';
import * as path from 'path';
import { normalizePlatform, PLATFORM_INPUT_VALUES } from '../src/utils/platform.js';
import { GENERAL_DOC_MODULES, type GeneralDocsIndex } from '../src/search/GeneralDocSearch.js';
import { docsDataDirectory, type UpstreamDocs } from '../src/utils/docsDataset.js';
import { fencedMarkdownLines, markdownFrontmatter } from '../src/utils/docMarkdown.js';
import type {
  ApiModule,
  DocChunk,
  DocsIndex,
  ErrorCode,
  GuideDoc,
  Layer,
  Platform,
  Product,
  SdkVersion,
  UIKitComponent,
} from '../src/types/index.js';

const RAW_DOCS_DIR = path.resolve(process.env.EASEIM_RAW_DOCS_DIR || '');
const OUTPUT_DIR = docsDataDirectory();
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'index.json');
const QUALITY_REPORT_FILE = path.join(OUTPUT_DIR, 'quality-report.json');
const SUPPORTED_SDK_VERSIONS = new Set<SdkVersion>(['4.x', '5.x']);
const MAX_CHUNK_LINES = 80;
const CHUNK_OVERLAP_LINES = 8;

interface CorpusLocation {
  sdkVersion: SdkVersion;
  platformName: string;
  platformPath: string;
  productName: string;
}

const PRODUCT_NAMES: Record<string, Product> = {
  chatsdk: 'sdk', sdk: 'sdk', chatuikit: 'chatuikit', uikit: 'chatuikit',
  calluikit: 'callkit', callkit: 'callkit', chatroomuikit: 'chatroomuikit', imkit: 'imkit',
};

function listDirectories(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(entry => fs.statSync(path.join(dir, entry)).isDirectory());
}

function walkDir(dir: string, baseDir: string): string[] {
  let results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir)) {
    const filePath = path.join(dir, entry);
    const stat = fs.statSync(filePath);
    if (entry.startsWith('.') || entry === 'node_modules') continue;
    if (stat.isDirectory()) results = results.concat(walkDir(filePath, baseDir));
    else if (/\.md$/i.test(entry)) results.push(path.relative(baseDir, filePath));
  }
  return results;
}

function discoverCorpora(): CorpusLocation[] {
  const corpora: CorpusLocation[] = [];
  for (const sdkVersion of SUPPORTED_SDK_VERSIONS) {
    for (const productName of listDirectories(path.join(RAW_DOCS_DIR, sdkVersion))) {
      if (!Object.hasOwn(PRODUCT_NAMES, productName)) throw new Error('未知文档产品 ' + productName);
      const productDir = path.join(RAW_DOCS_DIR, sdkVersion, productName);
      for (const platformName of listDirectories(productDir)) {
        corpora.push({
          sdkVersion, productName, platformName, platformPath: path.join(productDir, platformName),
        });
      }
    }
  }
  return corpora;
}

function normalizePlatformName(rawPlatform: string): Platform {
  const normalized = rawPlatform.trim().toLowerCase();
  return PLATFORM_INPUT_VALUES.some(value => value === normalized)
    ? normalizePlatform(normalized) as Platform : 'unknown';
}

function analyzeLayer(product: Product): { layer: Layer; component?: UIKitComponent } {
  switch (product) {
    case 'chatuikit': return { layer: 'uikit', component: 'EaseChatUIKit' };
    case 'callkit': return { layer: 'uikit', component: 'EaseCallUIKit' };
    case 'chatroomuikit': return { layer: 'uikit', component: 'EaseChatroomUIKit' };
    case 'imkit': return { layer: 'uikit', component: 'EaseIMKit' };
    default: return { layer: 'sdk' };
  }
}

function splitTokens(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9\u4e00-\u9fa5]+/)
    .map(token => token.trim().toLowerCase())
    .filter(token => token.length > 1);
}

function buildKeywords(
  sdkVersion: SdkVersion | undefined,
  platform: Platform | undefined,
  product: Product,
  title: string,
  relativePath: string,
  extra: string[] = []
): string[] {
  return Array.from(new Set([
    ...(sdkVersion ? [sdkVersion] : []),
    ...(platform ? [platform] : []),
    product,
    ...relativePath.split('/').flatMap(splitTokens),
    ...splitTokens(title),
    ...extra.flatMap(splitTokens),
  ]));
}

function extractMeta(content: string): { title: string; description: string } {
  const lines = content.replace(/^\uFEFF/, '').split('\n');
  const frontmatter = markdownFrontmatter(content);
  const fenced = fencedMarkdownLines(lines, frontmatter.startLine);
  let title = frontmatter.title || '';
  let description = '';
  for (let i = frontmatter.startLine; i < lines.length; i++) {
    if (fenced[i]) continue;
    const trimmed = lines[i].trim();
    if (!title && /^#{1,2}\s+\S/.test(trimmed)) title = trimmed.replace(/^#+\s+/, '');
    else if (title && trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('<') && !trimmed.startsWith(':::')) {
      description = trimmed;
      break;
    }
  }
  return { title, description };
}

function slugifyHeading(heading: string): string {
  return heading.trim().toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function extractCodeSymbols(content: string): string[] {
  const symbols = new Set<string>();
  const patterns = [
    /`([A-Za-z_$][A-Za-z0-9_$.]*(?:\([^`]*\))?)`/g,
    /\b(?:class|interface|enum|struct|protocol|func|function|void|public|private|protected)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const symbol = match[1].replace(/\(.*$/, '');
      if (symbol.length > 1 && symbol.length < 100) symbols.add(symbol);
    }
  }
  return Array.from(symbols).slice(0, 100);
}

type ChunkBase = Pick<DocChunk, 'parentId' | 'docType' | 'title' | 'docPath' | 'product'>
  & Partial<Pick<DocChunk, 'sdkVersion' | 'platform' | 'layer' | 'component'>>;
type ChunkBody = Pick<DocChunk, 'id' | 'sectionTitle' | 'headings' | 'content' | 'codeSymbols' | 'keywords' | 'anchor' | 'startLine' | 'endLine'>;

function buildChunks<T extends ChunkBase>(
  content: string,
  base: T
): Array<T & ChunkBody> {
  const lines = content.split('\n');
  const bodyStart = markdownFrontmatter(content).startLine;
  const fenced = fencedMarkdownLines(lines, bodyStart);
  const headingStack: string[] = [];
  const sections: Array<{ start: number; end: number; title: string; headings: string[] }> = [];
  let currentStart = bodyStart;
  let currentTitle = base.title;
  let currentHeadings = [base.title];

  const closeSection = (end: number) => {
    if (end > currentStart) sections.push({ start: currentStart, end, title: currentTitle, headings: currentHeadings });
  };

  lines.forEach((line, index) => {
    if (index < bodyStart || fenced[index]) return;
    const match = line.replace(/^\uFEFF/, '').match(/^(#{1,6})\s+(.+)$/);
    if (!match) return;
    if (index > currentStart) closeSection(index);
    const level = match[1].length;
    headingStack.length = level - 1;
    headingStack[level - 1] = match[2].trim();
    currentStart = index;
    currentTitle = match[2].trim();
    currentHeadings = headingStack.filter(Boolean);
  });
  closeSection(lines.length);

  const chunks: Array<T & ChunkBody> = [];
  for (const section of sections) {
    let start = section.start;
    while (start < section.end) {
      let end = Math.min(section.end, start + MAX_CHUNK_LINES);
      while (end < section.end && fenced[end - 1]) end++;
      const chunkContent = lines.slice(start, end).join('\n').trim();
      if (chunkContent) {
        const codeSymbols = extractCodeSymbols(chunkContent);
        chunks.push({
          ...base,
          id: `${base.parentId}_chunk_${start + 1}`,
          sectionTitle: section.title,
          headings: section.headings,
          content: chunkContent,
          codeSymbols,
          keywords: buildKeywords(
            base.sdkVersion,
            base.platform,
            base.product,
            section.title,
            base.docPath,
            [...section.headings, ...codeSymbols]
          ),
          anchor: slugifyHeading(section.title) || undefined,
          startLine: start + 1,
          endLine: end,
        });
      }
      if (end >= section.end) break;
      let next = Math.max(start + 1, end - CHUNK_OVERLAP_LINES);
      while (next < end && fenced[next - 1]) next++;
      start = next;
    }
  }
  return chunks;
}

function parseErrorCodes(content: string, sdkVersion: SdkVersion, platform: Platform): Record<string, ErrorCode> {
  const result: Record<string, ErrorCode> = {};
  let table: 'sdk' | 'http' | undefined;
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) { table = undefined; continue; }
    const cells = trimmed.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim());
    const first = cells[0].replace(/<[^>]+>/g, '').replace(/`/g, '').trim();
    if (/^错误码/.test(first)) {
      table = 'sdk';
      continue;
    }
    if (/^HTTP.*(?:返回码|状态码)/i.test(first)) {
      // REST 状态码概述单独索引；同状态下的多种业务错误保留在正文中。
      table = cells.length === 2 ? 'http' : undefined;
      continue;
    }
    if (!table || !/^-?\d+$/.test(first)) continue;
    if (cells.length < (table === 'http' ? 2 : 3)) continue;
    const code = Number(first);
    const description = (cells[table === 'http' ? 1 : 2] || '').replace(/<br\s*\/?>/gi, '\n').trim();
    const solution = (table === 'sdk' ? cells[3] || '' : '').replace(/<br\s*\/?>/gi, '\n').trim();
    const brief = description.split(/[：:]/)[0].trim();
    result[String(code)] = {
      code,
      name: table === 'http' ? `HTTP_${code}` : cells[1].replace(/`/g, '').trim(),
      module: 'unknown',
      brief,
      description,
      causes: brief ? [brief] : [],
      solutions: solution ? [solution] : [],
      platform,
      sdkVersion,
    };
  }
  return result;
}

function recursiveCopy(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const child of fs.readdirSync(src)) recursiveCopy(path.join(src, child), path.join(dest, child));
  } else {
    fs.copyFileSync(src, dest);
  }
}

function countErrorCodes(index: DocsIndex['errorCodeIndex']): number {
  let count = 0;
  for (const byPlatform of Object.values(index)) {
    for (const errors of Object.values(byPlatform)) count += Object.keys(errors || {}).length;
  }
  return count;
}

function main(): void {
  console.log('🚀 开始生成版本化文档索引...\n');
  if (!process.env.EASEIM_RAW_DOCS_DIR) {
    const publishedManifest = path.join(OUTPUT_DIR, 'manifest.json');
    if (fs.existsSync(publishedManifest) && JSON.parse(fs.readFileSync(publishedManifest, 'utf8')).upstreamOnly === true) {
      console.log('当前使用上游文档产物。请运行 npm run sync:docs 更新文档。');
      return;
    }
    throw new Error('请从仓库根目录运行 npm run docs:daily，先从 GitHub 生成文档数据');
  }
  if (!fs.existsSync(RAW_DOCS_DIR)) throw new Error(`目录不存在: ${RAW_DOCS_DIR}`);
  const upstreamFile = path.join(RAW_DOCS_DIR, 'upstream.json');
  const upstream = JSON.parse(fs.readFileSync(upstreamFile, 'utf8')) as UpstreamDocs;
  if (!upstream.upstreamOnly) throw new Error('索引输入必须是 GitHub 文档快照');

  const guides: GuideDoc[] = [];
  const apiModules: ApiModule[] = [];
  const chunks: DocChunk[] = [];
  const errorCodeIndex = { '4.x': {}, '5.x': {} } as DocsIndex['errorCodeIndex'];
  const platforms = new Set<Platform>();
  const sdkVersions = new Set<SdkVersion>();
  const ids = new Set<string>();
  const warnings: string[] = [];

  const corpora = discoverCorpora();
  for (const corpus of corpora) {
    const platform = normalizePlatformName(corpus.platformName);
    if (platform === 'unknown') {
      throw new Error(`未知产品或平台目录（保留已有产物）: ${corpus.platformPath}`);
    }
    platforms.add(platform);
    sdkVersions.add(corpus.sdkVersion);
    console.log(`🌐 处理 ${corpus.sdkVersion}/${corpus.productName}/${platform}`);
    const outputPrefix = `${corpus.sdkVersion}/${corpus.productName}/${platform}`;
    for (const file of walkDir(corpus.platformPath, corpus.platformPath)) {
      const sourcePath = path.join(corpus.platformPath, file);
      const content = fs.readFileSync(sourcePath, 'utf-8');
      const meta = extractMeta(content);
      const title = meta.title || path.basename(file, '.md');
      if (!meta.title) warnings.push(`文档缺少一级标题: ${outputPrefix}/${file}`);
      const product = PRODUCT_NAMES[corpus.productName];
      const { layer, component } = analyzeLayer(product);
      const isError = /(^|\/)(errors?|error_codes?)(\/|\.md$)/i.test(file);
      // 扁平目录默认为指南，接口参考和错误码作为 API 文档；两类均可全文搜索。
      const docType = /^api\//.test(file) || isError || /^api(?:reference|_overview)?\.md$/i.test(path.basename(file)) ? 'api' : 'guide';
      const relativeDocPath = `${outputPrefix}/${file}`;
      const id = relativeDocPath;
      if (ids.has(id)) throw new Error(`重复文档路径（保留已有产物）: ${id}`);
      ids.add(id);
      const keywords = buildKeywords(corpus.sdkVersion, platform, product, title, file);

      if (docType === 'guide') {
        guides.push({ id, title, path: relativeDocPath, platform, sdkVersion: corpus.sdkVersion, product, layer, component, keywords, description: meta.description });
      } else {
        apiModules.push({ id, name: title, description: meta.description, keywords, docPath: relativeDocPath, platform, sdkVersion: corpus.sdkVersion, layer, component });
      }

      const isRedirect = !!upstream.documents[relativeDocPath]?.redirectTo;
      if (!isRedirect) chunks.push(...buildChunks(content, {
        parentId: id,
        docType,
        title,
        docPath: relativeDocPath,
        platform,
        sdkVersion: corpus.sdkVersion,
        product,
        layer,
        component,
      }));
      if (isError && !isRedirect && product === 'sdk') {
        const parsed = parseErrorCodes(content, corpus.sdkVersion, platform);
        if (!Object.keys(parsed).length) warnings.push(`错误码文档未包含可提取的数值表格: ${relativeDocPath}`);
        const versionErrors = errorCodeIndex[corpus.sdkVersion];
        const platformErrors = versionErrors[platform] || {};
        for (const code of Object.keys(parsed)) {
          if (platformErrors[code]) warnings.push(`重复错误码 ${corpus.sdkVersion}/${platform}/${code}`);
        }
        versionErrors[platform] = { ...platformErrors, ...parsed };
      }
    }
  }

  if (!chunks.length) throw new Error('未发现可索引的 Markdown 正文，保留已有产物。');

  const generalIndex: GeneralDocsIndex = {
    schemaVersion: '1.0.0', lastUpdated: new Date().toISOString(), documents: [], chunks: [],
  };
  for (const module of GENERAL_DOC_MODULES) {
    const moduleRoot = path.join(RAW_DOCS_DIR, module);
    for (const file of walkDir(moduleRoot, moduleRoot)) {
      const content = fs.readFileSync(path.join(moduleRoot, file), 'utf8');
      const meta = extractMeta(content);
      const doc = { module, docPath: `${module}/${file}`, title: meta.title || path.basename(file, '.md'), description: meta.description };
      generalIndex.documents.push(doc);
      if (!upstream.documents[doc.docPath]?.redirectTo) generalIndex.chunks.push(...buildChunks(content, {
        ...doc, parentId: doc.docPath, docType: 'guide', product: 'general',
      }));
      if (!meta.title) warnings.push(`文档缺少一级标题: ${doc.docPath}`);
    }
  }

  const sortedVersions = Array.from(sdkVersions).sort();
  const index: DocsIndex = {
    schemaVersion: '4.0.0',
    sdkName: 'EaseIM',
    lastUpdated: new Date().toISOString(),
    platforms: Array.from(platforms).sort(),
    sdkVersions: sortedVersions,
    defaultSdkVersion: sortedVersions.includes('5.x') ? '5.x' : '4.x',
    guides,
    apiModules,
    chunks,
    errorCodeIndex,
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  // 所有文档解析成功后才替换正文，防止未知目录或空语料清空已有版本。
  for (const sdkVersion of SUPPORTED_SDK_VERSIONS) {
    fs.rmSync(path.join(OUTPUT_DIR, sdkVersion), { recursive: true, force: true });
  }
  for (const corpus of corpora) {
    const platform = normalizePlatformName(corpus.platformName);
    const segments = [corpus.sdkVersion, corpus.productName, platform];
    recursiveCopy(corpus.platformPath, path.join(OUTPUT_DIR, ...segments));
  }
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(index, null, 2));
  for (const module of GENERAL_DOC_MODULES) {
    fs.rmSync(path.join(OUTPUT_DIR, module), { recursive: true, force: true });
    recursiveCopy(path.join(RAW_DOCS_DIR, module), path.join(OUTPUT_DIR, module));
  }
  fs.writeFileSync(path.join(OUTPUT_DIR, 'general-index.json'), JSON.stringify(generalIndex, null, 2));
  const qualityReport = {
    generatedAt: index.lastUpdated,
    counts: { guides: guides.length, apiModules: apiModules.length, chunks: chunks.length, errorCodes: countErrorCodes(errorCodeIndex), generalDocuments: generalIndex.documents.length, generalChunks: generalIndex.chunks.length },
    warnings,
  };
  fs.writeFileSync(QUALITY_REPORT_FILE, JSON.stringify(qualityReport, null, 2));
  fs.copyFileSync(upstreamFile, path.join(OUTPUT_DIR, 'upstream.json'));

  console.log(`\n📝 索引已生成: ${OUTPUT_FILE}`);
  console.log(`   SDK 版本: ${index.sdkVersions.join(', ')}`);
  console.log(`   指南/API/分块: ${guides.length}/${apiModules.length}/${chunks.length}`);
  console.log(`   错误码记录: ${qualityReport.counts.errorCodes}`);
  console.log(`   产品/增值服务文档: ${generalIndex.documents.length}，分块: ${generalIndex.chunks.length}`);
  console.log(`   质量警告: ${warnings.length}`);
}

main();
