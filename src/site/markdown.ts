import MarkdownIt from 'markdown-it';

// Safe defaults (plan §2): raw HTML in research markdown is NOT passed through
// (html:false) so a research doc can never inject markup into the public site.
const md = new MarkdownIt({ html: false, linkify: true, typographer: false });

export function renderMarkdown(source: string): string {
  return md.render(source);
}
