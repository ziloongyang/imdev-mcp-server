import assert from 'node:assert/strict';
import { mapUpstream } from '../scripts/sync-upstream-docs.js';

for (const version of ['4', '5']) {
  const sdkVersion = `${version}.x`;
  for (const platform of ['android', 'ios']) {
    const callkit = mapUpstream(`docs/callkit/v${version}/${platform}/quickstart.md`)!;
    assert.equal(callkit.route, `${sdkVersion}/calluikit/${platform}/quickstart.md`);
    assert.equal(callkit.sdkVersion, sdkVersion);
    assert.equal(callkit.productVersion, version);
  }
  for (const [sourcePlatform, platform] of [['web', 'web'], ['uniapp', 'uniapp'], ['react-native', 'rn'], ['harmonyos', 'harmony']]) {
    const ui = mapUpstream(`docs/uikit/chatuikit/v${version}/${sourcePlatform}/nested/page.md`)!;
    assert.equal(ui.route, `${sdkVersion}/chatuikit/${platform}/nested/page.md`);
    assert.equal(ui.product, 'chatuikit');
    assert.equal(ui.productVersion, version);
  }
}

assert.equal(mapUpstream('docs/callkit/android/quickstart.md')?.route, '4.x/calluikit/android/quickstart.md');
assert.equal(mapUpstream('docs/callkit/web/quickstart.md')?.productVersion, '2');
assert.equal(mapUpstream('docs/uikit/chatuikit/ios/quickstart.md')?.route, '4.x/chatuikit/ios/quickstart.md');
assert.equal(mapUpstream('docs/uikit/chatroomuikit/ios/quickstart.md')?.route, '4.x/chatroomuikit/ios/quickstart.md');
assert.equal(mapUpstream('docs/document/android/quickstart.md')?.route, '5.x/chatsdk/android/quickstart.md');
assert.equal(mapUpstream('docs/v4/android/quickstart.md')?.route, '4.x/chatsdk/android/quickstart.md');
for (const page of ['docs/callkit/v5.md', 'docs/callkit/v5/README.md', 'docs/uikit/chatuikit/v5.md', 'docs/uikit/chatuikit/v5/README.md']) {
  assert.equal(mapUpstream(page), undefined, page);
}
assert.throws(() => mapUpstream('docs/callkit/v6/android/quickstart.md'), /待映射/);
assert.throws(() => mapUpstream('docs/uikit/chatuikit/v6/android/quickstart.md'), /待映射/);
assert.throws(() => mapUpstream('docs/callkit/v5/linux/quickstart.md'), /待映射/);
assert.throws(() => mapUpstream('docs/uikit/unknown/android/page.md'), /待映射/);
console.log('✅ 上游版本化 UIKit、CallKit 及旧快照的路径映射测试通过');
