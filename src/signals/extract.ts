import type { Fact, SignalKind } from '../types.js';

export interface PageContent {
  url: string;
  title: string;
  description: string;
  blocks: string[];
  links: { text: string; href: string }[];
  hasPasswordField: boolean;
}

const RELEVANT =
  /\b(ai|a\.i\.|llms?|models?|train(ed|ing)?|fine-?tun\w*|agents?|machine learning|deep learning|research\w*|evaluat\w*|benchmarks?|data(sets?)?|robot\w*|enterprise|customers?|clients?|funding|series [a-e]|raised|clinical|legal|financ\w*|healthcare|accuracy|annotat\w*|label(l?ing)?)\b/i;

const AI_ROLE =
  /\b(ai|ml|llm|nlp|machine learning|deep learning|research (scientist|engineer|lead)|applied scientist|data scientist|computer vision|annotat\w*|evals?|evaluation|post-?training|pre-?training|reinforcement|rlhf|human data|data (labeling|labelling|quality|operations))\b/i;

// "Sales Specialist, Document AI" is not a sign of model work.
const SALES_ROLE = /\b(sales|account (executive|manager)|marketing|recruiter|partnerships?|business development)\b/i;

const ROLE_TITLE =
  /\b(engineer|scientist|researcher|analyst|manager|designer|director|developer|specialist|annotator|linguist|counsel|recruiter|architect|intern|executive|head of|lead|officer|associate|consultant|representative)\b/i;

export const clip = (text: string, max = 300) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export function toFacts(kind: SignalKind, items: { text: string; url: string }[]): Fact[] {
  return items.map((item, i) => ({ id: `${kind}-${i + 1}`, text: clip(item.text), url: item.url }));
}

export function blockedReason(status: number, page: PageContent): string | null {
  if ([401, 403, 407, 429, 451].includes(status)) return `site answered HTTP ${status}`;
  const opening = `${page.title} ${page.blocks.slice(0, 5).join(' ')}`;
  if (
    /just a moment|verify(ing)? (that )?you are (a )?human|are you a robot|attention required|access denied|enable javascript and cookies/i.test(
      opening,
    )
  ) {
    return 'site shows a bot check, not bypassed';
  }
  if (page.hasPasswordField && page.blocks.length < 8) return 'site is behind a login, not bypassed';
  return null;
}

/** The opening of the page says what the company is; after that keep only lines that bear on fit. */
export function websiteFacts(page: PageContent): Fact[] {
  const items = [page.title, page.description].filter(Boolean).map((text) => ({ text, url: page.url }));
  const opening = page.blocks.slice(0, 8);
  const relevant = page.blocks.slice(8).filter((b) => RELEVANT.test(b)).slice(0, 14);
  for (const text of [...opening, ...relevant]) items.push({ text, url: page.url });
  for (const [host, label] of [['github.com', 'GitHub'], ['huggingface.co', 'Hugging Face']] as const) {
    const handle = findHandle(page.links.map((l) => l.href), host);
    if (handle) items.push({ text: `The site links to its ${label} account: ${host}/${handle}`, url: page.url });
  }
  return toFacts('website', items);
}

const NOT_ACCOUNTS = new Set([
  'about', 'apps', 'blog', 'collections', 'contact', 'customer-stories', 'datasets', 'docs', 'enterprise', 'features', 'join',
  'login', 'marketplace', 'models', 'orgs', 'papers', 'pricing', 'security', 'settings', 'signup', 'site', 'spaces', 'sponsors',
  'tasks', 'topics',
]);

export function findHandle(hrefs: string[], host: string): string | null {
  const counts = new Map<string, number>();
  for (const href of hrefs) {
    const match = href.match(/^https?:\/\/(?:www\.)?([^/]+)\/([\w.-]+)/i);
    if (!match || match[1]!.toLowerCase() !== host || NOT_ACCOUNTS.has(match[2]!.toLowerCase())) continue;
    counts.set(match[2]!, (counts.get(match[2]!) ?? 0) + 1);
  }
  // A homepage may also link to somebody else's repo once; its own account comes up most.
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const JOB_BOARDS =
  /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|myworkdayjobs\.com|keka\.com|breezy\.hr)/i;

function sameSite(a: string, b: string): boolean {
  const strip = (u: string) => new URL(u).hostname.replace(/^www\./, '');
  const [x, y] = [strip(a), strip(b)];
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

export function careersLink(page: PageContent): string | null {
  const usable = page.links.filter((l) => /^https?:/.test(l.href));
  const match =
    usable.find(
      (l) =>
        (sameSite(l.href, page.url) || JOB_BOARDS.test(l.href)) &&
        (/^(careers?|jobs|join us|join our team|we.re hiring|work with us|open roles|open positions)\b/i.test(l.text) ||
          /\/(careers?|jobs)\/?([?#]|$)/i.test(l.href)),
    ) ?? usable.find((l) => JOB_BOARDS.test(l.href));
  return match?.href ?? null;
}

/** Many careers pages are a pitch with an "Open roles" button that leads to the real list. */
export function jobListLink(page: PageContent): string | null {
  const match = page.links.find(
    (l) =>
      /^https?:/.test(l.href) &&
      l.href.split('#')[0] !== page.url.split('#')[0] &&
      (JOB_BOARDS.test(l.href) ||
        (sameSite(l.href, page.url) &&
          /(open|view|see|all|current|explore|browse).{0,12}(roles|positions|jobs|openings|opportunities)/i.test(l.text))),
  );
  return match?.href ?? null;
}

export function roleTitles(page: PageContent): string[] {
  const seen = new Map<string, string>();
  for (const raw of [...page.links.map((l) => l.text), ...page.blocks]) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text.length < 6 || text.length > 110 || !ROLE_TITLE.test(text) || /[.!?]$/.test(text)) continue;
    if (!seen.has(text.toLowerCase())) seen.set(text.toLowerCase(), text);
  }
  // Job boards often show a title twice, once with its location and contract type appended.
  const kept: string[] = [];
  for (const title of [...seen.values()].sort((a, b) => a.length - b.length)) {
    if (!kept.some((k) => title.toLowerCase().startsWith(k.toLowerCase()))) kept.push(title);
  }
  return [...seen.values()].filter((t) => kept.includes(t));
}

export function careersFacts(titles: string[], url: string): Fact[] {
  const isAiRole = (t: string) => AI_ROLE.test(t) && !SALES_ROLE.test(t);
  const aiRoles = titles.filter(isAiRole);
  const others = titles.filter((t) => !isAiRole(t));
  const items = [
    { text: `Careers page lists ${titles.length} role titles, ${aiRoles.length} of them in AI, ML or data work`, url },
    ...aiRoles.slice(0, 12).map((t) => ({ text: `Open role: ${t}`, url })),
  ];
  if (others.length > 0) items.push({ text: `Other open roles include: ${others.slice(0, 6).join('; ')}`, url });
  return toFacts('careers', items);
}
