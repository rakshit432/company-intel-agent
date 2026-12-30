import type { CriterionScore, Evidence, FitCall, Signal, Verdict } from '../types.js';
import type { Answer } from './answer.js';

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\s…]+/g, ' ')
    .trim()
    .replace(/^["']+|["'.]+$/g, '');

const CAP_BY_SOURCES = [0.2, 0.55, 0.75, 0.9];

/**
 * Checks the model's answer against the facts it was given. The model can only be made more
 * cautious here, never more positive, and every change is recorded in `adjustments`.
 */
export function ground(answer: Answer, signals: Signal[], model: string): Verdict {
  const facts = new Map(signals.flatMap((s) => s.facts.map((f) => [f.id, { ...f, signal: s }] as const)));
  const adjustments: string[] = [];

  const evidence: Evidence[] = [];
  for (const e of answer.evidence) {
    const fact = facts.get(e.fact_id);
    const quote = squash(e.quote);
    if (!fact) {
      adjustments.push(`dropped evidence citing unknown fact "${e.fact_id.slice(0, 40)}"`);
    } else if (quote.length < 3 || !squash(fact.text).includes(quote)) {
      adjustments.push(`dropped a quote that is not in ${fact.id}`);
    } else {
      evidence.push({
        factId: fact.id,
        quote: e.quote.trim(),
        why: e.why,
        direction: e.direction,
        url: fact.url,
        source: fact.signal.kind,
      });
    }
  }

  const criteria: CriterionScore[] = answer.criteria.map((c) => {
    const cited = c.evidence.filter((id) => facts.has(id));
    if (c.score > 0 && cited.length === 0) {
      adjustments.push(`${c.criterion} lowered from ${c.score} to 0, no valid fact cited`);
      return { ...c, score: 0, evidence: cited };
    }
    return { ...c, evidence: cited };
  });

  const need = criteria.find((c) => c.criterion === 'data_need')!.score;
  const total = criteria.reduce((sum, c) => sum + c.score, 0);
  let fit: FitCall = answer.fit;
  const lower = (to: FitCall, why: string) => {
    adjustments.push(`${fit} lowered to ${to}, ${why}`);
    fit = to;
  };
  if (fit !== 'insufficient_evidence' && evidence.length === 0) {
    lower('insufficient_evidence', 'no evidence survived checking');
  }
  if (fit === 'strong_fit' && (need < 2 || total < 6)) {
    lower('possible_fit', `scores are data_need ${need}/2 and ${total}/8 overall`);
  }
  if (fit === 'possible_fit' && need === 0) {
    lower('insufficient_evidence', 'nothing supports a data need');
  }

  // The website and the careers page are both the company talking about itself, so they count once.
  const used = new Set(evidence.map((e) => (e.source === 'careers' ? 'website' : e.source)));
  let cap = CAP_BY_SOURCES[Math.min(used.size, 3)]!;
  let why = `${used.size} independent source${used.size === 1 ? '' : 's'} cited`;
  const limit = (value: number, reason: string) => {
    if (value < cap) [cap, why] = [value, reason];
  };
  if (signals.find((s) => s.kind === 'website')?.status !== 'ok') {
    limit(0.5, "the company's own site could not be read");
  }
  // News is matched on the name, and a note on Hugging Face means the account was guessed.
  const confirmed = evidence.some((e) => e.source !== 'news' && !facts.get(e.factId)!.signal.note);
  if (evidence.length > 0 && !confirmed) limit(0.35, 'all evidence is matched by name only');
  if (fit === 'insufficient_evidence') limit(0.3, 'the evidence does not settle the call');

  const confidence = Math.min(answer.confidence, cap);
  if (confidence < answer.confidence) {
    adjustments.push(`confidence capped from ${answer.confidence.toFixed(2)} to ${cap.toFixed(2)}, ${why}`);
  }

  return {
    fit,
    confidence,
    modelConfidence: answer.confidence,
    reasoning: answer.reasoning.trim(),
    criteria,
    evidence,
    followUpQuestion: answer.follow_up_question.trim(),
    adjustments,
    model,
  };
}
