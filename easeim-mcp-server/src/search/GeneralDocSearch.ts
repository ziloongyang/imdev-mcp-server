/** 产品介绍和增值服务文档：不推断未声明的 SDK 版本或适用平台。 */
import fs from 'node:fs';
import path from 'node:path';
import { InvertedIndex } from './InvertedIndex.js';
import { docsDataDirectory } from '../utils/docsDataset.js';

export const GENERAL_DOC_MODULES = ['product', 'value-added'] as const;
export type GeneralDocModule = typeof GENERAL_DOC_MODULES[number];

export interface GeneralDoc {
  docPath: string;
  module: GeneralDocModule;
  title: string;
  description: string;
}

export interface GeneralDocChunk extends GeneralDoc {
  id: string;
  content: string;
  sectionTitle: string;
  startLine: number;
  endLine: number;
}

export interface GeneralDocsIndex {
  schemaVersion: string;
  lastUpdated: string;
  documents: GeneralDoc[];
  chunks: GeneralDocChunk[];
}

// 产品/增值服务索引在同一进程内仅加载一次，查询过滤条件与结果不进入缓存。
const processGeneralCache: { data?: GeneralDocsIndex; index?: InvertedIndex; loads: number; builds: number } = {
  loads: 0, builds: 0,
};

export class GeneralDocSearch {
  private readonly docsDir = docsDataDirectory();
  private readonly cache = processGeneralCache;

  private load(): GeneralDocsIndex {
    if (!this.cache.data) {
      this.cache.data = JSON.parse(fs.readFileSync(path.join(this.docsDir, 'general-index.json'), 'utf8')) as GeneralDocsIndex;
      this.cache.loads += 1;
    }
    return this.cache.data;
  }

  search(query: string, module?: GeneralDocModule, limit = 5) {
    if (!query.trim()) throw new Error('query 不能为空');
    if (module && !GENERAL_DOC_MODULES.includes(module)) throw new Error('未知文档模块');
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit 必须为 1 至 20 的整数');
    if (!this.cache.index) {
      const data = this.load();
      const index = new InvertedIndex();
      index.build(data.chunks.map(chunk => ({
        id: chunk.id,
        fields: { title: chunk.title, name: chunk.sectionTitle, keywords: chunk.docPath, content: chunk.content },
        metadata: chunk,
      })));
      this.cache.index = index;
      this.cache.builds += 1;
    }
    return this.cache.index.search(query, limit, meta => !module || meta?.module === module).map(result => {
      const chunk = result.metadata as GeneralDocChunk;
      return {
        module: chunk.module, title: chunk.title, sectionTitle: chunk.sectionTitle,
        docPath: chunk.docPath, startLine: chunk.startLine, endLine: chunk.endLine,
        excerpt: chunk.content, score: result.score,
      };
    });
  }

  getCacheStats() {
    return {
      scope: 'process' as const, loaded: !!this.cache.data, indexed: !!this.cache.index,
      loads: this.cache.loads, builds: this.cache.builds,
    };
  }

  read(docPath: string, startLine?: number, endLine?: number): string {
    const doc = this.load().documents.find(item => item.docPath === docPath);
    if (!doc) throw new Error('路径不属于产品介绍或增值服务索引，请使用 search_general_docs 返回的路径');
    const root = fs.realpathSync(this.docsDir);
    const fullPath = fs.realpathSync(path.resolve(root, docPath));
    if (!fullPath.startsWith(`${root}${path.sep}`)) throw new Error('非法文档路径');
    for (const line of [startLine, endLine]) {
      if (line !== undefined && (!Number.isInteger(line) || line < 1)) throw new Error('行号必须为正整数');
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    if (startLine === undefined && endLine === undefined) return content;
    const lines = content.split('\n');
    const start = startLine ?? 1;
    const end = Math.min(endLine ?? lines.length, lines.length);
    if (start > end) throw new Error('行范围无效');
    return lines.slice(start - 1, end).join('\n');
  }
}
