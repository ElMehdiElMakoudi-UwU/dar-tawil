-- A charge can apply from a month and/or until a month (a new rent, an
-- insurance that ended), so the break-even of a past month uses the charges
-- of that month. Null means no limit.
alter table charges
  add column start_month text check (start_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  add column end_month   text check (end_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  add constraint charges_months_check check (start_month is null or end_month is null or start_month <= end_month);
