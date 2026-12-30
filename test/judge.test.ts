import { describe, expect, it } from 'vitest';
import type { Answer } from '../src/judge/answer.js';
import { FallbackJudge, QuotaError } from '../src/judge/judge.js';
import { geminiModel, groqModel, openRouterModel } from '../src/judge/models.js';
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

describe('FallbackJudge', () => {
  const company = { id: 1, key: 'acme.com', name: 'Acme', website: 'https://acme.com/' };
  const text = JSON.stringify(answer());
  const gemini = (t = text) => Response.json({ candidates: [{ content: { parts: [{ text: t }] } }] });
  const chat = () => Response.json({ choices: [{ message: { content: text } }] });
  const tooMany = () => new Response('{}', { status: 429 });
  const broken = () => new Response('{}', { status: 500 });

  /** Gemini, then Groq, then OpenRouter, answering with `replies` in order. */
  const judgeWith = (replies: (() => Response)[], calls: { url: string; init: any }[] = []) => {
    const request = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return replies.shift()!();
    };
    return new FallbackJudge([geminiModel('k1', 'g', request), groqModel('k2', 'q', request), openRouterModel('k3', 'o:free', request)], 0);
  };

  it('moves across providers when they are rate limited', async () => {
    const calls: { url: string; init: any }[] = [];
    // OpenRouter reports an upstream limit inside a 200 answer.
    const hidden = () => Response.json({ error: { code: 429, message: 'upstream' } });
    expect((await judgeWith([tooMany, chat]).judge(company, signals)).model).toBe('groq/q');
    expect((await judgeWith([tooMany, tooMany, chat], calls).judge(company, signals)).model).toBe('openrouter/o:free');
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['generativelanguage.googleapis.com', 'api.groq.com', 'openrouter.ai']);
    expect(calls[1]!.init.headers.authorization).toBe('Bearer k2');
    expect(JSON.parse(calls[2]!.init.body)).toMatchObject({ model: 'o:free', provider: { require_parameters: true } });
    await expect(judgeWith([tooMany, tooMany, hidden]).judge(company, signals)).rejects.toBeInstanceOf(QuotaError);
  });
  it('does not ask an overloaded model again for the next company', async () => {
    const calls: { url: string; init: any }[] = [];
    const judge = judgeWith([broken, broken, chat, chat], calls);
    await judge.judge(company, signals);
    await judge.judge(company, signals);
    expect(calls.map((c) => new URL(c.url).host.split('.')[0])).toEqual(['generativelanguage', 'generativelanguage', 'api', 'api']);
  });
  it('retries a malformed answer', async () => {
    expect((await judgeWith([() => gemini('{oops'), () => gemini()]).judge(company, signals)).model).toBe('gemini/g');
  });
  it('does not call it a quota problem when something else is broken', async () => {
    const all = judgeWith([broken, broken, tooMany, broken, broken]).judge(company, signals);
    await expect(all).rejects.toThrow('every LLM failed');
    await expect(all).rejects.not.toBeInstanceOf(QuotaError);
  });
});
