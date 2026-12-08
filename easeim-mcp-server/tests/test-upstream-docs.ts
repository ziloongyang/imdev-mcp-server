import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DocSearch } from '../src/search/DocSearch.js';
import { docsDataDirectory, officialUrlFromSourcePath, type UpstreamDocs } from '../src/utils/docsDataset.js';
import type { DocsIndex } from '../src/types/index.js';
import type { GeneralDocsIndex } from '../src/search/GeneralDocSearch.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const root = docsDataDirectory();
const json = (name: string) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const upstream = json('upstream.json') as UpstreamDocs;
const manifest = json('manifest.json');
const index = json('index.json') as DocsIndex;
const general = json('general-index.json') as GeneralDocsIndex;
assert.equal(manifest.upstreamCommit, upstream.commit);
assert.equal(manifest.upstreamOnly, true);
assert.equal(upstream.upstreamOnly, true);
assert.ok(!Object.hasOwn(upstream, 'aliases'));

const routes = new Set([
  ...index.guides.map(doc => doc.path), ...index.apiModules.map(doc => doc.docPath),
  ...general.documents.map(doc => doc.docPath),
]);
assert.equal(routes.size, Object.keys(upstream.documents).length);
const lines = new Map<string, string[]>();
for (const [route, document] of Object.entries(upstream.documents)) {
  assert.ok(routes.has(route), route);
  const raw = fs.readFileSync(path.join(root, route));
  assert.equal(createHash('sha256').update(raw).digest('hex'), document.sha256, route);
  assert.equal(document.source, 'github', route);
  assert.ok(document.sourcePath.startsWith('docs/'), route);
  assert.equal(document.officialUrl, officialUrlFromSourcePath(document.sourcePath), route);
  const versioned = document.sourcePath.match(/^docs\/(?:callkit\/v|uikit\/chatuikit\/v)([45])\//);
  if (versioned) {
    assert.equal(document.sdkVersion, `${versioned[1]}.x`, route);
    assert.equal(document.productVersion, versioned[1], route);
  }
  lines.set(route, raw.toString('utf8').split('\n'));
  if (document.redirectTo) assert.ok(routes.has(document.redirectTo), route);
}
for (const chunk of [...index.chunks, ...general.chunks]) {
  assert.ok(!upstream.documents[chunk.docPath].redirectTo, chunk.docPath);
  assert.equal(lines.get(chunk.docPath)?.slice(chunk.startLine - 1, chunk.endLine).join('\n').trim(), chunk.content, chunk.id);
}
for (const shard of Object.values(manifest.shards) as Array<{ path: string; sizeBytes: number }>) {
  assert.equal(fs.statSync(path.join(root, shard.path)).size, shard.sizeBytes);
}

const docs = new DocSearch();
assert.equal(officialUrlFromSourcePath('docs/product/README.md'), 'https://doc.easemob.com/product/');
assert.equal(officialUrlFromSourcePath('docs/product/文档 1.md'), 'https://doc.easemob.com/product/%E6%96%87%E6%A1%A3%201.html');
assert.equal(officialUrlFromSourcePath('docs/../file.md'), undefined);
const oldPath = '4.x/chatsdk/android/push_display_attribute.md';
assert.equal(docs.isDocumentInScope(oldPath, 'android', '4.x'), false);
assert.equal(docs.readDoc(oldPath), null);
assert.equal(docs.getOfficialUrl(oldPath), undefined);
assert.ok(docs.readDoc('4.x/chatsdk/android/push/push_display_attribute.md'));
assert.ok(docs.isDocumentInScope('4.x/chatsdk/applet/error.md', 'applet', '4.x'));
assert.deepEqual(docs.getErrorReferences('applet', '4.x'), [{
  name: 'read_doc', arguments: { path: '4.x/chatsdk/web/error.md', platform: 'web', sdkVersion: '4.x' },
}]);
assert.ok(docs.getErrorReferences('flutter', '5.x').length);
assert.equal(docs.lookupError(508, 'applet', '4.x'), null);
assert.equal(docs.lookupError(0, 'android', '5.x')?.code, 0);
assert.equal(docs.lookupError(-4, 'web', '4.x')?.code, -4);
assert.equal(docs.lookupError(401, 'server-side', '4.x')?.name, 'HTTP_401');
assert.deepEqual(docs.getDocumentRedirect('5.x/chatsdk/android/group_overview.md')?.readTool,
  { name: 'read_general_doc', arguments: { path: 'product/product_group_overview.md' } });
assert.ok(docs.getMigrationGuides('5.x').some(guide => guide.platform === 'flutter'));
assert.ok(docs.getMigrationGuides('5.x').some(guide => guide.platform === 'rn'));
const hits = docs.searchApi('createTextSendMessage', { sdkVersion: '4.x', platform: 'android', layer: 'sdk' }, 5).results;
assert.ok(hits.length && hits.every(hit => hit.sdkVersion === '4.x' && hit.platform === 'android'));

if (routes.has('5.x/calluikit/android/quickstart.md')) {
  for (const sdkVersion of ['4.x', '5.x'] as const) {
    for (const [component, folder] of [['EaseCallUIKit', 'calluikit'], ['EaseChatUIKit', 'chatuikit']] as const) {
      const results = docs.searchApi('集成 快速开始', { sdkVersion, platform: 'android', component }, 5).results;
      assert.ok(results.length, `${sdkVersion}/${folder}`);
      assert.ok(results.every(doc => doc.docPath.startsWith(`${sdkVersion}/${folder}/android/`)));
    }
  }
  assert.equal(docs.getOfficialUrl('5.x/calluikit/android/quickstart.md'),
    'https://doc.easemob.com/callkit/v5/android/quickstart.html');
  assert.equal(docs.getOfficialUrl('4.x/calluikit/android/quickstart.md'),
    'https://doc.easemob.com/callkit/v4/android/quickstart.html');
  assert.equal(docs.getOfficialUrl('5.x/chatuikit/android/chatuikit_integrated.md'),
    'https://doc.easemob.com/uikit/chatuikit/v5/android/chatuikit_integrated.html');
}

process.env.EASEIM_TOOL_LOG = '0';
const { EaseIMServer } = await import('../src/server.js');
const server = new EaseIMServer();
const client = new Client({ name: 'upstream-doc-test', version: '1' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const redirect = await client.callTool({ name: 'read_doc', arguments: {
    path: '5.x/chatsdk/android/group_overview.md', platform: 'android', sdkVersion: '5.x',
  } });
  assert.ok(!redirect.isError);
  assert.deepEqual(redirect.structuredContent?.readTool,
    { name: 'read_general_doc', arguments: { path: 'product/product_group_overview.md' } });
  assert.equal(redirect.structuredContent?.officialUrl, 'https://doc.easemob.com/product/product_group_overview.html');
  const lookup = await client.callTool({ name: 'lookup_error', arguments: {
    platform: 'mini-program', sdkVersion: '4.x', code: 508,
  } });
  assert.ok(!lookup.isError);
  assert.deepEqual(lookup.structuredContent?.references, docs.getErrorReferences('applet', '4.x'));
  assert.equal(lookup.structuredContent?.officialUrl, 'https://doc.easemob.com/v4/web/error.html');

  const androidUrl = 'https://doc.easemob.com/document/android/message_send.html';
  const sdk = { platform: 'android', sdkVersion: '5.x' };
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as any;
  }
  const byPath = await call('get_doc_url', { path: '5.x/chatsdk/android/message_send.md' });
  assert.equal(byPath.results[0].officialUrl, androidUrl);
  assert.equal((await call(byPath.results[0].readTool.name, byPath.results[0].readTool.arguments)).officialUrl, androidUrl);
  assert.equal((await call('get_guide', { topic: 'quickstart', ...sdk })).path, '5.x/chatsdk/android/quickstart.md');
  const bySource = await call('get_doc_url', { path: 'docs/document/react-native/message_send.md' });
  assert.equal(bySource.results[0].officialUrl, 'https://doc.easemob.com/document/react-native/message_send.html');
  assert.deepEqual((await call('get_doc_url', { path: '4.x/calluikit/flutter/README.md' })).results, []);
  assert.deepEqual((await call('get_doc_url', { path: '../../package.json' })).results, []);
  const byTopic = await call('get_doc_url', { query: '发送消息', ...sdk, limit: 3 });
  assert.ok(byTopic.results.some((hit: { officialUrl: string }) => hit.officialUrl === androidUrl));
  assert.equal(new Set(byTopic.results.map((hit: { officialUrl: string }) => hit.officialUrl)).size, byTopic.results.length);
  const byRedirectTitle = await call('get_doc_url', { query: '群组概述', ...sdk, limit: 1 });
  assert.equal(byRedirectTitle.results[0].officialUrl, 'https://doc.easemob.com/product/product_group_overview.html');
  const api = await call('search_api', { query: '发送文本消息', ...sdk, layer: 'sdk', limit: 3 });
  assert.ok(api.results.some((hit: { officialUrl: string }) => hit.officialUrl === androidUrl));
  const assist = await call('smart_assist', { query: '如何发送文本消息', ...sdk });
  assert.ok(assist.documents.some((hit: { officialUrl: string }) => hit.officialUrl === androidUrl));
  const general = await call('search_general_docs', { query: '计费策略', module: 'product' });
  assert.ok(general.results.every((hit: { officialUrl: string }) => hit.officialUrl.startsWith('https://doc.easemob.com/product/')));
} finally {
  await client.close();
  await serverTransport.close();
}

console.log('✅ GitHub 文档通过原文、索引分片、作用域、当前路径、跳转、错误码和迁移验收');
