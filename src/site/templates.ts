// Hand-rolled HTML (plan §2: no framework for a few pages). Every dynamic
// string is escaped — GitHub-sourced text (titles, reasoning) is untrusted.

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLE = `
  body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#111}
  h1{font-size:1.4rem} h2{font-size:1.1rem;margin-top:2rem;border-bottom:1px solid #ddd;padding-bottom:.2rem}
  ul{list-style:none;padding:0} li{margin:.5rem 0}
  a{color:#0a58ca;text-decoration:none} a:hover{text-decoration:underline}
  .muted{color:#888} .tag{font-size:.8rem;background:#eee;border-radius:.3rem;padding:.05rem .4rem;margin-left:.3rem}
  .reason{color:#666;font-style:italic} footer{margin-top:3rem;color:#999;font-size:.85rem}
`;

export function layout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body>${bodyHtml}
<footer>Read-only. Public-repo data only (requirements §1).</footer>
</body></html>
`;
}

export interface OpenPingView {
  title: string;
  repo: string;
  url: string;
  readableRef: string;
  ticktickUrl?: string | undefined;
  researchUrl?: string | undefined;
}

export interface BranchView {
  repo: string;
  branch: string;
  headSha: string;
  hasPr: boolean;
  prNumber: number | null;
  ciState: string;
  ciConclusion: string | null;
  verdict?: { value: string; reasoning: string | null } | undefined;
}

export interface ResolvedView {
  title: string;
  repo: string;
  url: string;
  handledVia: string;
  handledAt: string;
  researchUrl?: string | undefined;
}

export interface DashboardView {
  generatedAt: string;
  openPings: OpenPingView[];
  branches: BranchView[];
  resolved: ResolvedView[];
}

function links(...parts: (string | undefined)[]): string {
  const live = parts.filter((p): p is string => !!p);
  return live.length
    ? ` <span class="muted">·</span> ${live.join(' <span class="muted">·</span> ')}`
    : '';
}

function openPingLi(p: OpenPingView): string {
  const a = (href: string, text: string) => `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
  return `<li>${a(p.url, p.title)} <span class="tag">${escapeHtml(p.repo)}</span>${links(
    a(p.url, 'GitHub'),
    p.ticktickUrl ? a(p.ticktickUrl, 'TickTick') : undefined,
    p.researchUrl ? a(p.researchUrl, 'Research') : undefined,
  )}</li>`;
}

function branchLi(b: BranchView): string {
  const pr =
    b.hasPr && b.prNumber != null
      ? ` <span class="tag">PR #${b.prNumber}</span>`
      : ' <span class="tag">pre-PR</span>';
  const ci =
    b.ciState === 'concluded'
      ? ` <span class="tag">CI ${escapeHtml(b.ciConclusion ?? 'concluded')}</span>`
      : ' <span class="tag">CI pending</span>';
  const muted =
    b.verdict && b.verdict.value === 'noise'
      ? ` <span class="reason">noise: ${escapeHtml(b.verdict.reasoning ?? '')}</span>`
      : '';
  const cls = muted ? ' class="muted"' : '';
  return `<li${cls}>${escapeHtml(b.repo)} <strong>${escapeHtml(b.branch)}</strong> <span class="muted">${escapeHtml(
    b.headSha.slice(0, 8),
  )}</span>${pr}${ci}${muted}</li>`;
}

function resolvedLi(r: ResolvedView): string {
  const research = r.researchUrl
    ? ` <span class="muted">·</span> <a href="${escapeHtml(r.researchUrl)}">Research</a>`
    : '';
  return `<li class="muted"><a href="${escapeHtml(r.url)}">${escapeHtml(r.title)}</a> <span class="tag">${escapeHtml(
    r.repo,
  )}</span> resolved via ${escapeHtml(r.handledVia)} ${escapeHtml(r.handledAt)}${research}</li>`;
}

function section(title: string, items: string[], empty: string): string {
  const body = items.length ? `<ul>${items.join('')}</ul>` : `<p class="muted">${empty}</p>`;
  return `<h2>${escapeHtml(title)}</h2>${body}`;
}

export function dashboardPage(v: DashboardView): string {
  const body =
    `<h1>GitHub triage</h1>` +
    `<p class="muted">Generated ${escapeHtml(v.generatedAt)}</p>` +
    section('Open pings', v.openPings.map(openPingLi), 'Nothing open.') +
    section('Branches &amp; CI', v.branches.map(branchLi), 'No tracked branches.') +
    section('Recently resolved', v.resolved.map(resolvedLi), 'Nothing resolved recently.');
  return layout('GitHub triage', body);
}

export function researchPage(title: string, contentHtml: string): string {
  return layout(title, `<p><a href="/">&larr; dashboard</a></p><article>${contentHtml}</article>`);
}
