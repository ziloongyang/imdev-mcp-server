import assert from 'node:assert/strict';
import { ShardedSourceSearch } from '../src/search/ShardedSourceSearch.js';
import { ConfigSearch } from '../src/search/ConfigSearch.js';
import { ShardedConfigSearch } from '../src/search/ShardedConfigSearch.js';
import { TOOLS } from '../src/tools/index.js';

const sourceSearch = new ShardedSourceSearch();
assert.ok(sourceSearch.getAvailableSdkVersions().includes('4.x'));

const result = sourceSearch.search('ChatUIKitClient', 'EaseChatUIKit', 5, 'ios', '4.x');
assert.ok(result.results.length > 0, '应该召回 iOS ChatUIKit 源码');
assert.ok(result.results.every(item => item.sdkVersion === '4.x'));
assert.ok(result.results.every(item => item.path.startsWith('4.x/ios/')));

const unavailable = sourceSearch.search('ChatUIKitClient', 'EaseChatUIKit', 5, 'ios', '5.x');
assert.equal(unavailable.results.length, 0, '未导入的 5.x 源码不能回退到 4.x');

const firstPath = result.results[0].path;
assert.equal(sourceSearch.isSourceInScope(firstPath, 'ios', '4.x'), true);
assert.equal(sourceSearch.isSourceInScope(firstPath, 'android', '4.x'), false);
assert.equal(sourceSearch.isSourceInScope('../../package.json', 'ios', '4.x'), false);
assert.ok(sourceSearch.readSource(firstPath, 'ios', '4.x'));
assert.equal(sourceSearch.readSource(firstPath, 'ios', '5.x'), null);

const harmonyResult = sourceSearch.search('ChatUIKitClient', 'EaseChatUIKit', 3, 'harmony', '4.x');
assert.ok(harmonyResult.results.length > 0, 'HarmonyOS 平台别名归一后仍应能够检索源码');
assert.ok(sourceSearch.readSource(harmonyResult.results[0].path, 'harmony', '4.x'));

const configSearch = new ConfigSearch();
const configs = configSearch.listConfigOptions('EaseChatUIKit', '4.x', 'ios');
assert.ok(Object.keys(configs).every(key => key.startsWith('4.x/ios/')));
assert.deepEqual(configSearch.listConfigOptions('EaseChatUIKit', '5.x', 'ios'), {});

const shardedConfigSearch = new ShardedConfigSearch();
assert.ok(Object.keys(shardedConfigSearch.listConfigOptions('EaseChatUIKit', 'ios', '4.x')).length > 0);
assert.deepEqual(shardedConfigSearch.listConfigOptions('EaseChatUIKit', 'ios', '5.x'), {});

for (const toolName of ['search_source', 'read_source', 'list_config_options', 'get_extension_points', 'get_config_usage']) {
  const tool = TOOLS.find(candidate => candidate.name === toolName);
  assert.ok(tool, `缺少工具 ${toolName}`);
  assert.ok((tool.inputSchema.required as readonly string[]).includes('sdkVersion'), `${toolName} 必须要求 sdkVersion`);
}

console.log('✅ 版本化源码与配置检索测试通过');
