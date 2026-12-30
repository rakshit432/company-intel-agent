import { describe, expect, it } from 'vitest';
import type { Answer } from '../src/judge/answer.js';
import { GeminiJudge, QuotaError } from '../src/judge/gemini.js';
import { ground } from '../src/judge/ground.js';
import type { Signal } from '../src/types.js';

const fact = (id: string, text: string) => ({ id, text, url: `https://x/${id}` });
const signals: Signal[] = [
  { kind: 'website', status: 'ok', facts: [fact('website-1', 'We train clinical language models.')] },
  { kind: 'careers', status: 'ok', facts: [fact('careers-1', 'Open role: Research Scientist, Evaluation')] },
  { kind: 'news', status: 'ok', note: 'matched by name only', facts: [fact('news-1', '2026-11-02: Acme raises $40M')] },
];

const answer = (over: Partial<Answer> = {}): Answer => ({
  criteria: [
    { criterion: 'data_need', score: 2, reasoning: '', evidence: ['website-1'] },
    { criterion: 'domain_depth', score: 2, reasoning: '', evidence: ['website-1'] },
    { criterion: 'active_investment', score: 2, reasoning: '', evidence: ['careers-1'] },
    { criterion: 'ability_to_buy', score: 1, reasoning: '', evidence: ['news-1'] },
  ],
  evidence: [
    { fact_id: 'website-1', quote: 'train clinical language models', why: '', direction: 'for' },
    { fact_id: 'careers-1', quote: 'Research Scientist, Evaluation', why: '', direction: 'for' },
    { fact_id: 'news-1', quote: 'raises $40M', why: '', direction: 'for' },
  ],
  reasoning: 'because', fit: 'strong_fit', confidence: 0.75, follow_up_question: 'Who labels your data?', ...over,
});

describe('ground', () => {
  it('leaves a well supported answer alone', () => {
    const v = ground(answer(), signals, 'm');
    expect(v).toMatchObject({ fit: 'strong_fit', confidence: 0.75, adjustments: [] });
    expect(v.evidence[0]?.url).toBe('https://x/website-1');
  });

  it('drops invented quotes and unknown facts, and lowers confidence with the sources left', () => {
    const v = ground(
      answer({
        evidence: [
          { fact_id: 'website-1', quote: 'train clinical language models', why: '', direction: 'for' },
          { fact_id: 'careers-1', quote: 'hiring 50 annotators', why: '', direction: 'for' },
          { fact_id: 'careers-99', quote: 'Research', why: '', direction: 'for' },
        ],
      }),
      signals,
      'm',
    );
    expect(v.evidence.map((e) => e.factId)).toEqual(['website-1']);
    expect(v.confidence).toBe(0.55);
    expect(v.adjustments).toHaveLength(3);
  });

  it('will not make a call with no surviving evidence', () => {
    const v = ground(answer({ evidence: [] }), signals, 'm');
    expect(v.fit).toBe('insufficient_evidence');
    expect(v.confidence).toBeLessThanOrEqual(0.2);
  });

  it('lowers a strong fit whose data need cites nothing real', () => {
    const base = answer();
    base.criteria[0] = { ...base.criteria[0]!, evidence: ['made-up'] };
    expect(ground(base, signals, 'm').fit).toBe('insufficient_evidence');
  });

  it('caps confidence when only the news was usable', () => {
    const only: Signal[] = [{ kind: 'website', status: 'blocked', facts: [], note: 'HTTP 403' }, signals[2]!];
    const v = ground(answer({ fit: 'not_fit' }), only, 'm');
    expect(v.confidence).toBe(0.35);
  });

  it('does not count the website and careers page as two independent sources', () => {
    const own = answer({ evidence: answer().evidence.slice(0, 2) });
    expect(ground(own, signals, 'm').confidence).toBe(0.55);
  });

  it('never raises the model confidence', () => {
    expect(ground(answer({ confidence: 0.1 }), signals, 'm').confidence).toBe(0.1);
  });
});

describe('GeminiJudge', () => {
  const company = { id: 1, key: 'acme.com', name: 'Acme', website: 'https://acme.com/' };
  const reply = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  const good = () => reply(JSON.stringify(answer()));
  const judgeWith = (replies: (() => Response)[], urls: string[] = []) =>
    new GeminiJudge('key', ['model-a', 'model-b'], async (url) => {
      urls.push(url);
      return replies.shift()!();
    }, 0);
  const tooMany = () => new Response('{}', { status: 429 });

  it('moves to the next model on a rate limit', async () => {
    const urls: string[] = [];
    const v = await judgeWith([tooMany, good], urls).judge(company, signals);
    expect(v.model).toBe('model-b');
    expect(urls.join()).not.toContain('key=');
  });
  it('retries a malformed answer', async () => {
    expect((await judgeWith([() => reply('{oops'), good]).judge(company, signals)).model).toBe('model-a');
  });
  it('reports used up quota separately from other failures', async () => {
    await expect(judgeWith([tooMany, tooMany]).judge(company, signals)).rejects.toBeInstanceOf(QuotaError);
    const broken = () => new Response('{}', { status: 500 });
    await expect(judgeWith([broken, broken, broken, broken]).judge(company, signals)).rejects.not.toBeInstanceOf(QuotaError);
  });
});
