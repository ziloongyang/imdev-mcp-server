import { detectMissingPlatform } from '../utils/ResponseBuilder.js';
import { normalizePlatform } from '../utils/platform.js';
import { normalizeSdkVersion } from '../utils/sdkVersion.js';

type ScopeSource = 'query' | 'argument' | 'session' | 'default';
export interface QueryScope {
  platform: string;
  sdkVersion: string;
  platformSource: ScopeSource;
  versionSource: ScopeSource;
}

/** Defaults are assumptions, not user-confirmed session settings. */
export class QueryScopeResolver {
  private readonly sessions = new Map<string, { platform?: string; sdkVersion?: string; versionPlatform?: string; updatedAt: number }>();

  resolve(query: string, sessionId: string, platform?: string, sdkVersion?: string): { scope?: QueryScope; problem?: string } {
    const now = Date.now();
    for (const [key, value] of this.sessions) {
      if (now - value.updatedAt > 30 * 60 * 1000) this.sessions.delete(key);
    }
    const detected = /小程序|\b(?:applet|mini-program)\b/i.test(query)
      ? 'applet' : /安卓/.test(query) ? 'android' : /鸿蒙/.test(query) ? 'harmony' : detectMissingPlatform(query).detectedPlatform;
    const provided = platform ? normalizePlatform(platform) : undefined;
    const versions = [...new Set([...query.matchAll(/(?<![\w.])(?:sdk\s*|v\s*)\d+(?:\.(?:\d+|x))*\b|(?<![\w.])\d+\.(?:\d+|x)(?:\.\d+)*\b/gi)]
      .map(match => `${Number(match[0].match(/\d+/)![0])}.x`))];
    const providedVersion = sdkVersion ? normalizeSdkVersion(sdkVersion) : undefined;
    if (detected && provided && normalizePlatform(detected) !== provided) {
      return { problem: '问题中的平台与 platform 参数冲突，请确认本次查询的平台。' };
    }
    if (versions.length > 1 || (versions[0] && providedVersion && versions[0] !== providedVersion)) {
      return { problem: '本次查询包含多个或互相冲突的 SDK 版本，请明确本次查询的版本；跨版本迁移请说明来源与目标。' };
    }
    const previous = this.sessions.get(sessionId);
    const explicitPlatform = detected ? normalizePlatform(detected) : provided;
    // Switching platforms must not transfer the old platform's SDK version.
    const rememberedVersion = explicitPlatform && previous?.versionPlatform && explicitPlatform !== previous.versionPlatform
      ? undefined : previous?.sdkVersion;
    const scope: QueryScope = {
      platform: explicitPlatform || previous?.platform || 'ios',
      sdkVersion: versions[0] || providedVersion || rememberedVersion || '4.x',
      platformSource: detected ? 'query' : provided ? 'argument' : previous?.platform ? 'session' : 'default',
      versionSource: versions[0] ? 'query' : providedVersion ? 'argument' : rememberedVersion ? 'session' : 'default',
    };
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, {
      platform: scope.platformSource === 'default' ? undefined : scope.platform,
      sdkVersion: scope.versionSource === 'default' ? undefined : scope.sdkVersion,
      versionPlatform: scope.versionSource === 'default' ? undefined : scope.platform,
      updatedAt: now,
    });
    if (this.sessions.size > 100) this.sessions.delete(this.sessions.keys().next().value!);
    return { scope };
  }
}

export function describeQueryScope(scope: QueryScope): string {
  const labels: Record<ScopeSource, string> = { query: '问题指定', argument: '参数指定', session: '沿用会话', default: '默认兜底' };
  return `> 本次检索范围：平台 ${scope.platform}（${labels[scope.platformSource]}），SDK ${scope.sdkVersion}（${labels[scope.versionSource]}）。`
    + (scope.platformSource === 'default' || scope.versionSource === 'default' ? ' 已补齐缺失条件继续检索；如与你的项目不符，请指定平台或版本。' : '');
}
