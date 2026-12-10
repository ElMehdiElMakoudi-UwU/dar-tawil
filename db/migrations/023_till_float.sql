-- The change float (fond de caisse) the manager leaves in the till, and the
-- cash paid out of the till during the day. At the close the cashier counts
-- everything in the drawer, float included:
--
--   expected = opening float + cash sales − till expenses
--   gap      = counted − expected
--   handed to the manager = counted − float left
--
-- The opening float is the float left at the previous close (or the standard
-- float, setting 'standard_float'). Days counted before this keep opening 0
-- and no float left, so their gaps don't change.
alter table cash_counts
  add column opening    numeric(12, 2) not null default 0 check (opening >= 0),
  add column float_left numeric(12, 2) check (float_left >= 0);

-- Paid out of the till by the cashier (bags, a delivery…). Only for the cash
-- check: the manager still books the month's total as one expense, so these
-- never reach the P&L themselves.
create table till_expenses (
  id          serial primary key,
  date        date not null,
  amount      numeric(12, 2) not null check (amount > 0),
  description text not null,
  created_by  integer references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index on till_expenses (date);
