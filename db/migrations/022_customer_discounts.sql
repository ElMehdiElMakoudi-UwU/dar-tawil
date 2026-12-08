-- A customer's negotiated discount on a product, in % of its price. The till
-- puts it on the sale line when the sale goes on that customer's account; the
-- line keeps its own discount_pct, so later changes don't rewrite past sales.
create table customer_discounts (
  customer_id integer not null references customers(id) on delete cascade,
  product_id  integer not null references products(id) on delete cascade,
  pct         numeric(5, 2) not null check (pct > 0 and pct <= 100),
  primary key (customer_id, product_id)
);
