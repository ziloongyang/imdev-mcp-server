import { DocSearch } from '../search/DocSearch.js';
import { detectMigrationVersions, isMigrationQuery, type MigrationVersions } from '../utils/migration.js';
import { normalizePlatform } from '../utils/platform.js';
import type { Product, SdkVersion } from '../types/index.js';
import { DOCUMENT_CITATION_INSTRUCTIONS, formatOfficialDocLink } from '../utils/DocumentCitation.js';

interface MigrationRequest extends MigrationVersions {
  platforms: string[];
  product: Product;
}

/** Explicit platform names only: a language name is not enough to choose a platform. */
function detectPlatforms(query: string): string[] {
  const patterns: Array<[string, RegExp]> = [
    ['android', /\bandroid\b|安卓/i], ['ios', /\bios\b|苹果端/i],
    ['web', /\bweb\b|\bh5\b|网页|浏览器/i], ['flutter', /\bflutter\b/i],
    ['rn', /\b(?:react[- ]?native|rn)\b/i], ['harmony', /\b(?:harmonyos|harmony|ohos)\b|鸿蒙/i],
    ['uniapp', /\buni-?app\b/i], ['unity', /\bunity\b/i],
    ['windows', /\bwindows\b/i], ['linux', /\blinux\b/i],
    ['electron', /\belectron\b/i], ['server-side', /\b(?:server-side|rest)\b|服务端/i],
    ['macos', /\bmacos\b/i],
  ];
  return patterns.filter(([, pattern]) => pattern.test(query)).map(([platform]) => platform);
}

export class MigrationAssist {
  // Per-service conversation state, never part of the process-wide document cache.
  private readonly sessions = new Map<string, { request: MigrationRequest; updatedAt: number }>();

  constructor(private readonly docs: DocSearch) {}

  handle(query: string, sessionId: string, platform?: string) {
    const now = Date.now();
    for (const [key, value] of this.sessions) {
      if (now - value.updatedAt > 30 * 60 * 1000) this.sessions.delete(key);
    }
    const previous = this.sessions.get(sessionId)?.request;
    const versions = detectMigrationVersions(query);
    const mentionedPlatforms = detectPlatforms(query);
    const fresh = isMigrationQuery(query);
    // Continue only short slot replies or explicit requests to expand the previous answer.
    const slotReply = /^(?:(?:我(?:用的是|使用|是)|平台(?:是)?|使用|是|的|端|平台|版本|sdk|v|到|至|从|\d|[.x\s,，、/→-])|android|ios|web|flutter|react-native|rn|harmonyos|harmony|ohos|uniapp|uni-app|unity|windows|linux|electron|安卓|鸿蒙)+$/i.test(query.trim());
    const continuation = !!previous && !fresh && (slotReply || /^(?:请)?(?:继续|展开|详细步骤|更多细节)[。！!\s]*$/.test(query));
    if (!fresh && !continuation) {
      this.sessions.delete(sessionId);
      return null;
    }

    const request: MigrationRequest = continuation
      ? { ...previous, ...versions, platforms: [...previous.platforms] }
      : { ...versions, platforms: [], product: /calluikit|callkit/i.test(query) ? 'callkit' : /chatroomuikit/i.test(query) ? 'chatroomuikit' : /chatuikit|uikit/i.test(query) ? 'chatuikit' : 'sdk' };
    if (platform && mentionedPlatforms.some(item => item !== normalizePlatform(platform))) {
      return this.response('needs_clarification', request, [], '问题中的平台与 platform 参数冲突，请确认本次迁移的平台。', ['platform']);
    }
    if (mentionedPlatforms.length) request.platforms = mentionedPlatforms;
    else if (platform) request.platforms = [normalizePlatform(platform)];
    // A bare version reply is safe only when exactly one version slot is missing.
    if (continuation && !versions.fromVersion && !versions.toVersion) {
      const single = query.trim().match(/^(?:sdk\s*|v\s*)?(\d+)(?:\.(?:\d+|x))*(?:版本|版)?$/i);
      if (single && !!request.fromVersion !== !!request.toVersion) {
        if (!request.fromVersion) request.fromVersion = `${Number(single[1])}.x`;
        else request.toVersion = `${Number(single[1])}.x`;
      }
    }
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, { request, updatedAt: now });
    if (this.sessions.size > 100) this.sessions.delete(this.sessions.keys().next().value!);

