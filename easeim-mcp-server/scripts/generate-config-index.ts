#!/usr/bin/env node
/**
 * 生成配置项索引脚本 (v2 - 支持平台子目录)
 * 提取各组件的配置项、扩展点信息
 */

import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = path.resolve(__dirname, "../..");
const RAW_SOURCES_DIR = path.join(PROJECT_ROOT, "raw-materials/sources");
const OUTPUT_DIR = path.join(__dirname, "../data/configs");
const OUTPUT_FILE = path.join(OUTPUT_DIR, "index.json");
type SdkVersion = "4.x" | "5.x";
const SDK_VERSIONS: SdkVersion[] = ["4.x", "5.x"];

interface ConfigProperty {
  name: string;
  type: string;
  defaultValue?: string;
  description?: string;
  file: string;
  line: number;
}

interface ExtensionPoint {
  name: string;
  type: "protocol" | "class" | "override-method";
  description?: string;
  file: string;
  line: number;
  methods?: string[];
}

interface ComponentConfig {
  name: string;
  description: string;
  sdkVersion: SdkVersion;
  platform: string;
  configProperties: ConfigProperty[];
  extensionPoints: ExtensionPoint[];
}

function extractInlineDescription(line: string): string | undefined {
  const commentIndex = line.indexOf("//");
  if (commentIndex === -1) return undefined;
  const comment = line.slice(commentIndex + 2).trim();
  return comment.length > 0 ? comment : undefined;
}

function parseWebConfigFile(
  filePath: string,
  baseDir: string,
  allowedTypes: Set<string>,
): ConfigProperty[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const relativePath = path.relative(baseDir, filePath);
  const properties: ConfigProperty[] = [];

  const typeNameRegex =
    /^\s*(?:export\s+)?(interface|type|class)\s+(\w+)\s*(?:=)?\s*(\{)?/;
  const propertyRegex = /^\s*([A-Za-z_]\w*)\s*\??\s*:\s*([^;{]+);?/;

  let inTypeBlock = false;
  let braceLevel = 0;
  let currentTypeName = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*")
    )
      continue;

    const typeMatch = trimmed.match(typeNameRegex);
    if (typeMatch) {
      const [, , name, hasBrace] = typeMatch;
      if (/(Props|Options|Config)$/.test(name)) {
        inTypeBlock = true;
        currentTypeName = name;
        braceLevel = hasBrace ? 1 : 0;
      } else {
        inTypeBlock = false;
        currentTypeName = "";
      }
    }

    if (inTypeBlock) {
      braceLevel += (line.match(/\{/g) || []).length;
      braceLevel -= (line.match(/\}/g) || []).length;

      const propMatch = trimmed.match(propertyRegex);
      if (propMatch) {
        const [, name, type] = propMatch;
        if (name.startsWith("_") || name.startsWith("[")) continue;

        if (allowedTypes.size > 0 && !allowedTypes.has(currentTypeName))
          continue;
        const description =
          extractInlineDescription(line) || extractDescription(lines, i);
        properties.push({
          name,
          type: type.trim(),
          description: description
            ? `${currentTypeName}: ${description}`
            : currentTypeName,
          file: relativePath,
          line: i + 1,
        });
      }

      if (braceLevel === 0 && trimmed.endsWith("}")) {
        inTypeBlock = false;
        currentTypeName = "";
      }
    }
  }

  return properties;
}

