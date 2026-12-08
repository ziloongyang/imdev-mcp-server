#!/usr/bin/env node
/** 将完整文档索引拆为 <sdkVersion>/<platform> 分片。 */

import * as fs from 'fs';
import * as path from 'path';
import type { DocChunk, DocsIndex, ErrorCode, GuideDoc, ApiModule, Platform, Product, SdkVersion } from '../src/types/index.js';
import { docsDataDirectory, type UpstreamDocs } from '../src/utils/docsDataset.js';

const DATA_DIR = docsDataDirectory();
const INDEX_PATH = path.join(DATA_DIR, 'index.json');
const MANIFEST_PATH = path.join(DATA_DIR, 'manifest.json');
const SHARDS_DIR = path.join(DATA_DIR, 'shards');

export interface DocsShard {
  schemaVersion: string;
  sdkVersion: SdkVersion;
  platform: Platform;
  lastUpdated: string;
  guides: GuideDoc[];
  apiModules: ApiModule[];
  chunks: DocChunk[];
  errorCodeIndex: Record<string, ErrorCode>;
}

export interface DocsShardInfo {
  path: string;
  sdkVersion: SdkVersion;
  platform: Platform;
  guideCount: number;
  apiModuleCount: number;
  chunkCount: number;
  errorCodeCount: number;
  sizeBytes: number;
}

export interface DocsManifest {
  schemaVersion: string;
  lastUpdated: string;
  defaultSdkVersion: SdkVersion;
  sdkVersions: SdkVersion[];
  platforms: Platform[];
  shards: Record<string, DocsShardInfo>;
  coverage: Partial<Record<Platform, Product[]>>;
  migrationGuides: GuideDoc[];
  upstreamCommit?: string;
  upstreamOnly?: true;
  stats: {
    totalGuides: number;
    totalApiModules: number;
    totalChunks: number;
    totalErrorCodes: number;
  };
}

function shardKey(sdkVersion: SdkVersion, platform: Platform): string {
  return `${sdkVersion}:${platform}`;
}

function main(): void {
  if (!fs.existsSync(INDEX_PATH)) throw new Error(`索引文件不存在: ${INDEX_PATH}`);
  const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf-8')) as DocsIndex;
  const shards: Record<string, DocsShardInfo> = {};
  let totalErrors = 0;

  for (const sdkVersion of index.sdkVersions) {
    for (const platform of index.platforms) {
      const guides = index.guides.filter(doc => doc.sdkVersion === sdkVersion && doc.platform === platform);
      const apiModules = index.apiModules.filter(doc => doc.sdkVersion === sdkVersion && doc.platform === platform);
      const chunks = index.chunks.filter(doc => doc.sdkVersion === sdkVersion && doc.platform === platform);
      const errors = index.errorCodeIndex[sdkVersion]?.[platform] || {};
      if (!guides.length && !apiModules.length && !chunks.length && !Object.keys(errors).length) continue;

      const shard: DocsShard = {
        schemaVersion: index.schemaVersion,
        sdkVersion,
        platform,
        lastUpdated: index.lastUpdated,
        guides,
        apiModules,
        chunks,
        errorCodeIndex: errors,
      };
      const relativePath = `shards/${sdkVersion}/${platform}.json`;
      const fullPath = path.join(DATA_DIR, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const content = JSON.stringify(shard);
      fs.writeFileSync(fullPath, content);
      const errorCodeCount = Object.keys(errors).length;
      totalErrors += errorCodeCount;
      shards[shardKey(sdkVersion, platform)] = {
        path: relativePath,
        sdkVersion,
        platform,
        guideCount: guides.length,
        apiModuleCount: apiModules.length,
        chunkCount: chunks.length,
        errorCodeCount,
        sizeBytes: Buffer.byteLength(content),
      };
      console.log(`✅ ${sdkVersion}/${platform}: ${chunks.length} chunks, ${errorCodeCount} errors`);
    }
  }

  const manifest: DocsManifest = {
    schemaVersion: index.schemaVersion,
    lastUpdated: index.lastUpdated,
    defaultSdkVersion: index.defaultSdkVersion,
    sdkVersions: index.sdkVersions,
    platforms: index.platforms,
    shards,
    coverage: {},
    migrationGuides: index.guides.filter(guide => /migration|迁移/i.test(`${guide.path} ${guide.title}`)),
    stats: {
      totalGuides: index.guides.length,
      totalApiModules: index.apiModules.length,
      totalChunks: index.chunks.length,
      totalErrorCodes: totalErrors,
    },
  };
  const products = new Map<Platform, Set<Product>>();
  for (const chunk of index.chunks) {
    if (!products.has(chunk.platform)) products.set(chunk.platform, new Set());
    products.get(chunk.platform)!.add(chunk.product);
  }
  for (const guide of index.guides) {
    if (!products.has(guide.platform)) products.set(guide.platform, new Set());
    products.get(guide.platform)!.add(guide.product);
  }
  for (const [platform, covered] of products) manifest.coverage[platform] = [...covered].sort();
  const upstreamFile = path.join(DATA_DIR, 'upstream.json');
  if (fs.existsSync(upstreamFile)) {
    const upstream = JSON.parse(fs.readFileSync(upstreamFile, 'utf8')) as UpstreamDocs;
    manifest.upstreamCommit = upstream.commit;
    if (upstream.upstreamOnly) manifest.upstreamOnly = true;
  }
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  console.log(`📋 已生成 ${Object.keys(shards).length} 个版本/平台分片`);
}

main();
