-- A third kind of charge: an amount that changes from month to month but
-- does not follow sales (ads, extra hands at Ramadan…). Each month's amount
-- is typed in charge_months, or — when the charge is tied to an expense
-- category — read from the expenses logged under it, so nothing is typed twice.
-- The break-even counts it as a fixed charge, at its average over the
-- reference months.
alter table charges
  drop constraint charges_kind_check,
  drop constraint charges_check,
  add column expense_category text,
  add constraint charges_kind_check check (kind in ('fixed', 'variable', 'monthly')),
  add constraint charges_check check (
    (kind = 'fixed' and amount is not null) or
    (kind = 'variable' and rate is not null) or
    (kind = 'monthly' and amount is null and rate is null)
  );

create table charge_months (
  charge_id integer not null references charges(id) on delete cascade,
  month     text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  amount    numeric(12, 2) not null check (amount >= 0),
  primary key (charge_id, month)
);
