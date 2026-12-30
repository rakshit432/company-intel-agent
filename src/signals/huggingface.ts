import { fetchWithTimeout } from '../net.js';
import type { Signal } from '../types.js';
import { toFacts } from './extract.js';

interface Entry {
  id: string;
  downloads?: number;
  pipeline_tag?: string;
  createdAt?: string;
}

const LIMIT = 50;

/**
 * Publishing models or datasets is the most direct public sign that a company trains its own.
 * Without a link on the site, the only name worth trying is the one it already uses on GitHub:
 * guessing from the domain found somebody else's account.
 */
export async function collectHuggingFace(
  opts: { linked: string | null; githubHandle: string | null },
  request = fetchWithTimeout,
): Promise<Signal> {
  const handle = opts.linked ?? opts.githubHandle;
  if (!handle) return { kind: 'huggingface', status: 'empty', facts: [], note: 'no Hugging Face account known' };
  const list = async (type: 'models' | 'datasets'): Promise<Entry[]> => {
    const query = new URLSearchParams({ author: handle, sort: 'downloads', direction: '-1', limit: String(LIMIT) });
    const res = await request(`https://huggingface.co/api/${type}?${query}`);
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Hugging Face answered HTTP ${res.status}`);
    return (await res.json()) as Entry[];
  };
  const [models, datasets] = await Promise.all([list('models'), list('datasets')]);
  if (models.length + datasets.length === 0) {
    return { kind: 'huggingface', status: 'empty', facts: [], note: `nothing published under ${handle}` };
  }
  const count = (n: number) => (n === LIMIT ? `${LIMIT} or more` : String(n));
  const describe = (label: string, base: string) => (e: Entry) => ({
    text: `${label} ${e.id}${e.pipeline_tag ? ` (${e.pipeline_tag})` : ''}, ${e.downloads ?? 0} downloads in the last month${e.createdAt ? `, created ${e.createdAt.slice(0, 10)}` : ''}`,
    url: `${base}${e.id}`,
  });
  return {
    kind: 'huggingface',
    status: 'ok',
    note: opts.linked ? undefined : `found through its GitHub name "${handle}", not linked from the site`,
    facts: toFacts('huggingface', [
      {
        text: `Hugging Face account ${handle} publishes ${count(models.length)} models and ${count(datasets.length)} datasets`,
        url: `https://huggingface.co/${handle}`,
      },
      ...models.slice(0, 6).map(describe('Model', 'https://huggingface.co/')),
      ...datasets.slice(0, 4).map(describe('Dataset', 'https://huggingface.co/datasets/')),
    ]),
  };
}
