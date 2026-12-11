-- The till turns pack offers (2 tablets 250 dh instead of 260) into a line
-- discount: 3.846154 %. Two decimals would charge 249.99, so keep six.
alter table sales       alter column discount_pct type numeric(9, 6);
alter table order_lines alter column discount_pct type numeric(9, 6);
