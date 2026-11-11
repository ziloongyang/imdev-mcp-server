import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { QueryScopeResolver } from '../src/assist/QueryScopeResolver.js';
import { DocSearch } from '../src/search/DocSearch.js';

const resolver = new QueryScopeResolver();
assert.deepEqual(resolver.resolve('如何发送消息', 'default').scope, {
  platform: 'ios', sdkVersion: '4.x', platformSource: 'default', versionSource: 'default',
});
assert.equal(resolver.resolve('Android 如何发送消息', 'android').scope?.sdkVersion, '4.x');
assert.equal(resolver.resolve('安卓如何发送消息', 'zh').scope?.platform, 'android');
assert.equal(resolver.resolve('SDK 5.1 如何登录', 'version').scope?.platform, 'ios');
assert.equal(resolver.resolve('如何发送消息', 'aliases', 'harmonyos', 'v4').scope?.platform, 'harmony');
assert.ok(resolver.resolve('Android 发送消息', 'conflict', 'ios').problem);
assert.ok(resolver.resolve('5.x 发送消息', 'conflict', undefined, '4.x').problem);
assert.ok(resolver.resolve('4.x 和 5.x 如何发送消息', 'multi').problem);
resolver.resolve('Android SDK5 如何发送消息', 'session');
assert.deepEqual(resolver.resolve('如何登录', 'session').scope, {
  platform: 'android', sdkVersion: '5.x', platformSource: 'session', versionSource: 'session',
});
assert.equal(resolver.resolve('iOS 如何登录', 'session').scope?.sdkVersion, '4.x');
assert.equal(resolver.resolve('如何登录', 'isolated').scope?.platform, 'ios');
assert.equal(resolver.resolve('如何登录', 'default').scope?.versionSource, 'default', '默认值不得伪装成用户确认值');
resolver.resolve('5.x 如何登录', 'version-only');
assert.equal(resolver.resolve('Android 如何登录', 'version-only').scope?.sdkVersion, '4.x');

process.env.EASEIM_TOOL_LOG = '0';
const { EaseIMServer } = await import('../src/server.js');
const docs = new DocSearch();
const server = new EaseIMServer();
const client = new Client({ name: 'assist-defaults-test', version: '1' });
const [ct, st] = InMemoryTransport.createLinkedPair();
let counter = 0;
async function call(query: string, extra: Record<string, string> = {}) {
  const result = await client.callTool({ name: 'smart_assist', arguments: { query, session_id: `case-${counter++}`, ...extra } });
  const text = (result.content as Array<{ text: string }>).map(item => item.text).join('\n');
  assert.ok(!result.isError, text);
  assert.ok(!text.startsWith('错误:'), text);
  return { text, data: result.structuredContent as any };
}
try {
  await server.connect(st);
  await client.connect(ct);
  for (const [query, platform, sdkVersion] of [
    ['如何发送消息', 'ios', '4.x'],
    ['Android 如何发送消息？', 'android', '4.x'],
    ['5.x 如何发送消息', 'ios', '5.x'],
    ['Android 5.x 如何发送消息', 'android', '5.x'],
    ['如何登录', 'ios', '4.x'],
    ['iOS 如何集成 SDK', 'ios', '4.x'],
    ['如何创建群组', 'ios', '4.x'],
    ['Web 如何发送消息', 'web', '4.x'],
  ]) {
    const { text, data } = await call(query);
    assert.equal(data.queryScope.platform, platform, query);
    assert.equal(data.queryScope.sdkVersion, sdkVersion, query);
    assert.equal(data.status, 'ok', query);
    assert.ok(data.documents.length, query);
    assert.doesNotMatch(text, /模板匹配|需要 SDK 版本|需要目标平台/);
    for (const doc of data.documents) {
      assert.equal(doc.platform, platform);
      assert.equal(doc.sdkVersion, sdkVersion);
      assert.equal(docs.readDoc(doc.path, doc.startLine, doc.endLine), doc.excerpt);
      assert.equal(doc.readTool.arguments.platform, platform);
      assert.equal(doc.readTool.arguments.sdkVersion, sdkVersion);
      assert.ok(doc.document_name);
      assert.ok(text.includes(`document_name：${doc.document_name}`));
      assert.ok(!text.includes(doc.path), '文档定位路径只保留在结构化结果中');
    }
  }
  const implicit = await call('如何发送消息');
  assert.match(implicit.text, /默认兜底/);
  assert.ok(implicit.data.documents.some((doc: { path: string }) => /message_send\.md$/.test(doc.path)));
  const explicit = await call('如何发送消息', { platform: 'android', sdkVersion: '5.x' });
  assert.doesNotMatch(explicit.text, /默认兜底/);
  assert.equal(explicit.data.queryScope.platformSource, 'argument');
  for (const query of ['错误码508怎么解决', '修改气泡颜色']) {
    const result = await call(query);
    assert.equal(result.data.queryScope.platform, 'ios');
    assert.equal(result.data.queryScope.sdkVersion, '4.x');
    assert.match(result.text, /默认兜底/);
    assert.doesNotMatch(result.text, /需要 SDK 版本|需要目标平台/);
  }
  for (const query of ['Linux 5.x 如何发送消息', 'Android 6.x 如何发送消息']) {
    const result = await call(query);
    assert.equal(result.data.status, 'no_documents');
    assert.doesNotMatch(result.text, /默认兜底/);
  }
  const ui5 = await call('5.x 如何修改气泡颜色');
  assert.doesNotMatch(ui5.text, /import EaseChatUIKit|模板匹配/);
  const conflict = await call('Android 发送消息', { platform: 'ios' });
  assert.match(conflict.text, /冲突/);
  assert.ok(!conflict.data?.queryScope);
  await call('Android SDK5 如何发送消息', { session_id: 'persisted' });
  const follow = await call('如何登录', { session_id: 'persisted' });
  assert.equal(follow.data.queryScope.platform, 'android');
  assert.equal(follow.data.queryScope.sdkVersion, '5.x');
  assert.match(follow.text, /沿用会话/);
  const migration = await call('4.x 如何升级到5.x');
  assert.ok(migration.data.guides.some((guide: { platform: string }) => guide.platform === 'android'));
  assert.ok(!migration.data.queryScope);
  const missing = await call('如何升级');
  assert.equal(missing.data.status, 'needs_clarification');
  assert.ok(!missing.data.queryScope);
} finally {
  await client.close();
  await st.close();
}
console.log('✅ 普通咨询默认范围、显式优先、会话隔离、文档证据、缺失资料及迁移例外测试通过');
