import { z } from 'zod';
import { CRITERIA } from '../types.js';

export const answerSchema = z.object({
  criteria: z
    .array(
      z.object({
        criterion: z.enum(CRITERIA),
        score: z.number().int().min(0).max(2),
        reasoning: z.string(),
        evidence: z.array(z.string()),
      }),
    )
    .refine((list) => CRITERIA.every((c) => list.filter((x) => x.criterion === c).length === 1), {
      message: 'each criterion must appear exactly once',
    }),
  evidence: z.array(
    z.object({
      fact_id: z.string(),
      quote: z.string(),
      why: z.string(),
      direction: z.enum(['for', 'against']),
    }),
  ),
  reasoning: z.string().min(1),
  fit: z.enum(['strong_fit', 'possible_fit', 'not_fit', 'insufficient_evidence']),
  confidence: z.number().min(0).max(1),
  follow_up_question: z.string().min(1),
});

export type Answer = z.infer<typeof answerSchema>;

const string = { type: 'string' };
const list = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/**
 * The same shape as JSON Schema, for the models. They fill keys in this order, so the scores and
 * evidence come before the call: the model argues first and decides second.
 */
export const jsonSchema = object({
  criteria: list(
    object({
      criterion: { type: 'string', enum: [...CRITERIA] },
      evidence: list(string),
      reasoning: string,
      score: { type: 'integer' },
    }),
  ),
  evidence: list(
    object({ fact_id: string, quote: string, why: string, direction: { type: 'string', enum: ['for', 'against'] } }),
  ),
  reasoning: string,
  fit: { type: 'string', enum: ['strong_fit', 'possible_fit', 'not_fit', 'insufficient_evidence'] },
  confidence: { type: 'number' },
  follow_up_question: string,
});
