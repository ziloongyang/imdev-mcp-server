export function markdownFrontmatter(content: string) {
  const normalized = content.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const metadata = match?.[1] || '';
  const field = (key: string) => {
    const raw = metadata.match(new RegExp('^\\s*' + key + '\\s*:\\s*([^\\r\\n]+)', 'm'))?.[1].trim();
    return raw?.replace(/,$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
  };
  return {
    title: field('title'),
    pageUri: field('pageUri'),
    navigation: field('containerClass') === 'breadcrumb-landing',
    startLine: match ? (match[0].match(/\n/g) || []).length : 0,
  };
}

/** Mark fences and their contents so headings and chunk boundaries can use Markdown syntax. */
export function fencedMarkdownLines(lines: string[], startLine: number): boolean[] {
  let open: string | undefined;
  return lines.map((line, index) => {
    if (index < startLine) return false;
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!open && marker) {
      open = marker[1];
      return true;
    }
    if (!open) return false;
    if (marker && marker[1][0] === open[0] && marker[1].length >= open.length && !marker[2].trim()) {
      open = undefined;
      return false;
    }
    return true;
  });
}
