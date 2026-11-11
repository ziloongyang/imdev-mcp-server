import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DocSearch } from '../src/search/DocSearch.js';
import { extractDocumentName } from '../src/utils/DocumentCitation.js';

process.env.EASEIM_TOOL_LOG = '0';
const { EaseIMServer } = await import('../src/server.js');
const server = new EaseIMServer();
const client = new Client({ name: 'document-citation-test', version: '1' });
const [ct, st] = InMemoryTransport.createLinkedPair();
const docs = new DocSearch();
async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>).map(item => item.text).join('\n');
  assert.ok(!result.isError && !text.startsWith('错误:'), text);
  return { text, data: result.structuredContent as any };
}

assert.equal(extractDocumentName('没有一级标题'), undefined, '缺标题时不应编造名称或用路径替代');
try {
  await server.connect(st);
  await client.connect(ct);
  const scope = { platform: 'ios', sdkVersion: '4.x' };
  const search = await call('search_api', { query: '快速开始', ...scope, layer: 'sdk' });
  assert.ok(search.data.results.length);
  assert.match(search.text, /【来源：文档工具查询】/);
  for (const doc of search.data.results) {
    assert.equal(doc.document_name, doc.moduleName);
    assert.ok(search.text.includes(`document_name：${doc.document_name}`));
    assert.ok(!search.text.includes(doc.docPath), '模块、来源、证据不能混入文件路径');
    const read = await call(doc.readTool.name, doc.readTool.arguments);
    assert.equal(read.data.document_name, doc.document_name);
    assert.ok(read.text.endsWith(docs.readDoc(doc.docPath)!), '完整原文与技术代码保持不变');
  }
  const partial = await call('read_doc', {
    path: '4.x/chatsdk/ios/quickstart.md', ...scope, startLine: 11, endLine: 18,
  });
  assert.equal(partial.data.document_name, '环信即时通讯 IM iOS 快速开始', '部分读取也应返回完整文档标题');
  assert.ok(partial.text.endsWith(docs.readDoc(partial.data.path, 11, 18)!));
  const guide = await call('get_guide', { topic: 'quickstart', ...scope });
  assert.ok(guide.data.document_name);
  assert.ok(docs.readDoc(guide.data.path)!.startsWith(`# ${guide.data.document_name}\n`));
  assert.ok(guide.text.includes(`document_name：${guide.data.document_name}`));
  const error = await call('lookup_error', { code: 508, ...scope });
  assert.doesNotMatch(error.text, /data\/docs\/index\.json/);
  assert.match(error.text, /错误码 508/);
  const diagnosis = await call('diagnose', { symptom: '消息发送失败', ...scope });
  assert.doesNotMatch(diagnosis.text, /data\/docs\/index\.json/);
} finally {
  await client.close();
  await st.close();
}
console.log('✅ 文档引用名称、路径隔离、搜索后读取与部分原文读取测试通过');