function collectWebAllowedProps(componentDir: string): Set<string> {
  const allowed = new Set<string>();
  const exportRegex = /export\s*\{([^}]+)\}(?:\s*from\s*['"][^'"]+['"])?/g;
  const exportTypeRegex =
    /export\s+type\s*\{([^}]+)\}(?:\s*from\s*['"][^'"]+['"])?/g;

  function addExportedName(name: string) {
    const clean = name.trim();
    if (!clean) return;
    const aliasParts = clean.split(/\s+as\s+/i);
    const exportName = (aliasParts[1] || aliasParts[0]).trim();
    if (!exportName) return;
    if (exportName.endsWith("Props")) {
      allowed.add(exportName);
    } else {
      allowed.add(`${exportName}Props`);
    }
  }

  function scanIndexFile(filePath: string) {
    const content = fs.readFileSync(filePath, "utf-8");
    let match: RegExpExecArray | null;
    while ((match = exportRegex.exec(content)) !== null) {
      const names = match[1].split(",");
      for (const name of names) addExportedName(name);
    }
    while ((match = exportTypeRegex.exec(content)) !== null) {
      const names = match[1].split(",");
      for (const name of names) addExportedName(name);
    }
  }

  function traverse(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        traverse(fullPath);
      } else if (
        entry.isFile() &&
        (entry.name === "index.ts" || entry.name === "index.tsx")
      ) {
        scanIndexFile(fullPath);
      }
    }
  }

  traverse(componentDir);
  return allowed;
}

function extractDescription(
  lines: string[],
  startIndex: number,
): string | undefined {
  const descriptions: string[] = [];
  for (let i = startIndex - 1; i >= Math.max(0, startIndex - 10); i--) {
    const line = lines[i].trim();
    if (line.startsWith("///")) {
      descriptions.unshift(line.replace(/^\/{3,}\s*/, ""));
    } else if (line.startsWith("//")) {
      const content = line.replace(/^\/{2,}\s*/, "");
      if (content && !content.startsWith("-") && !content.startsWith("=")) {
        descriptions.unshift(content);
      }
    } else if (
      line === "" ||
      line.startsWith("@") ||
      line.startsWith("import")
    ) {
      continue;
    } else {
      break;
    }
  }
  return descriptions.length > 0 ? descriptions.join(" ").trim() : undefined;
}

function parseAppearanceFile(
  filePath: string,
  baseDir: string,
): ConfigProperty[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const relativePath = path.relative(baseDir, filePath);
  const properties: ConfigProperty[] = [];
  const propertyRegex =
    /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(public\s+|open\s+)?(static\s+)?(var|let)\s+(\w+)\s*:\s*([^=\n{]+?)(?:\s*=\s*(.+?))?(?:\s*\{|	*$)/;

  let inAppearanceClass = false;
  let braceLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (
      trimmed.includes("class Appearance") ||
      trimmed.includes("struct Appearance")
    ) {
      inAppearanceClass = true;
      braceLevel = 0;
    }
    if (inAppearanceClass) {
      braceLevel += (line.match(/\{/g) || []).length;
      braceLevel -= (line.match(/\}/g) || []).length;
      if (trimmed.startsWith("//")) continue;
      const match = trimmed.match(propertyRegex);
      if (match) {
        const [, , , varType, name, type, defaultValue] = match;
        if (name.startsWith("_")) continue;
        const description = extractDescription(lines, i);
        properties.push({
          name,
          type: type.trim(),
          defaultValue: defaultValue?.trim(),
          description,
          file: relativePath,
          line: i + 1,
        });
      }
      if (braceLevel === 0 && inAppearanceClass && trimmed === "}") {
        break;
      }
    }
  }
  return properties;
}

function parseProtocolFile(
  filePath: string,
  baseDir: string,
): ExtensionPoint[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const relativePath = path.relative(baseDir, filePath);
  const protocols: ExtensionPoint[] = [];
  const protocolRegex =
    /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(public\s+|open\s+)?protocol\s+(\w+)/;
  const methodRegex = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*func\s+(\w+)/;

  let currentProtocol: ExtensionPoint | null = null;
  let braceLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("//")) continue;
    const protocolMatch = trimmed.match(protocolRegex);
    if (protocolMatch) {
      const [, , name] = protocolMatch;
      if (
        ["Delegate", "DataSource", "Protocol", "Driver", "EventListener"].some(
          (k) => name.includes(k),
        )
      ) {
        const description = extractDescription(lines, i);
        currentProtocol = {
          name,
          type: "protocol",
          description,
          file: relativePath,
          line: i + 1,
          methods: [],
        };
        protocols.push(currentProtocol);
        braceLevel = 0;
      }
    }
    if (currentProtocol) {
      braceLevel += (line.match(/\{/g) || []).length;
      braceLevel -= (line.match(/\}/g) || []).length;
      const methodMatch = trimmed.match(methodRegex);
      if (methodMatch && currentProtocol.methods) {
        currentProtocol.methods.push(methodMatch[1]);
      }
      if (braceLevel === 0 && trimmed === "}") {
        currentProtocol = null;
      }
    }
  }
  return protocols;
}

