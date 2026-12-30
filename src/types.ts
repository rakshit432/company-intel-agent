export type SignalKind = 'website' | 'careers' | 'news' | 'github' | 'huggingface';
export type SignalStatus = 'ok' | 'empty' | 'blocked' | 'error';

export interface Fact {
  /** Short id the model has to cite, e.g. "website-3". */
  id: string;
  text: string;
  url: string;
}

export interface Signal {
  kind: SignalKind;
  status: SignalStatus;
  facts: Fact[];
  /** Why it is not ok, or a caveat such as "matched by name only". */
  note?: string;
}

export interface Company {
  id: number;
  key: string;
  name: string;
  website: string | null;
}

export type FitCall = 'strong_fit' | 'possible_fit' | 'not_fit' | 'insufficient_evidence';
export const CRITERIA = ['data_need', 'domain_depth', 'active_investment', 'ability_to_buy'] as const;
export type Criterion = (typeof CRITERIA)[number];

export interface CriterionScore {
  criterion: Criterion;
  score: number;
  reasoning: string;
  evidence: string[];
}

export interface Evidence {
  factId: string;
  quote: string;
  why: string;
  direction: 'for' | 'against';
  url: string;
  source: SignalKind;
}

export interface Verdict {
  fit: FitCall;
  confidence: number;
  modelConfidence: number;
  reasoning: string;
  criteria: CriterionScore[];
  evidence: Evidence[];
  followUpQuestion: string;
  /** Every adjustment the code made to the model's answer. */
  adjustments: string[];
  model: string;
}
