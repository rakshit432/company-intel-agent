const FIT = {
  strong_fit: 'Strong fit',
  possible_fit: 'Possible fit',
  not_fit: 'Not a fit',
  insufficient_evidence: 'Not enough evidence',
};
const CRITERIA = {
  data_need: 'Needs training data',
  domain_depth: 'Needs real experts',
  active_investment: 'Investing in AI now',
  ability_to_buy: 'Able to buy',
};
const SOURCES = {
  website: 'Website (browser)',
  careers: 'Careers page (browser)',
  news: 'Hacker News',
  github: 'GitHub',
  huggingface: 'Hugging Face',
};
const STATUS = { pending: 'Queued', working: 'Working on it now', retrying: 'Will retry' };

const $ = (id) => document.getElementById(id);
let companies = [];
let selected = Number(location.hash.slice(1)) || null;
let shown = '';

// Everything on screen comes from scraped pages or a public sheet, so it only ever goes in as text.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) node.setAttribute(k, v);
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

function link(url, text) {
  return /^https?:\/\//.test(url ?? '') ? el('a', { href: url, target: '_blank', rel: 'noopener nofollow' }, text) : text;
}

async function get(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return res.json();
}

const pct = (n) => `${Math.round(n * 100)}%`;
const time = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function drawList() {
  if (companies.length === 0) {
    $('companies').replaceChildren(el('li', { class: 'soft' }, 'No companies yet. Add a name and website to the sheet, then check it.'));
    return;
  }
  const focused = document.activeElement?.dataset?.id;
  $('companies').replaceChildren(
    ...companies.map((c) => {
      const label =
        c.status === 'done' || (c.verdict && c.status !== 'working')
          ? el('span', { class: `fit ${c.verdict.fit}` }, FIT[c.verdict.fit])
          : el('span', { class: 'soft' }, STATUS[c.status]);
      const row = el('button', { class: 'row', 'data-id': c.id, 'aria-current': String(c.id === selected) },
        el('span', { class: 'name' }, c.name, label),
        el('span', { class: 'domain' }, c.website ? new URL(c.website).host : 'no website given', c.verdict ? `, ${pct(c.verdict.confidence)} confident` : ''));
      row.onclick = () => select(c.id);
      return el('li', {}, row);
    }),
  );
  if (focused) document.querySelector(`[data-id="${focused}"]`)?.focus();
}

