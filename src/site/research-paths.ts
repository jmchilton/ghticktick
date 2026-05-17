// Single source of truth for research-doc file/URL naming, shared by the site
// renderer and `ghtt enrich` so the stored public_url always matches the file
// the renderer writes. Thread keys are GraphQL node ids (already URL-safe) or
// synthetic `ci:<repo>@<sha>` keys (contain :/@) → slugify to filename-safe.

export function researchSlug(threadKey: string): string {
  return threadKey
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function researchMdName(threadKey: string): string {
  return `${researchSlug(threadKey)}.md`;
}

export function researchHtmlName(threadKey: string): string {
  return `${researchSlug(threadKey)}.html`;
}

export function researchPublicUrl(publicBaseUrl: string, threadKey: string): string {
  const base = publicBaseUrl.replace(/\/+$/, '');
  return `${base}/research/${researchHtmlName(threadKey)}`;
}
