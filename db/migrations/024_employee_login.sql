-- An employee can have a login (users row) and an account can belong to an
-- employee; both stay optional (the owner may have no payroll, a cleaner no
-- login). One account belongs to at most one employee.
alter table employees
  add column user_id integer unique references users(id) on delete set null;

-- Link the people already entered twice, when the name matches exactly one
-- account and one employee (case and spaces ignored).
update employees e set user_id = u.id
from users u
where lower(trim(u.name)) = lower(trim(e.name))
  and (select count(*) from users u2 where lower(trim(u2.name)) = lower(trim(e.name))) = 1
  and (select count(*) from employees e2 where lower(trim(e2.name)) = lower(trim(e.name))) = 1;
