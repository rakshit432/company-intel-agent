# Company intelligence agent

Add a company to a Google Sheet. The agent reads its public footprint, decides whether it is a likely customer for LH2 AI Labs, and writes the verdict back next to it, with the quotes that support it.

- App: https://company-intel-agent-pxot.onrender.com (free hosting, so the first load after a quiet spell takes about a minute)
- Sheet: https://docs.google.com/spreadsheets/d/1NTSylG5U_65XpyfGvrKDPQ92k2vWGY-sRIILdNf98SM/edit

## What "fit" means

LH2 AI Labs sells expert-sourced training data and evaluation environments. A company fits if it **could plausibly buy training data or AI evaluation from LH2 in the next 6 to 12 months**.

The model scores four things from 0 to 2:

| Criterion | 2 points | 0 points |
|---|---|---|
| Data need | Trains, fine-tunes or systematically evaluates its own models | No sign of it |
| Domain depth | Right answers need real experts (medicine, law, finance, science, code) | Generic tasks |
| Active investment | Recent ML hiring, model releases, AI funding | Nothing recent |
| Ability to buy | Evidence of scale, funding or enterprise customers | No evidence |

An AI lab that hires annotators or publishes its own datasets is a customer, not a competitor: those are signs of need. Only a company that sells training data, labeling or evaluation to others counts as a competitor.

- **Strong fit** needs data need at 2/2 and at least 6/8 overall.
- **Possible fit** means there is a reason to talk, with an open question.
- **Not a fit** means the evidence shows no need, or the company is a competitor.
- **Not enough evidence** is a real answer. The agent uses it instead of guessing.

Confidence is how likely the call is to survive a real sales conversation.

## How it works

```mermaid
flowchart LR
  Sheet[(Google Sheet)] -->|new or due rows| Runner
  Cron[Cron, every 5 min] --> Runner
  GH[GitHub Actions, every 30 min] -->|POST /api/runs| Runner
  You[Dashboard button] -->|POST /api/runs| Runner
  Runner --> Browser[Website and careers page<br>Playwright]
  Runner --> APIs[Hacker News, GitHub,<br>Hugging Face APIs]
  Browser --> DB[(Postgres)]
  APIs --> DB
  DB --> LLM[Gemini, Groq or<br>OpenRouter] --> Checks[Evidence checks] --> DB
  DB -->|changed cells only| Sheet
```

### Signals

| Signal | How | Why it says something about fit |
|---|---|---|
| Website | Headless Chromium | What they build, for whom, and whether they train models |
| Careers page | Headless Chromium, follows through to the job board | Hiring for ML, evaluation or annotation is money being spent now |
| Hacker News | Search API | What others say about them. The company's own posts are left out |
| GitHub | REST API | Whether they ship ML code |
| Hugging Face | Hub API | Published models are the most direct sign of training their own |

The browser is needed because many sites, and most job boards, render with JavaScript, so a plain request gets an empty page. It obeys `robots.txt`, and stops at logins and bot checks. The signal is then saved as `blocked`.

GitHub and Hugging Face accounts are taken from links on the company's site. If there is no link, the name is guessed from the domain. A guessed GitHub account is ignored unless its profile links back to the company. On Hugging Face, the only other name tried is the company's own GitHub name, and that is noted on the signal.

### Keeping the verdict grounded

Each collected fact has an id, and the model must cite ids with word-for-word quotes. Code then checks the answer (`src/judge/ground.ts`):

- A quote that is not in the cited fact is dropped. So is a score that cites nothing real.
- Confidence is capped by the number of independent sources left: 0.55 for one, 0.75 for two, 0.9 for three or more. The website and careers page count as one, because both are the company talking about itself.
- The cap is lower if the site could not be read, or if everything was matched by name only.
- These checks can only make a verdict more cautious. Each change is saved and shown on the dashboard.

### When things fail

| Problem | What happens |
|---|---|
| A source is down or blocked | Saved on that signal. The verdict uses the rest, with lower confidence |
| Everything fails for one company | It is retried later (5 min, 15 min, 1 h, 6 h, 24 h). Other companies carry on |
| LLM rate limit or outage | Tries the next model, then the next provider: Gemini, Groq, OpenRouter. A model that failed rests for 10 minutes. If all are used up, signals are still collected and reused on the retry |
| Run starts during another run | A unique index in Postgres allows only one. The current run checks the sheet again when it ends |
| The server dies mid-run | Its heartbeat stops, and the next run takes over |
| Rerun with nothing new | Companies are keyed by domain and saved with upserts, so nothing is duplicated, and only changed cells are written |
| Rows sorted or inserted mid-run | Rows are matched by domain, and the sheet is read again just before each write |

