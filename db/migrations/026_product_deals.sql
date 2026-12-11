-- Quantity offers on a product, set in /gestion/products, applied by the till
-- as a line discount: [{"qty": 2, "price": 250}, {"qty": 4, "price": 480}].
-- Same format as catalog_packs.deals (019). The till counts together the
-- products of one category sharing a price and offers (every tablet flavour).

alter table products add column deals jsonb not null default '[]';

-- Carry over the tablet offer the till had hard-coded (025).
update products set deals = '[{"qty": 2, "price": 250}, {"qty": 4, "price": 480}]'
where price = 130 and concat(name, ' ', category) ~* '(tablet|tablette|لوح)';