function findOverridableClasses(
  componentDir: string,
  baseDir: string,
): ExtensionPoint[] {
  const overridableClasses: ExtensionPoint[] = [];
  const keyClassPatterns = [/Cell$/, /Controller$/, /View$/, /ViewModel$/];

  function traverse(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        traverse(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".swift")) {
        const content = fs.readFileSync(fullPath, "utf-8");
        const lines = content.split("\n");
        const relativePath = path.relative(baseDir, fullPath);
        const classRegex =
          /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(open\s+)(class)\s+(\w+)/;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          const match = line.match(classRegex);
          if (match) {
            const name = match[3];
            if (keyClassPatterns.some((pattern) => pattern.test(name))) {
              const description = extractDescription(lines, i);
              overridableClasses.push({
                name,
                type: "class",
                description: description || `可继承的 ${name} 类`,
                file: relativePath,
                line: i + 1,
              });
            }
          }
        }
      }
    }
  }
  traverse(componentDir);
  return overridableClasses;
}

// ... (Swift parsing functions remain unchanged)

function parseAndroidConfigFile(
  filePath: string,
  baseDir: string,
): ConfigProperty[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const relativePath = path.relative(baseDir, filePath);
  const properties: ConfigProperty[] = [];

  // 匹配 Kotlin object/companion object 或 Java static final 字段
  // Kotlin: const val PRIMARY_COLOR = 0xFF0000
  // Java: public static final int PRIMARY_COLOR = 0xFF0000;
  const kotlinRegex = /^\s*(const\s+)?val\s+(\w+)\s*(?::\s*(\w+))?\s*=\s*(.+)/;
  const javaRegex =
    /^\s*public\s+static\s+(?:final\s+)?(\w+)\s+(\w+)\s*=\s*(.+);/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("//") || line.startsWith("/*") || line.startsWith("*"))
      continue;

    let match = line.match(kotlinRegex);
    if (match) {
      const [, , name, type, defaultValue] = match;
      const description = extractDescription(lines, i);
      properties.push({
        name,
        type: type || "Unknown",
        defaultValue: defaultValue.trim(),
        description,
        file: relativePath,
        line: i + 1,
      });
      continue;
    }

    match = line.match(javaRegex);
    if (match) {
      const [, type, name, defaultValue] = match;
      const description = extractDescription(lines, i);
      properties.push({
        name,
        type,
        defaultValue: defaultValue.trim(),
        description,
        file: relativePath,
        line: i + 1,
      });
    }
  }
  return properties;
}

function parseAndroidResources(
  filePath: string,
  baseDir: string,
): ConfigProperty[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const relativePath = path.relative(baseDir, filePath);
  const properties: ConfigProperty[] = [];

  // 简单正则匹配 XML 资源
  // <color name="ease_primary_color">#0091FF</color>
  // <string name="ease_cancel">Cancel</string>
  const resourceRegex = /<(\w+)\s+name="([^"]+)"[^>]*>(.*?)<\/\1>/g;

  let match;
  while ((match = resourceRegex.exec(content)) !== null) {
    const [fullMatch, type, name, value] = match;
    // 过滤一些无需索引的资源类型
    if (["color", "string", "dimen", "bool", "integer"].includes(type)) {
      // 计算行号（简单估算）
      const line = content.substring(0, match.index).split("\n").length;
      properties.push({
        name,
        type: `xml:${type}`,
        defaultValue: value,
        description: `${type} resource in ${path.basename(filePath)}`,
        file: relativePath,
        line,
      });
    }
  }
  return properties;
}