The sheet is open to anyone with the link, so its contents are treated as untrusted. URLs that point to private addresses are refused, values are written as plain text so they cannot become formulas, and scraped text is given to the model as data, not instructions.

## API

| Request | Result |
|---|---|
| `POST /api/runs` | Starts a run. Open to everyone, because it only touches rows that are due |
| `POST /api/runs` with `{"force": true}` | Judges up to 10 companies again. Needs `Authorization: Bearer <RUN_TOKEN>` |
| `GET /api/runs`, `/api/runs/:id` | Run history and status |
| `GET /api/companies`, `/api/companies/:id` | Verdicts. The single view includes every signal |
| `GET /healthz` | Checks the database too |

## Setup

**1. Google Sheet.** Make a sheet with `Company` and `Website` in the first row. The other columns are added for you. In Google Cloud, enable the Google Sheets API, create a service account, and download a JSON key. Share the sheet with the service account's email as an editor.

**2. Keys.** Get at least one free LLM key: [Gemini](https://aistudio.google.com/apikey), [Groq](https://console.groq.com/keys) or [OpenRouter](https://openrouter.ai/keys). More keys mean more fallbacks. Copy `.env.example` to `.env` and fill it in. `RUN_TOKEN` can be any random string of 16 characters or more.

**3. Run it.** With Docker, Postgres included:

```bash
docker compose up --build
```

Without Docker, using your own Postgres:

```bash
npm ci
npx playwright install chromium
npm run dev
```

Tables are created on start. Open http://localhost:3000.

**Tests** use a real Postgres and a real browser: create a database called `company_intel_test`, then run `npm test`. Set `TEST_DATABASE_URL` if it isn't on localhost.

**Deploying.** On Render, create a Blueprint from this repo and enter the secrets it asks for. For Supabase, use the session pooler connection string, because Render's free plan has no IPv6. Put its password in `DATABASE_PASSWORD` rather than in the URL, so symbols don't need escaping. Then, in the GitHub repo's Actions settings, add a variable `APP_URL` (no trailing slash). No secret is needed, because the workflow only starts a normal run. The pipeline workflow is skipped until `APP_URL` exists.

## GitHub workflows

- `ci.yml` runs on every push: lint, types, tests, a Docker build, and a check that Chromium starts in the image with 512 MB of memory.
- `pipeline.yml` runs every 30 minutes. It wakes the app, starts a run and waits for the result, so a broken pipeline shows up as a red workflow.

## Why these tools

- **TypeScript and Express.** One language for the browser scripts, the API and the dashboard. The work is mostly waiting on the network, which Node handles well.
- **Playwright** over Puppeteer for its request interception and separate contexts per site. The image has only the headless shell, to stay small.
- **Postgres on Supabase.** Upserts, a unique index as the run lock, and JSON columns for facts. Render's own free Postgres is deleted after 30 days.
- **Plain SQL** over an ORM. There are four tables, and the upserts and the lock are easier to read as SQL.
- **Gemini Flash first, then Groq and OpenRouter.** Free tiers are small, so one provider's daily limit should not stop the pipeline. All three have free models and can return JSON that follows a schema. The model that made each verdict is saved with it.
- **Service account** for the sheet. The server signs in as itself, with access to the sheets shared with it and nothing else.
- **Render** runs the Dockerfile for free. The catch is that it sleeps after 15 idle minutes, which is why GitHub Actions starts the pipeline as well as the internal cron.
- **No agent framework.** The steps are always the same, so a loop is easier to test and debug than a graph.

## Limits, and what I'd change next

- Hacker News leans towards tech companies, so others often have no third-party coverage. Google News would cover more, but its `robots.txt` disallows reading the feed. Next I'd add a licensed news API.
- Companies with common names can match unrelated stories. I'd check that a story links to or describes the right company.
- The rubric and the confidence caps are my judgment. I'd have someone from sales label about 50 companies and tune both against that.
- Only the latest verdict is kept. A history would show when a company starts to become a fit, which is the better moment to contact them.
- Companies are handled one at a time to fit in 512 MB. With more memory I'd use a queue with a few workers.
- With Supabase, the connection is encrypted but its certificate isn't verified (`DATABASE_SSL=no-verify`). I'd bundle Supabase's CA certificate.
