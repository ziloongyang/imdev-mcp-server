import { fencedMarkdownLines, markdownFrontmatter } from './docMarkdown.js';

/** Citation links come from the source catalog. Retrieval coordinates remain tool inputs. */
export const DOCUMENT_CITATION_INSTRUCTIONS = '引用规则：回答中使用【来源：文档工具查询】。有 officialUrl 时，可将 document_name 链接到该官网页面。正文和参考出处使用工具提供的官网链接，不拼接地址，也不展示 path、docPath、文件型 id、行号或 readTool 参数。';

export function formatOfficialDocLink(officialUrl?: string): string {
  return officialUrl ? `\n官网文档：[查看原文](<${officialUrl}>)` : '';
}

/** Read the document heading, never use a file path as a missing-title fallback. */
export function extractDocumentName(content: string): string | undefined {
  const frontmatter = markdownFrontmatter(content);
  if (frontmatter.title) return frontmatter.title;
  const lines = content.replace(/^\uFEFF/, '').split('\n');
  const fenced = fencedMarkdownLines(lines, frontmatter.startLine);
  for (let i = frontmatter.startLine; i < lines.length; i++) {
    if (fenced[i]) continue;
    const heading = lines[i].match(/^#{1,2}\s+(.+)$/);
    if (heading) return heading[1].trim();
  }
}