function findAndroidOverridableClasses(
  componentDir: string,
  baseDir: string,
): ExtensionPoint[] {
  const extensionPoints: ExtensionPoint[] = [];

  function traverse(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        traverse(fullPath);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".kt") || entry.name.endsWith(".java"))
      ) {
        const content = fs.readFileSync(fullPath, "utf-8");
        const lines = content.split("\n");
        const relativePath = path.relative(baseDir, fullPath);

        // Kotlin: open class / interface / abstract class
        const kotlinClassRegex =
          /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(open|abstract)\s+class\s+(\w+)/;
        const kotlinInterfaceRegex =
          /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:public\s+)?interface\s+(\w+)/;

        // Java: public abstract class / public interface
        const javaClassRegex = /^\s*public\s+abstract\s+class\s+(\w+)/;
        const javaInterfaceRegex = /^\s*public\s+interface\s+(\w+)/;

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          let match = line.match(kotlinClassRegex);
          if (match) {
            extensionPoints.push({
              name: match[2],
              type: "class",
              description:
                extractDescription(lines, i) || `Open/Abstract class`,
              file: relativePath,
              line: i + 1,
            });
            continue;
          }
          match = line.match(javaClassRegex);
          if (match) {
            extensionPoints.push({
              name: match[1],
              type: "class",
              description: extractDescription(lines, i) || `Abstract class`,
              file: relativePath,
              line: i + 1,
            });
            continue;
          }

          match =
            line.match(kotlinInterfaceRegex) || line.match(javaInterfaceRegex);
          if (match) {
            extensionPoints.push({
              name: match[match.length - 1], // Last group is name
              type: "protocol",
              description: extractDescription(lines, i) || `Interface`,
              file: relativePath,
              line: i + 1,
            });
          }
        }
      }
    }
  }
  traverse(componentDir);
  return extensionPoints;
}

function processComponent(
  sourceRoot: string,
  sdkVersion: SdkVersion,
  platform: string,
  component: string,
): ComponentConfig | null {
  const componentDir = path.join(sourceRoot, platform, component);
  if (!fs.existsSync(componentDir)) return null;

  console.log(`📦 处理 ${platform}/${component}...`);
  const configProperties: ConfigProperty[] = [];
  const extensionPoints: ExtensionPoint[] = [];
  // Web 平台需要解析 index.ts 收集导出的 Props，React Native 由于使用了 export * 较多，暂时不进行过滤（全量收集）
  const allowedProps =
    platform === "web"
      ? collectWebAllowedProps(componentDir)
      : new Set<string>();

  function findFiles(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        findFiles(fullPath);
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".stories.tsx") || entry.name.endsWith(".d.ts"))
          continue;
        // iOS / Swift 处理逻辑
        if (entry.name === "Appearance.swift") {
          configProperties.push(
            ...parseAppearanceFile(fullPath, sourceRoot),
          );
        } else if (entry.name.endsWith(".swift")) {
          extensionPoints.push(...parseProtocolFile(fullPath, sourceRoot));
        }

        // Android / Kotlin / Java 处理逻辑
        else if (platform === "android") {
          // 匹配配置类：包含 Config 且为 .kt/.java
          if (entry.name.match(/Config\.(kt|java)$/)) {
            configProperties.push(
              ...parseAndroidConfigFile(fullPath, sourceRoot),
            );
          }
          // 匹配资源文件：XML 且在 values 目录下
          else if (
            entry.name.endsWith(".xml") &&
            fullPath.includes("/res/values")
          ) {
            configProperties.push(
              ...parseAndroidResources(fullPath, sourceRoot),
            );
          }
        }

        // Web & React Native / TypeScript 处理逻辑
        else if (
          (platform === "web" ||
            platform === "rn" ||
            platform === "react-native") &&
          (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))
        ) {
          configProperties.push(
            ...parseWebConfigFile(fullPath, sourceRoot, allowedProps),
          );
        }
      }
    }
  }

  findFiles(componentDir);

  if (platform === "ios") {
    extensionPoints.push(
      ...findOverridableClasses(componentDir, sourceRoot),
    );
  } else if (platform === "android") {
    extensionPoints.push(
      ...findAndroidOverridableClasses(componentDir, sourceRoot),
    );
  }

  return {
    name: component,
    description: `${sdkVersion}/${platform} 平台的 ${component} 组件`,
    sdkVersion,
    platform,
    configProperties: configProperties.map(item => ({
      ...item,
      file: path.join(sdkVersion, item.file).split(path.sep).join('/'),
    })),
    extensionPoints: extensionPoints.map(item => ({
      ...item,
      file: path.join(sdkVersion, item.file).split(path.sep).join('/'),
    })),
  };
}

