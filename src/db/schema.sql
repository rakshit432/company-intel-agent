create table if not exists companies (
  id               bigint generated always as identity primary key,
  -- Normalised domain, or "name:<name>" when the row has no website.
  key              text not null unique,
  name             text not null,
  website          text,
  status           text not null default 'pending'
                   check (status in ('pending', 'working', 'done', 'retrying')),
  last_error       text,
  attempts         int not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_judged_at   timestamptz,
  created_at       timestamptz not null default now()
);

create table if not exists signals (
  company_id  bigint not null references companies(id) on delete cascade,
  kind        text not null,
  status      text not null check (status in ('ok', 'empty', 'blocked', 'error')),
  note        text,
  facts       jsonb not null default '[]',
  fetched_at  timestamptz not null default now(),
  primary key (company_id, kind)
);

create table if not exists verdicts (
  company_id         bigint primary key references companies(id) on delete cascade,
  fit                text not null
                     check (fit in ('strong_fit', 'possible_fit', 'not_fit', 'insufficient_evidence')),
  confidence         real not null check (confidence between 0 and 1),
  model_confidence   real not null,
  reasoning          text not null,
  criteria           jsonb not null,
  evidence           jsonb not null,
  follow_up_question text not null,
  adjustments        jsonb not null default '[]',
  model              text not null,
  created_at         timestamptz not null default now()
);

create table if not exists runs (
  id            bigint generated always as identity primary key,
  trigger       text not null check (trigger in ('startup', 'schedule', 'manual', 'github')),
  status        text not null default 'running'
                check (status in ('running', 'completed', 'failed', 'abandoned')),
  heartbeat_at  timestamptz not null default now(),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  rows_seen     int not null default 0,
  judged        int not null default 0,
  retrying      int not null default 0,
  rows_synced   int not null default 0,
  error         text
);

-- At most one running run, enforced by the database rather than by app memory.
create unique index if not exists one_running_run on runs (status) where status = 'running';
create index if not exists companies_due on companies (next_attempt_at);

-- Supabase exposes the public schema over its REST API. With RLS on and no policies
-- that API returns nothing, while this app connects as the owner and is unaffected.
alter table companies enable row level security;
alter table signals enable row level security;
alter table verdicts enable row level security;
alter table runs enable row level security;
