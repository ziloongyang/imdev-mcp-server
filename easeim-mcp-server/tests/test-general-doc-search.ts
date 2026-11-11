import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GeneralDocSearch, GENERAL_DOC_MODULES, type GeneralDocsIndex } from '../src/search/GeneralDocSearch.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { docsDataDirectory, type UpstreamDocs } from '../src/utils/docsDataset.js';

const docsRoot = docsDataDirectory();
const data = JSON.parse(fs.readFileSync(path.join(docsRoot, 'general-index.json'), 'utf8')) as GeneralDocsIndex;
const upstream = JSON.parse(fs.readFileSync(path.join(docsRoot, 'upstream.json'), 'utf8')) as UpstreamDocs;
const expected = Object.keys(upstream.documents).filter(doc => GENERAL_DOC_MODULES.some(module => doc.startsWith(module + '/')));
assert.deepEqual(data.documents.map(doc => doc.docPath).sort(), expected.sort());
assert.equal(new Set(data.documents.map(doc => doc.docPath)).size, expected.length);
assert.equal(new Set(data.chunks.map(chunk => chunk.id)).size, data.chunks.length);
assert.ok(data.chunks.every(chunk => !('sdkVersion' in chunk) && !('platform' in chunk)), '不能伪造适用版本或平台');

const search = new GeneralDocSearch();
for (const [query, module] of [['语音转文字', 'value-added'], ['计费', 'product']] as const) {
  const results = search.search(query, module);
  assert.ok(results.length > 0);
  assert.ok(results.every(item => item.module === module && item.docPath.startsWith(`${module}/`)));
  for (const result of results) {
    assert.equal(search.read(result.docPath, result.startLine, result.endLine).trim(), result.excerpt);
  }
}
assert.match(search.read('value-added/stt/voice_to_text_android.md'), /4\.21\.0/);
assert.throws(() => search.read('../package.json'));
assert.throws(() => search.read('5.x/chatsdk/android/message_send.md'));
assert.throws(() => search.read('value-added/stt/voice_to_text_android.md', 0));
assert.throws(() => search.search('计费', undefined, NaN));
assert.throws(() => search.search(' '));

// 通过真实 MCP 请求验证：新增工具不能被全局平台/版本检查拦截。
process.env.EASEIM_TOOL_LOG = '0';
const { EaseIMServer } = await import('../src/server.js');
const server = new EaseIMServer();
const client = new Client({ name: 'general-doc-test', version: '1.0.0' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const listed = await client.listTools();
  for (const name of ['search_general_docs', 'read_general_doc']) {
    const tool = listed.tools.find(tool => tool.name === name);
    assert.ok(tool);
    assert.ok(!tool.inputSchema.required?.includes('sdkVersion'));
    assert.ok(!tool.inputSchema.required?.includes('platform'));
  }
  const result = await client.callTool({ name: 'search_general_docs', arguments: { query: '语音转文字', module: 'value-added' } });
  const text = (result.content as Array<{ type: string; text: string }>)[0].text;
  const payload = result.structuredContent as any;
  assert.ok(payload.results.length > 0);
  const displayed = JSON.parse(text);
  assert.ok(displayed.results.every((doc: any) => doc.document_name && !doc.docPath && !doc.readTool));
  const read = await client.callTool(payload.results[0].readTool);
  assert.match((read.content as Array<{ text: string }>)[0].text, /语音转文字/);
  assert.ok(!(read.content as Array<{ text: string }>)[0].text.includes(`文档：${payload.results[0].docPath}`));
} finally {
  await client.close();
  await serverTransport.close();
}
console.log(`✅ 产品与增值服务文档测试通过：${expected.length} 篇，包含 MCP 调用验证`);