function main() {
  console.log("🚀 开始生成配置索引 (支持平台子目录).\n");
  const componentsConfig: Record<string, ComponentConfig> = {};
  const indexedSdkVersions = new Set<SdkVersion>();

  if (!fs.existsSync(RAW_SOURCES_DIR)) return;

  const explicitRoots = new Map<SdkVersion, string>();
  for (const sdkVersion of SDK_VERSIONS) {
    const versionRoot = path.join(RAW_SOURCES_DIR, sdkVersion);
    if (fs.existsSync(versionRoot) && fs.statSync(versionRoot).isDirectory()) {
      explicitRoots.set(sdkVersion, versionRoot);
    }
  }
  const layouts: Array<{ sdkVersion: SdkVersion; sourceRoot: string; legacy: boolean }> = [];
  if (explicitRoots.has("4.x")) layouts.push({ sdkVersion: "4.x", sourceRoot: explicitRoots.get("4.x")!, legacy: false });
  layouts.push({ sdkVersion: "4.x", sourceRoot: RAW_SOURCES_DIR, legacy: true });
  if (explicitRoots.has("5.x")) layouts.push({ sdkVersion: "5.x", sourceRoot: explicitRoots.get("5.x")!, legacy: false });

  const normalizePlatform = (platform: string) => platform === "harmonyos" ? "harmony" : platform === "react-native" ? "rn" : platform;
  const supportedPlatforms = new Set(["ios", "android", "web", "flutter", "unity", "rn", "react-native", "harmony", "harmonyos", "windows"]);

  const indexedComponents = new Set<string>();
  for (const { sdkVersion, sourceRoot, legacy } of layouts) {
    const platforms = fs.readdirSync(sourceRoot).filter(directory => {
      const fullPath = path.join(sourceRoot, directory);
      return fs.statSync(fullPath).isDirectory()
        && supportedPlatforms.has(directory.toLowerCase())
        && (!legacy || !SDK_VERSIONS.includes(directory as SdkVersion));
    });
    if (platforms.length > 0) indexedSdkVersions.add(sdkVersion);

    for (const platformDir of platforms) {
      const platform = normalizePlatform(platformDir.toLowerCase());
      const platformPath = path.join(sourceRoot, platformDir);
      const components = fs
        .readdirSync(platformPath)
        .filter((d) => fs.statSync(path.join(platformPath, d)).isDirectory());
      for (const component of components) {
        const componentKey = `${sdkVersion}/${platform}/${component}`;
        if (indexedComponents.has(componentKey)) continue;
        indexedComponents.add(componentKey);
        const config = processComponent(sourceRoot, sdkVersion, platformDir, component);
        if (config) {
          config.platform = platform;
          const rawPrefix = `${sdkVersion}/${platformDir}/`;
          const indexedPrefix = `${sdkVersion}/${platform}/`;
          config.configProperties = config.configProperties.map(item => ({ ...item, file: item.file.replace(rawPrefix, indexedPrefix) }));
          config.extensionPoints = config.extensionPoints.map(item => ({ ...item, file: item.file.replace(rawPrefix, indexedPrefix) }));
          componentsConfig[`${sdkVersion}/${platform}/${component}`] = config;
        }
      }
    }
  }

  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(
    OUTPUT_FILE,
    JSON.stringify(
      {
        version: "3.0.0",
        lastUpdated: new Date().toISOString(),
        sdkVersions: Array.from(indexedSdkVersions),
        components: componentsConfig,
      },
      null,
      2,
    ),
  );
  console.log(`\n📝 配置索引已生成: ${OUTPUT_FILE}`);
  console.log("✅ 配置索引生成完成！");
}

main();
