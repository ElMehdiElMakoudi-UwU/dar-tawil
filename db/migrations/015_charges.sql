-- The shop's standing charges, for the break-even page. Unlike expenses
-- (what was actually paid, day by day), this is the model of what running
-- the shop costs:
--   fixed    — the same whatever is sold (rent, internet, insurance…),
--              an amount per month, quarter or year;
--   variable — grows with sales (card fees, delivery commission,
--              packaging…), a percentage of revenue.
create table charges (
  id         serial primary key,
  name       text not null check (name <> ''),
  kind       text not null check (kind in ('fixed', 'variable')),
  amount     numeric(12, 2) check (amount >= 0),
  period     text not null default 'month' check (period in ('month', 'quarter', 'year')),
  rate       numeric(6, 3) check (rate >= 0 and rate < 100),
  notes      text,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  check ((kind = 'fixed' and amount is not null) or (kind = 'variable' and rate is not null))
);
