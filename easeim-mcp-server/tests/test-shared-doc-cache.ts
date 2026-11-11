import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DocSearch } from '../src/search/DocSearch.js';
import { GeneralDocSearch } from '../src/search/GeneralDocSearch.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ContextManager } from '../src/intelligence/ContextManager.js';

delete process.env.DOC_SHARD_CACHE_SIZE;
process.env.EASEIM_TOOL_LOG = '0';
const first = new DocSearch();
const second = new DocSearch();
assert.equal(first.getCacheStats().maxSize, 16);
assert.equal(first.getCacheStats().cacheSize, 0, '启动时不预加载文档分片');
const query = { platform: 'android', sdkVersion: '4.x' } as const;
const initial = first.searchApi('发送文本消息', query, 5);
assert.ok(initial.results.length);
const loads = first.getCacheStats().loads;
assert.deepEqual(second.searchApi('发送文本消息', query, 5).results, initial.results);
assert.equal(second.getCacheStats().loads, loads, '第二个实例不得重复构建相同分片');
assert.ok(second.getCacheStats().hits > 0);
const fiveX = second.searchApi('发送文本消息', { ...query, sdkVersion: '5.x' }, 5);
assert.ok(fiveX.results.length);
assert.ok(fiveX.results.every(item => item.sdkVersion === '5.x' && item.platform === 'android'));
assert.equal(first.getCacheStats().cacheSize, 2);
assert.equal(second.isDocumentInScope(initial.results[0].docPath, 'android', '5.x'), false);

const error = first.lookupError(508, 'android', '4.x');
assert.ok(error);
const originalName = error.name;
error.name = 'changed by caller';
error.solutions.push('caller-only text');
assert.equal(second.lookupError(508, 'android', '4.x')?.name, originalName);
assert.ok(!second.lookupError(508, 'android', '4.x')?.solutions.includes('caller-only text'));
first.getAvailableSdkVersions().pop();
assert.ok(second.getAvailableSdkVersions().includes('5.x'));

const generalFirst = new GeneralDocSearch();
const generalSecond = new GeneralDocSearch();
assert.equal(generalFirst.getCacheStats().loaded, false);
generalFirst.search('语音转文字', 'value-added');
generalSecond.search('计费', 'product');
assert.deepEqual(generalSecond.getCacheStats(), { scope: 'process', loaded: true, indexed: true, loads: 1, builds: 1 });

// 真实的两个 MCP Server 分别连接客户端，关闭其中一个不会清空共享缓存。
const { EaseIMServer } = await import('../src/server.js');
const servers = [new EaseIMServer(), new EaseIMServer()];
const clients = [new Client({ name: 'shared-a', version: '1' }), new Client({ name: 'shared-b', version: '1' })];
const transports = [InMemoryTransport.createLinkedPair(), InMemoryTransport.createLinkedPair()];
const contexts = servers.map(server => (server as unknown as { contextManager: ContextManager }).contextManager);
assert.notEqual(contexts[0], contexts[1], '会话历史不得随文档缓存一起共享');
contexts[0].getSession('same-session-id').currentTopic = 'only-in-client-a';
assert.equal(contexts[1].getSession('same-session-id').currentTopic, null);
try {
  for (let i = 0; i < 2; i++) {
    await servers[i].connect(transports[i][1]);
    await clients[i].connect(transports[i][0]);
  }
  const request = { name: 'search_api', arguments: { query: '发送文本消息', ...query, layer: 'sdk' } };
  const before = first.getCacheStats().loads;
  const results = await Promise.all(clients.map(client => client.callTool(request)));
  for (const result of results) {
    const payload = result.structuredContent as { results: Array<{ docPath: string }> };
    assert.ok(payload.results.some(hit => hit.docPath.startsWith('4.x/chatsdk/android/')));
  }
  assert.equal(first.getCacheStats().loads, before);
  await Promise.all(clients.map(client => client.callTool({ name: 'search_general_docs', arguments: { query: '语音转文字' } })));
  assert.equal(generalFirst.getCacheStats().builds, 1);
  await clients[0].close();
  await clients[1].callTool(request);
  assert.equal(first.getCacheStats().loads, before, '关闭其他会话不能销毁进程缓存');
} finally {
  await Promise.all(clients.map(client => client.close()));
  await Promise.all(transports.map(pair => pair[1].close()));
}

// 在独立进程测试配置与 LRU，避免改变主测试进程的共享状态。
const cwd = fileURLToPath(new URL('../', import.meta.url));
const lru = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import {DocSearch} from './src/search/DocSearch.ts';
  const a=new DocSearch(), b=new DocSearch();
  assert.equal(a.getCacheStats().maxSize, 2);
  const read=(s,p)=>s.lookupError(0,p,'4.x');
  read(a,'android');read(b,'ios');read(a,'android');read(b,'web');
  assert.deepEqual(a.getCacheStats().cachedShards.sort(), ['4.x:android','4.x:web']);
  const before=a.getCacheStats().loads;
  read(a,'ios');assert.equal(a.getCacheStats().loads,before+1);
  a.clearCache();assert.equal(b.getCacheStats().cacheSize,0);
`], { cwd, env: { ...process.env, DOC_SHARD_CACHE_SIZE: '2' }, encoding: 'utf8' });
assert.equal(lru.status, 0, lru.stderr);
for (const value of ['0', '65', 'abc', '1.5', '']) {
  const bad = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import {DocSearch} from './src/search/DocSearch.ts'; new DocSearch();
  `], { cwd, env: { ...process.env, DOC_SHARD_CACHE_SIZE: value }, encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /DOC_SHARD_CACHE_SIZE/);
}
console.log('✅ 进程共享文档缓存：跨实例/MCP 会话复用、版本隔离、返回值隔离、全局 LRU、容量配置测试通过');
