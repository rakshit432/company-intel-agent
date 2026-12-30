import { JWT } from 'google-auth-library';
import type { Config } from '../config.js';
import { fetchWithTimeout, sleep } from '../net.js';
import { ALL_COLUMNS, mapHeader, parseRows, type CellWrite, type SheetRow } from './columns.js';

export interface CompanySheet {
  read(): Promise<SheetRow[]>;
  write(cells: CellWrite[]): Promise<void>;
}

const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

export function columnLetter(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

export function parseServiceAccount(raw: string): { client_email: string; private_key: string } {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  let key;
  try {
    key = JSON.parse(text);
  } catch {
    // Swallow the parser's message: it quotes the input, which here is a private key.
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is neither JSON nor base64 encoded JSON');
  }
  if (!key?.client_email || !key?.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON has no client_email or private_key');
  }
  return key;
}

export class GoogleCompanySheet implements CompanySheet {
  private header = new Map<string, number>();

  constructor(
    private readonly sheetId: string,
    private readonly tab: string | undefined,
    private readonly getToken: () => Promise<string>,
    private readonly request: typeof fetchWithTimeout = fetchWithTimeout,
  ) {}

  static fromConfig(config: Config): GoogleCompanySheet {
    const key = parseServiceAccount(config.GOOGLE_SERVICE_ACCOUNT_JSON);
    const jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: [SCOPE] });
    return new GoogleCompanySheet(config.GOOGLE_SHEET_ID, config.GOOGLE_SHEET_TAB, async () => {
      const { token } = await jwt.getAccessToken();
      if (!token) throw new Error('Google returned no access token');
      return token;
    });
  }

  async read(): Promise<SheetRow[]> {
    const data = await this.call('GET', `/values/${encodeURIComponent(this.range('A1:Z1000'))}`);
    let values: string[][] = data.values ?? [];
    this.header = mapHeader(values[0] ?? []);
    const missing = ALL_COLUMNS.filter((c) => !this.header.has(c));
    if (missing.length > 0) {
      values = await this.addHeaders(values, missing);
    }
    return parseRows(values);
  }

  async write(cells: CellWrite[]): Promise<void> {
    if (cells.length === 0) return;
    await this.call('POST', '/values:batchUpdate', {
      // RAW keeps scraped text as text. USER_ENTERED would run anything starting with "=".
      valueInputOption: 'RAW',
      data: cells.map((c) => ({
        range: this.range(`${columnLetter(this.header.get(c.column)!)}${c.row}`),
        values: [[c.value]],
      })),
    });
  }

  private async addHeaders(values: string[][], missing: string[]): Promise<string[][]> {
    const header = [...(values[0] ?? [])];
    const start = header.length;
    if (start + missing.length > 26) throw new Error('No room for the result columns before column Z');
    header.push(...missing);
    await this.call('POST', '/values:batchUpdate', {
      valueInputOption: 'RAW',
      data: [{ range: this.range(`${columnLetter(start)}1`), values: [missing] }],
    });
    this.header = mapHeader(header);
    return [header, ...values.slice(1)];
  }

  private range(a1: string): string {
    if (!this.tab) return a1;
    return `'${this.tab.replace(/'/g, "''")}'!${a1}`;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async call(method: string, path: string, body?: unknown, attempt = 1): Promise<any> {
    const res = await this.request(`${API}/${this.sheetId}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.getToken()}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(1000 * 2 ** attempt);
      return this.call(method, path, body, attempt + 1);
    }
    if (!res.ok) {
      const detail = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(`Google Sheets ${res.status}: ${detail?.error?.message ?? res.statusText}`);
    }
    return res.json();
  }
}
