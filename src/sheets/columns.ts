import type { CompanyState } from '../db/store.js';
import { clip } from '../signals/extract.js';
import { companyKey, normalizeWebsite } from '../net.js';

export const INPUT_COLUMNS = ['Company', 'Website'] as const;
export const OUTPUT_COLUMNS = [
  'Status',
  'Fit',
  'Confidence',
  'Reasoning',
  'Evidence',
  'Follow-up question',
  'Last checked (UTC)',
] as const;
export const ALL_COLUMNS = [...INPUT_COLUMNS, ...OUTPUT_COLUMNS];
export type OutputColumn = (typeof OUTPUT_COLUMNS)[number];

export interface SheetRow {
  /** 1-based row number, as shown in Google Sheets. */
  row: number;
  key: string;
  name: string;
  website: string | null;
  current: Record<OutputColumn, string>;
}

export interface CellWrite {
  row: number;
  column: OutputColumn;
  value: string;
}

/** Finds columns by header name, so people can reorder or add columns freely. */
export function mapHeader(header: string[]): Map<string, number> {
  const map = new Map<string, number>();
  header.forEach((cell, i) => {
    const match = ALL_COLUMNS.find((c) => c.toLowerCase() === cell.trim().toLowerCase());
    if (match && !map.has(match)) map.set(match, i);
  });
  return map;
}

export function parseRows(values: string[][]): SheetRow[] {
  const header = mapHeader(values[0] ?? []);
  const cell = (row: string[], column: string) => {
    const index = header.get(column);
    return index === undefined ? '' : String(row[index] ?? '').trim();
  };
  const rows: SheetRow[] = [];
  values.slice(1).forEach((raw, i) => {
    const website = normalizeWebsite(cell(raw, 'Website'));
    const name = cell(raw, 'Company').slice(0, 120) || (website ? new URL(website).host : '');
    if (!name) return;
    rows.push({
      row: i + 2,
      key: companyKey(name, website),
      name,
      website,
      current: Object.fromEntries(OUTPUT_COLUMNS.map((c) => [c, cell(raw, c)])) as SheetRow['current'],
    });
  });
  return rows;
}

const FIT_LABEL = {
  strong_fit: 'Strong fit',
  possible_fit: 'Possible fit',
  not_fit: 'Not a fit',
  insufficient_evidence: 'Not enough evidence',
} as const;

const STATUS_LABEL = { pending: 'Queued', working: 'Working', done: 'Done', retrying: 'Retrying' } as const;

export function outputCells(state: CompanyState): Record<OutputColumn, string> {
  const v = state.verdict;
  const status = STATUS_LABEL[state.status];
  return {
    Status: state.status === 'retrying' && state.lastError ? `${status}: ${clip(state.lastError, 120)}` : status,
    Fit: v ? FIT_LABEL[v.fit] : '',
    Confidence: v ? `${Math.round(v.confidence * 100)}%` : '',
    Reasoning: v?.reasoning ?? '',
    Evidence: v
      ? v.evidence
          .map((e) => `${e.direction === 'for' ? '+' : '-'} "${e.quote}" (${e.source}: ${e.url})`)
          .join('\n')
      : '',
    'Follow-up question': v?.followUpQuestion ?? '',
    'Last checked (UTC)': state.lastJudgedAt
      ? state.lastJudgedAt.toISOString().slice(0, 16).replace('T', ' ')
      : '',
  };
}

/** Only cells whose text differs, so a rerun with nothing new writes nothing. */
export function diffRows(rows: SheetRow[], states: CompanyState[]): CellWrite[] {
  const byKey = new Map(states.map((s) => [s.key, s]));
  return rows.flatMap((r) => {
    const state = byKey.get(r.key);
    if (!state) return [];
    const wanted = outputCells(state);
    return OUTPUT_COLUMNS.filter((c) => wanted[c].trim() !== r.current[c]).map((column) => ({
      row: r.row,
      column,
      value: wanted[column],
    }));
  });
}
