-- Each account's back-office language, applied to the device at sign-in.
-- The FR | عربي switch still changes it for that device until the next sign-in.
alter table users add column lang text not null default 'fr' check (lang in ('fr', 'ar'));
