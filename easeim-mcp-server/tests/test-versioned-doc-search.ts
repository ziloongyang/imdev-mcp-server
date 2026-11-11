import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DocSearch } from '../src/search/DocSearch.js';
import { TOOLS } from '../src/tools/index.js';
import { detectSdkVersion, normalizeSdkVersion } from '../src/utils/sdkVersion.js';
import { PLATFORM_INPUT_VALUES } from '../src/utils/platform.js';
import type { DocsIndex, Platform } from '../src/types/index.js';
import { docsDataDirectory, type UpstreamDocs } from '../src/utils/docsDataset.js';

const docsRoot = docsDataDirectory();
const index = JSON.parse(fs.readFileSync(path.join(docsRoot, 'index.json'), 'utf8')) as DocsIndex;
const indexedPaths = [...index.guides.map(doc => doc.path), ...index.apiModules.map(doc => doc.docPath)];
assert.equal(new Set(indexedPaths).size, indexedPaths.length, '产品间同名文件不能相互覆盖');
const upstream = JSON.parse(fs.readFileSync(path.join(docsRoot, 'upstream.json'), 'utf8')) as UpstreamDocs;
const expectedPaths = Object.entries(upstream.documents).filter(([, origin]) => origin.sdkVersion).map(([docPath]) => docPath);
assert.deepEqual(indexedPaths.sort(), expectedPaths.sort());

const search = new DocSearch();
const result = search.searchApi('createTextSendMessage', {
  platform: 'android',
  sdkVersion: '4.x',
  layer: 'sdk',
}, 5);

assert.ok(result.results.length > 0, '正文中的 API 符号应该能够被召回');
assert.ok(result.results.every(item => item.platform === 'android'));
assert.ok(result.results.every(item => item.sdkVersion === '4.x'));
assert.ok(result.results.every(item => item.layer === 'sdk'));
assert.ok(result.results.some(item => item.startLine && item.endLine), '结果应包含正文行号');

const wrongComponent = search.searchApi('发送消息', {
  platform: 'android',
  sdkVersion: '4.x',
  component: 'EaseChatUIKit',
}, 5);
assert.ok(wrongComponent.results.every(item => item.component === 'EaseChatUIKit'), '组件过滤不能返回 SDK 文档');

const uiGuide = search.searchGuide('Appearance', {
  platform: 'ios',
  sdkVersion: '4.x',
  layer: 'uikit',
  component: 'EaseChatUIKit',
}, 3);
assert.ok(uiGuide.results.length > 0, '应召回指定 UIKit 组件指南');
assert.ok(uiGuide.results.every(item => item.path.startsWith('4.x/chatuikit/ios/')));

const callGuide = search.searchGuide('快速开始', {
  platform: 'android', sdkVersion: '4.x', component: 'EaseCallUIKit',
}, 5);
assert.ok(callGuide.results.length > 0);
assert.ok(callGuide.results.every(item => item.path.startsWith('4.x/calluikit/android/')));
assert.ok(search.getGuidePath('quickstart', 'android', '5.x')?.startsWith('5.x/chatsdk/android/'));

for (const platform of ['uniapp', 'electron', 'linux', 'server-side', 'harmony', 'rn'] as Platform[]) {
  assert.ok(PLATFORM_INPUT_VALUES.some(value => value === platform));
  const doc = index.guides.find(item => item.platform === platform && item.sdkVersion === '4.x');
  assert.ok(doc, `新增平台必须有可读文档: ${platform}`);
  assert.ok(search.isDocumentInScope(doc.path, platform, '4.x'));
  assert.ok(!search.isDocumentInScope(doc.path, platform, '5.x'));
  const matches = search.searchApi(doc.title, { platform, sdkVersion: '4.x' }, 5).results;
  assert.ok(matches.length > 0, `新增平台必须能够全文检索: ${platform}`);
  assert.ok(matches.every(item => item.platform === platform && item.sdkVersion === '4.x'));
}

const fiveXResult = search.searchApi('发送文本消息', {
  platform: 'android',
  sdkVersion: '5.x',
}, 5);
assert.ok(search.getAvailableSdkVersions().includes('5.x'), '索引应包含 5.x 文档');
assert.ok(fiveXResult.results.length > 0, '应该能够召回已迁入的 5.x Android 文档');
assert.ok(fiveXResult.results.every(item => item.sdkVersion === '5.x'));
assert.ok(fiveXResult.results.every(item => item.platform === 'android'));
assert.ok(fiveXResult.results.every(item => item.docPath.startsWith('5.x/chatsdk/android/')));

const error = search.lookupError(508, 'android', '4.x');
assert.equal(error?.platform, 'android');
assert.equal(error?.sdkVersion, '4.x');
assert.equal(search.lookupError(0, 'android', '5.x')?.code, 0, '空解决方法列不能导致错误码丢失');
assert.equal(search.lookupError(-4, 'web', '4.x')?.code, -4, '三列表格和负错误码应被解析');
assert.equal(search.lookupError(401, 'server-side', '4.x')?.name, 'HTTP_401');
assert.equal(search.lookupError(508, 'flutter', '4.x'), null, '链接型错误码文档不能借用其他平台数值');
assert.ok(search.isDocumentInScope('5.x/chatsdk/android/error.md', 'android', '5.x'));

const first = result.results[0];
assert.equal(search.isDocumentInScope(first.docPath, 'android', '4.x'), true);
assert.equal(search.isDocumentInScope(first.docPath, 'ios', '4.x'), false);
assert.equal(search.readDoc('../../package.json'), null, '不允许读取 data/docs 之外的文件');
assert.ok(search.readDoc(first.docPath, first.startLine, first.endLine));

assert.equal(normalizeSdkVersion('v4'), '4.x');
assert.equal(normalizeSdkVersion('5'), '5.x');
assert.equal(detectSdkVersion('Android SDK 5.1 如何发送消息'), '5.x');
assert.equal(detectSdkVersion('等待 5 分钟后重试'), undefined, '普通数字不能被误判成 SDK 版本');

for (const toolName of ['lookup_error', 'search_api', 'get_guide', 'diagnose', 'read_doc']) {
  const tool = TOOLS.find(candidate => candidate.name === toolName);
  assert.ok(tool, `缺少工具 ${toolName}`);
  assert.ok((tool.inputSchema.required as readonly string[]).includes('sdkVersion'), `${toolName} 必须要求 sdkVersion`);
}

console.log('✅ 版本化文档检索测试通过');
