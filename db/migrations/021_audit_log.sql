-- Who changed what: sensitive edits and deletions (a sale rewritten or
-- removed, a price changed, stock adjusted, a till count overwritten…), so
-- the owner can see after the fact what happened and who did it. The row's
-- data is copied into `detail`, so the entry outlives what it describes.
create table audit_log (
  id      serial primary key,
  at      timestamptz not null default now(),
  user_id integer references users(id) on delete set null,
  action  text not null,
  ref     text,
  detail  jsonb not null default '{}'
);
create index on audit_log (at);
