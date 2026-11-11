import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DocSearch } from '../src/search/DocSearch.js';
import { MigrationAssist } from '../src/assist/MigrationAssist.js';
import { IntentClassifier, UserIntent } from '../src/intelligence/IntentClassifier.js';
import { detectMigrationVersions, isMigrationQuery } from '../src/utils/migration.js';
import { docsDataDirectory } from '../src/utils/docsDataset.js';

const expected = { fromVersion: '4.x', toVersion: '5.x' };
for (const query of ['4.x 如何升级到 5.x', '从v4迁移到v5', 'SDK4 升级到 SDK5', 'migrate from 4.20.0 to 5.0.0', '4 → 5', '升级到 5.x，目前 4.x']) {
  assert.deepEqual(detectMigrationVersions(query), expected, query);
}
assert.deepEqual(detectMigrationVersions('5.x 迁移回 4.x'), { fromVersion: '5.x', toVersion: '4.x' });
assert.deepEqual(detectMigrationVersions('从 3.x 升级到 5.x'), { fromVersion: '3.x', toVersion: '5.x' });
assert.deepEqual(detectMigrationVersions('如何升级到5.x'), { toVersion: '5.x' });
assert.deepEqual(detectMigrationVersions('4.x如何升级'), { fromVersion: '4.x' });
assert.deepEqual(detectMigrationVersions('4.x和5.x的迁移区别'), {});
assert.deepEqual(detectMigrationVersions('3.x升级到4.x再升级到5.x'), {});
assert.equal(isMigrationQuery('如何升级套餐'), false);
assert.equal(isMigrationQuery('聊天记录迁移怎么实现'), false);
assert.equal(new IntentClassifier().classify('4.x 如何升级到 5.x').intent, UserIntent.MIGRATE_SDK);

const docs = new DocSearch();
const synced = existsSync(path.join(docsDataDirectory(), 'upstream.json'));
const migrationPlatforms = synced ? ['android', 'flutter', 'ios', 'rn', 'web'] : ['android', 'ios', 'web'];
const assist = new MigrationAssist(docs);
const all = assist.handle('im 4.x如何升级到5.x版本，需要做哪些迁移', 'all')!;
assert.equal(all.structuredContent.status, 'ok');
assert.deepEqual(all.structuredContent.guides.map(guide => guide.platform), migrationPlatforms);
assert.equal(all.structuredContent.resolved.toVersion, '5.x');
for (const guide of all.structuredContent.guides) {
  assert.ok(docs.readDoc(guide.path)?.includes(guide.excerpt));
  assert.equal(guide.readTool.arguments.sdkVersion, '5.x');
  assert.equal(guide.readTool.arguments.platform, guide.platform);
  assert.ok(guide.sections.length);
  assert.equal(guide.document_name, guide.title);
  assert.ok(all.content[0].text.includes(`document_name：${guide.title}`));
  assert.ok(!all.content[0].text.includes(guide.path), '迁移指南来源不能拼接路径');
}
assert.match(all.content[0].text, synced ? /数据同步机制调整/ : /AndroidX/);
assert.match(all.content[0].text, /ChatManager/);
assert.equal(assist.handle('Android', 'all')!.structuredContent.guides.length, 1);
assert.equal(assist.handle('Android', 'isolated'), null);
assert.equal(new MigrationAssist(docs).handle('Android', 'all'), null);
assert.deepEqual(assist.handle('4.x升级到5.x', 'all')!.structuredContent.guides.map(g => g.platform), migrationPlatforms, '新迁移问题不沿用旧平台');
assert.equal(assist.handle('Android 4.x升级到5.x', 'one')!.structuredContent.guides.length, 1);
assert.equal(assist.handle('4.x升级到5.x', 'one', 'ios')!.structuredContent.guides[0].platform, 'ios');
assert.equal(assist.handle('Android 4.x升级到5.x', 'conflict', 'ios')!.structuredContent.status, 'needs_clarification');
assert.equal(assist.handle('Android 和 Web 4.x升级到5.x', 'multiple')!.structuredContent.guides.length, 2);
assert.equal(assist.handle('Flutter 4.x升级到5.x', 'flutter')!.structuredContent.status, synced ? 'ok' : 'no_documents');
assert.equal(assist.handle('鸿蒙4.x升级到5.x', 'harmony')!.structuredContent.guides.length, 0);
assert.equal(assist.handle('鸿蒙1.x升级到5.x', 'harmony1')!.structuredContent.guides.length, synced ? 1 : 0);
assert.equal(assist.handle('5.x升级到4.x', 'reverse')!.structuredContent.guides.length, 0);
assert.equal(assist.handle('3.x升级到5.x', 'source')!.structuredContent.guides.length, 0);
assert.equal(assist.handle('4.x升级到6.x', 'target')!.structuredContent.guides.length, 0);
assert.equal(assist.handle('UIKit 4.x升级到5.x', 'product')!.structuredContent.guides.length, 0);
assert.deepEqual(assist.handle('如何升级', 'slots')!.structuredContent.missing, ['fromVersion', 'toVersion']);
assert.deepEqual(assist.handle('从4.x到5.x', 'slots')!.structuredContent.resolved.fromVersion, '4.x');
assert.deepEqual(assist.handle('如何升级到5.x', 'source-slot')!.structuredContent.missing, ['fromVersion']);
assert.equal(assist.handle('4.x', 'source-slot')!.structuredContent.status, 'ok');
assert.equal(assist.handle('如何发送消息', 'source-slot'), null);
assert.equal(assist.handle('Android', 'source-slot'), null, '换话题后不恢复迁移上下文');

// Real tool entry: schema validation and global platform gate must not intercept discovery.
process.env.EASEIM_TOOL_LOG = '0';
const { EaseIMServer } = await import('../src/server.js');
const server = new EaseIMServer();
const client = new Client({ name: 'migration-test', version: '1' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.find(tool => tool.name === 'smart_assist')!.inputSchema.required, ['query']);
  const result = await client.callTool({ name: 'smart_assist', arguments: { query: '4.x 如何升级到 5.x', session_id: 'mcp' } });
  assert.ok(!result.isError);
  assert.equal((result.structuredContent as any).guides.length, migrationPlatforms.length);
  assert.equal((result.structuredContent as any).resolved.toVersion, '5.x');
  const next = await client.callTool({ name: 'smart_assist', arguments: { query: 'Android', session_id: 'mcp' } });
  assert.deepEqual((next.structuredContent as any).guides.map((g: any) => g.platform), ['android']);
  const readTool = (next.structuredContent as any).guides[0].readTool;
  const read = await client.callTool(readTool);
  assert.ok(!read.isError);
  assert.match((read.content as Array<{ text: string }>)[0].text, /迁移指南/);
  const basic = await client.callTool({ name: 'smart_assist', arguments: { query: '如何发送消息' } });
  assert.ok(!basic.isError);
  assert.match((basic.content as Array<{ text: string }>)[0].text, /平台/);
  const strict = await client.callTool({ name: 'search_api', arguments: { query: '发送消息', sdkVersion: '5.x' } });
  assert.match((strict.content as Array<{ text: string }>)[0].text, /缺少必填参数: platform/, '底层工具仍要求平台');
} finally {
  await client.close();
  await serverTransport.close();
}
console.log('✅ 迁移版本方向、跨平台指南汇总、范围隔离、追问续接及 MCP 入口测试通过');
