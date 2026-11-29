-- Packaging (grand sac, petit sac, boîte, ruban…): bought, handed out with
-- the sales, never sold on its own — a charge, not goods. It is followed by
-- an inventory each month:
--   opening stock (counted, or the previous month's closing)
--   + deliveries received during the month
--   − closing stock counted at the end of the month
--   = what was used, valued at the month's weighted average cost (CMUP).
create table packaging_items (
  id         serial primary key,
  name       text not null unique check (name <> ''),
  unit       text not null default 'pièce' check (unit <> ''),
  -- Default cost of one unit; updated by each delivery.
  unit_cost  numeric(12, 4) not null default 0 check (unit_cost >= 0),
  active     boolean not null default true,
  notes      text,
  created_at timestamptz not null default now()
);

create table packaging_receipts (
  id         serial primary key,
  date       date not null,
  item_id    integer not null references packaging_items(id) on delete cascade,
  qty        numeric(12, 3) not null check (qty > 0),
  unit_cost  numeric(12, 4) not null check (unit_cost >= 0),
  supplier   text,
  notes      text,
  created_by integer references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on packaging_receipts (date);
create index on packaging_receipts (item_id, date);

-- One row per item and month (month = its first day).
create table packaging_counts (
  id           serial primary key,
  month        date not null check (extract(day from month) = 1),
  item_id      integer not null references packaging_items(id) on delete cascade,
  opening_qty  numeric(12, 3) check (opening_qty >= 0),
  -- Unit cost of the opening stock: the previous month's average cost when
  -- the count was saved, else the item's cost.
  opening_cost numeric(12, 4) check (opening_cost >= 0),
  closing_qty  numeric(12, 3) check (closing_qty >= 0),
  updated_by   integer references users(id) on delete set null,
  updated_at   timestamptz not null default now(),
  unique (month, item_id)
);
