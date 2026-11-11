/** Migration versions have direction; never reuse the first-version detector. */
export interface MigrationVersions {
  fromVersion?: string;
  toVersion?: string;
}

export function isMigrationQuery(query: string): boolean {
  if (!/升级|迁移|\b(?:migrat\w*|upgrad\w*)\b/i.test(query)) return false;
  // Do not reroute unrelated data moves, package-plan changes, or OS upgrades to SDK guides.
  if (/套餐|操作系统|系统升级|数据库迁移|聊天记录迁移|数据迁移|账号迁移/.test(query)
    && !/\d+\.(?:\d+|x)/i.test(query)) return false;
  return true;
}

export function detectMigrationVersions(query: string): MigrationVersions {
  const tokens = [...query.matchAll(/(?<![\w.])(?:sdk\s*|v\s*)?(\d+)(?:\.(?:\d+|x))*\b/gi)];
  const result: MigrationVersions = {};
  // Do not silently pick two versions from a multi-hop/ambiguous request.
  if (tokens.length > 2) return result;
  for (const token of tokens) {
    const before = query.slice(0, token.index).trim();
    const version = `${Number(token[1])}.x`;
    if (/(?:到|至|回|->|→|升级|\bto)\s*$/i.test(before)) result.toVersion = version;
    if (/(?:从|当前(?:使用)?|目前(?:使用)?|现用|\bfrom)(?:版本)?\s*$/i.test(before)) result.fromVersion = version;
  }
  if (tokens.length === 1 && !result.fromVersion && !result.toVersion) {
    const after = query.slice(tokens[0].index! + tokens[0][0].length);
    if (/^(?:\s|如何|怎么|怎样|版本|版)*(?:升级|迁移)/.test(after)) result.fromVersion = `${Number(tokens[0][1])}.x`;
  }
  if (tokens.length === 2) {
    const [first, second] = tokens;
    const between = query.slice(first.index! + first[0].length, second.index);
    if (/(?:到|至|->|→|\bto\b|升级(?:为)?|迁移(?:为)?)/i.test(between)) {
      result.fromVersion ??= `${Number(first[1])}.x`;
      result.toVersion ??= `${Number(second[1])}.x`;
    }
    if (result.toVersion && !result.fromVersion) {
      const other = tokens.find(token => `${Number(token[1])}.x` !== result.toVersion);
      if (other) result.fromVersion = `${Number(other[1])}.x`;
    }
    if (result.fromVersion && !result.toVersion) {
      const other = tokens.find(token => `${Number(token[1])}.x` !== result.fromVersion);
      if (other) result.toVersion = `${Number(other[1])}.x`;
    }
  }
  return result;
}
