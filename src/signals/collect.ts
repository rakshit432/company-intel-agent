import { errorMessage } from '../net.js';
import type { Company, Signal, SignalKind } from '../types.js';
import type { SiteReader } from './browser.js';
import { collectGitHub } from './github.js';
import { collectHuggingFace } from './huggingface.js';
import { collectNews } from './news.js';

export interface Collector {
  /** Reuses `known` signals and calls `save` as each new one lands. Never throws. */
  collect(company: Company, known: Signal[], save: (s: Signal) => Promise<void>): Promise<Signal[]>;
  close(): Promise<void>;
}

export class SignalCollector implements Collector {
  constructor(
    private readonly site: SiteReader,
    private readonly githubToken?: string,
  ) {}

  async collect(company: Company, known: Signal[], save: (s: Signal) => Promise<void>): Promise<Signal[]> {
    const signals = new Map<SignalKind, Signal>(known.map((s) => [s.kind, s]));
    const add = async (s: Signal) => {
      signals.set(s.kind, s);
      await save(s);
    };

    if (!signals.has('website') || !signals.has('careers')) {
      for (const s of await this.readSite(company)) await add(s);
    }

    // The website is read first because its links tell us which accounts really belong to the company.
    const website = signals.get('website');
    const domain = company.website ? new URL(company.website).hostname.replace(/^www\./, '') : null;
    const guess = domain?.split('.')[0] ?? null;
    const tasks: [SignalKind, () => Promise<Signal>][] = [
      ['news', () => collectNews({ name: company.name, domain })],
      ['github', () => collectGitHub({ linked: linkedAccount(website, 'github.com'), guess, domain, token: this.githubToken })],
      ['huggingface', () => collectHuggingFace({
        linked: linkedAccount(website, 'huggingface.co'),
        githubHandle: linkedAccount(website, 'github.com'),
      })],
    ];
    const results = await Promise.all(
      tasks
        .filter(([kind]) => !signals.has(kind))
        .map(([kind, run]) => run().catch((err): Signal => errorSignal(kind, err))),
    );
    for (const s of results) await add(s);
    return [...signals.values()];
  }

  close(): Promise<void> {
    return this.site.close();
  }

  private async readSite(company: Company): Promise<Signal[]> {
    if (!company.website) {
      const note = 'no usable website in the sheet';
      return [
        { kind: 'website', status: 'empty', facts: [], note },
        { kind: 'careers', status: 'empty', facts: [], note },
      ];
    }
    try {
      const { website, careers } = await this.site.read(company.website);
      return [website, careers];
    } catch (err) {
      return [errorSignal('website', err), errorSignal('careers', err)];
    }
  }
}

function errorSignal(kind: SignalKind, err: unknown): Signal {
  return { kind, status: 'error', facts: [], note: errorMessage(err) };
}

function linkedAccount(website: Signal | undefined, host: string): string | null {
  for (const fact of website?.facts ?? []) {
    const match = fact.text.match(/^The site links to its .+ account: ([^/]+)\/(\S+)$/);
    if (match?.[1] === host) return match[2]!;
  }
  return null;
}
