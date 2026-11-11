import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Platform, Product, SdkVersion } from '../types/index.js';

export interface DocumentRoute {
  title?: string;
  platform?: Platform;
  sdkVersion?: SdkVersion;
  product?: Product;
  redirectTo?: string;
  redirectFragment?: string;
  references?: string[];
  navigation?: boolean;
}

export interface DocumentOrigin extends DocumentRoute {
  sourcePath: string;
  source: 'github' | 'local';
  sha256: string;
  officialUrl?: string;
  productVersion?: string;
}

export interface UpstreamDocs {
  repository: string;
  commit: string;
  upstreamOnly: true;
  documents: Record<string, DocumentOrigin>;
}

const officialDocsOrigin = 'https://doc.easemob.com';

/** VuePress publishes Markdown pages as HTML and directory README files at the directory URL. */
export function officialUrlFromSourcePath(sourcePath: string): string | undefined {
  if (!sourcePath.startsWith('docs/') || !/\.md$/i.test(sourcePath)) return;
  const segments = sourcePath.slice('docs/'.length).split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) return;
  const filename = segments.pop()!;
  segments.push(/^readme\.md$/i.test(filename) ? '' : filename.replace(/\.md$/i, '.html'));
  return officialDocsOrigin + '/' + segments.map(encodeURIComponent).join('/');
}

export function officialUrlForOrigin(origin: DocumentOrigin, fragment?: string): string | undefined {
  if (origin.source !== 'github') return;
  const url = origin.officialUrl || officialUrlFromSourcePath(origin.sourcePath);
  if (!url) return;
  return fragment ? url + '#' + encodeURIComponent(decodeFragment(fragment)) : url;
}

function decodeFragment(fragment: string) {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

export function docsDataDirectory(): string {
  return path.resolve(process.env.EASEIM_DOCS_DIR || fileURLToPath(new URL('../../data/docs/', import.meta.url)));
}