function gauge(v) {
  const holder = el('div', { class: `gauge ${v.fit}` });
  const track = el('div', { class: 'track' });
  const kept = v.confidence * 100;
  const cut = (v.modelConfidence - v.confidence) * 100;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const shape = (tag, attrs, parent) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, val] of Object.entries(attrs)) n.setAttribute(k, val);
    parent.append(n);
    return n;
  };
  const pattern = shape('pattern', { id: 'hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, shape('defs', {}, svg));
  shape('rect', { width: 2, height: 6, fill: 'currentColor' }, pattern);
  shape('rect', { class: 'kept', width: `${kept}%`, height: '100%' }, svg);
  if (cut > 0.5) shape('rect', { class: 'cut', x: `${kept}%`, width: `${cut}%`, height: '100%' }, svg);
  track.append(svg);
  holder.append(track, el('p', {}, cut > 0.5
    ? `${pct(v.confidence)} confident. The model said ${pct(v.modelConfidence)}, but the evidence it could cite only supports ${pct(v.confidence)}.`
    : `${pct(v.confidence)} confident.`));
  return holder;
}

function drawDetail(c) {
  const v = c.verdict;
  const parts = [
    el('h2', {}, c.name),
    el('p', { class: 'soft' }, c.website ? link(c.website, new URL(c.website).host) : 'No website given', c.lastJudgedAt ? `, judged ${time(c.lastJudgedAt)}` : ''),
  ];
  if (c.lastError) parts.push(el('p', { class: 'problem' }, `Last attempt failed and will be retried: ${c.lastError}`));
  if (!v) parts.push(el('p', { class: 'reasoning' }, c.status === 'working' ? 'Reading public pages now. This takes about a minute.' : 'No verdict yet.'));
  if (v) {
    parts.push(
      el('p', { class: `fit ${v.fit}`, }, FIT[v.fit]),
      gauge(v),
      el('p', { class: 'reasoning' }, v.reasoning),
      el('h3', {}, 'Ask them this'),
      el('p', { class: 'question' }, v.followUpQuestion),
    );
    if (v.evidence.length) {
      parts.push(el('h3', {}, 'Evidence'), el('ul', { class: 'evidence' }, v.evidence.map((e) =>
        el('li', { class: e.direction }, el('q', {}, e.quote), el('div', {}, e.why),
          el('small', {}, e.direction === 'for' ? 'Supports a fit, from ' : 'Counts against, from ', link(e.url, SOURCES[e.source] ?? e.source))))));
    }
    if (v.criteria.length) {
      parts.push(el('h3', {}, 'How it scored'), el('div', { class: 'criteria' }, v.criteria.map((s) =>
        el('div', {}, el('strong', {}, CRITERIA[s.criterion], el('span', {}, `${s.score}/2`)), el('p', {}, s.reasoning)))));
    }
    if (v.adjustments.length) {
      parts.push(el('h3', {}, 'What the checks changed'), el('ul', {}, v.adjustments.map((a) => el('li', {}, a))));
    }
  }
  if (c.signals.length) {
    parts.push(el('h3', {}, 'Everything that was collected'), el('div', { class: 'sources' }, c.signals.map((s) =>
      el('details', {},
        el('summary', {}, `${SOURCES[s.kind] ?? s.kind}: `, el('span', { class: 'soft' }, s.status === 'ok' ? `${s.facts.length} facts` : s.status, s.note ? `, ${s.note}` : '')),
        el('ul', {}, s.facts.map((f) => el('li', {}, link(f.url, f.id), ` ${f.text}`)))))));
  }
  $('detail').replaceChildren(...parts);
}

function drawRuns(runs) {
  $('runs').replaceChildren(...runs.map((r) =>
    el('tr', { title: r.error }, [time(r.started_at), r.trigger, r.status, r.rows_seen, r.judged, r.retrying].map((x) => el('td', {}, String(x))))));
}

async function select(id) {
  selected = id;
  history.replaceState(null, '', `#${id}`);
  drawList();
  await refreshDetail();
  if (matchMedia('(max-width: 820px)').matches) $('detail').scrollIntoView();
}

async function refreshDetail() {
  if (!selected) return void $('detail').replaceChildren(el('p', { class: 'soft' }, 'Pick a company to see its verdict and the evidence behind it.'));
  const id = selected;
  const detail = await get(`/api/companies/${id}`);
  // Redrawing would close opened sections, so only do it when something changed.
  const next = JSON.stringify(detail);
  if (id !== selected || next === shown) return;
  shown = next;
  drawDetail(detail);
}

/** Says what the last run actually did, so a run that found nothing doesn't look broken. */
function runSummary(run) {
  if (!run) return '';
  const when = `Last checked ${time(run.started_at)}`;
  if (run.status === 'failed') return `${when}. It failed: ${run.error}`;
  if (run.status === 'abandoned') return `${when}. It stopped before finishing.`;
  const judged = run.judged > 0 ? `judged ${run.judged}` : 'nothing new to judge';
  const retrying = run.retrying > 0 ? `, ${run.retrying} to retry` : '';
  return `${when}: ${run.rows_seen} rows in the sheet, ${judged}${retrying}`;
}

let timer;
async function refresh() {
  clearTimeout(timer);
  let running = false;
  try {
    const [list, runs] = await Promise.all([get('/api/companies'), get('/api/runs')]);
    companies = list;
    if (!companies.some((c) => c.id === selected)) selected = (companies.find((c) => c.verdict) ?? companies[0])?.id ?? null;
    running = runs[0]?.status === 'running';
    drawList();
    drawRuns(runs);
    await refreshDetail();
    $('message').textContent = running ? 'Checking the sheet now' : runSummary(runs[0]);
  } catch (err) {
    $('message').textContent = `Could not load: ${err.message}. Trying again shortly.`;
  }
  $('run').disabled = running;
  timer = setTimeout(refresh, running ? 3000 : 15000);
}

$('run').onclick = async () => {
  $('run').disabled = true;
  const res = await fetch('/api/runs', { method: 'POST' }).catch(() => null);
  if (!res?.ok) {
    $('message').textContent = (await res?.json().catch(() => null))?.error ?? 'Could not reach the server. Try again.';
    $('run').disabled = false;
    return;
  }
  await refresh();
};

get('/api/info').then((i) => ($('sheet').href = i.sheetUrl)).catch(() => {});
refresh();
