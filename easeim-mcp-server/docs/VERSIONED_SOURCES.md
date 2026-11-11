# 4.x / 5.x 源码维护与检索

## 目录约定

现有 `raw-materials/sources/<platform>/` 源码兼容识别为 4.x。新增源码使用：

```text
raw-materials/sources/<sdkVersion>/<platform>/<component>/
```

例如：

```text
raw-materials/sources/4.x/android/EaseChatUIKit/
raw-materials/sources/5.x/android/EaseChatUIKit/
raw-materials/sources/5.x/ios/EaseChatDemo/
```

显式 `sources/4.x/<platform>/<component>` 会覆盖同平台、同组件的旧目录；未迁移的
旧组件仍会继续按 4.x 读取，因此可以逐库迁移。平台别名会统一，例如 `harmonyos`
输出为 `harmony`、`react-native` 输出为 `rn`。

## 更新本地原材料

将准备好的源码目录复制到对应版本、平台和组件目录。只更新发生变化的组件即可，
其他组件会保留不变。复制完成后按下文命令重新生成源码和配置索引。

## 生成产物

源码更新后会生成：

```text
data/sources/
├── index.json
├── manifest.json
├── <platform>/<component>/**              # 4.x 兼容存储
├── 5.x/<platform>/<component>/**
└── shards/<sdkVersion>/<component>.json

data/configs/
├── index.json
├── impact-analysis.json
├── manifest.json
└── shards/<sdkVersion>/<platform>.json
```

手动生成时执行：

```bash
cd easeim-mcp-server
npm run generate-source-index
npm run generate-source-shards
npm run generate-config-index
npm run analyze-config-impact
npm run generate-config-shards
npm run test-versioned-sources
```

`search_source`、`read_source`、`list_config_options`、`get_extension_points` 和
`get_config_usage` 都必须传入 `sdkVersion`。源码搜索结果和文件路径均带版本前缀，
读取时会再次校验版本和平台，不能跨版本读取。4.x 构建产物为了避免迁移已有数千个
源码文件，底层仍使用旧的无版本存储目录，但对外索引和工具路径统一带 `4.x/`。
