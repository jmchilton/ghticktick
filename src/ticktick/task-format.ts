// Task title/body per requirements §8: title = thread title + repo; body has
// deep links to the GitHub thread (+ research URL once enriched, Phase 4).

export function buildTaskTitle(p: { title: string; repo: string }): string {
  return `${p.title} — ${p.repo}`;
}

export function buildTaskBody(p: {
  url: string;
  readableRef: string;
  researchUrl?: string | undefined;
}): string {
  const lines = [`GitHub: ${p.url}`, `Ref: ${p.readableRef}`];
  if (p.researchUrl) lines.push(`Research: ${p.researchUrl}`);
  return lines.join('\n');
}
