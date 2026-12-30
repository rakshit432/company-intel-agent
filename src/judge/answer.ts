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

const string = { type: 'STRING' };
const list = (items: object) => ({ type: 'ARRAY', items });
const object = (properties: Record<string, object>) => ({
  type: 'OBJECT',
  properties,
  required: Object.keys(properties),
  // Scores and evidence come before the call, so the model argues first and decides second.
  propertyOrdering: Object.keys(properties),
});

/** The same shape in Gemini's schema dialect. */
export const geminiSchema = object({
  criteria: list(
    object({
      criterion: { type: 'STRING', enum: [...CRITERIA] },
      evidence: list(string),
      reasoning: string,
      score: { type: 'INTEGER' },
    }),
  ),
  evidence: list(
    object({ fact_id: string, quote: string, why: string, direction: { type: 'STRING', enum: ['for', 'against'] } }),
  ),
  reasoning: string,
  fit: { type: 'STRING', enum: ['strong_fit', 'possible_fit', 'not_fit', 'insufficient_evidence'] },
  confidence: { type: 'NUMBER' },
  follow_up_question: string,
});