    const missing = ['fromVersion', 'toVersion'].filter(key => !request[key as keyof MigrationVersions]);
    if (missing.length) {
      return this.response('needs_clarification', request, [],
        `请补充${!request.fromVersion ? '来源版本' : ''}${missing.length === 2 ? '和' : ''}${!request.toVersion ? '目标版本' : ''}，例如“从 4.x 升级到 5.x”。未指定平台时会查询所有已有的适用迁移指南。`, missing);
    }

    const target = request.toVersion as SdkVersion;
    const candidates = this.docs.getAvailableSdkVersions().includes(target)
      ? this.docs.getMigrationGuides(target, request.platforms, request.product) : [];
    const guides = candidates.flatMap(guide => {
      // Require an explicit direction in the indexed title; folder version alone is not evidence.
      const scope = detectMigrationVersions(guide.title);
      if (scope.fromVersion !== request.fromVersion || scope.toVersion !== request.toVersion) return [];
      const content = this.docs.readDoc(guide.path);
      if (!content?.trim()) return [];
      const lines = content.replace(/^\uFEFF/, '').split('\n');
      const sections = lines.flatMap((line, index) => /^##\s+/.test(line) ? [{ title: line.replace(/^##\s+/, ''), line: index + 1 }] : []);
      const endLine = Math.min(sections[1] ? sections[1].line - 1 : lines.length, 60);
      return [{
        platform: guide.platform, title: guide.title, document_name: guide.title, path: guide.path,
        officialUrl: this.docs.getOfficialUrl(guide.path),
        fromVersion: request.fromVersion, toVersion: request.toVersion,
        excerpt: lines.slice(0, endLine).join('\n'), startLine: 1, endLine,
        sections: sections.map(section => section.title),
        readTool: { name: 'read_doc', arguments: { path: guide.path, platform: guide.platform, sdkVersion: target } },
      }];
    });
    const covered = new Set<string>(guides.map(guide => guide.platform));
    const unavailable = request.platforms.filter(item => !covered.has(item));
    const message = guides.length
      ? '以下按平台列出指南原文要点及章节。各端 API 不可混用；未列出的平台不代表不支持升级。指定平台后可通过 read_doc 读取完整步骤。主版本匹配不代表所有补丁版本的额外限制相同，请以原文适用条件为准。'
      : '暂无本地迁移文档能够确认适用于此来源版本、目标版本及产品/平台组合。不会使用其他平台或版本的文档替代；暂无文档不等于不支持升级。';
    return this.response(guides.length ? 'ok' : 'no_documents', request, guides,
      message + (unavailable.length ? ` 暂无适用指南的平台：${unavailable.join('、')}。` : ''));
  }

  private response(status: string, request: MigrationRequest, guides: Array<{
    platform: string; title: string; document_name: string; path: string; excerpt: string; sections: string[]; officialUrl?: string;
    readTool: { name: string; arguments: Record<string, string> };
  }>, message: string, missing: string[] = []) {
    const payload = { status, intent: 'migrate_sdk', resolved: { ...request, platforms: [...request.platforms] }, missing, message, guides };
    const details = guides.map(guide => `## ${guide.platform}：${guide.title}\n\ndocument_name：${guide.document_name}${formatOfficialDocLink(guide.officialUrl)}\n\n${guide.excerpt}\n\n后续章节：${guide.sections.join('、')}`);
    return {
      content: [{ type: 'text' as const, text: `# 迁移查询：${request.fromVersion || '待确认'} → ${request.toVersion || '待确认'}\n\n${message}\n\n${guides.length ? DOCUMENT_CITATION_INSTRUCTIONS + '\n完整指南可使用结构化结果中的 readTool 继续读取。\n\n' : ''}${details.join('\n\n')}` }],
      structuredContent: payload,
    };
  }
}
