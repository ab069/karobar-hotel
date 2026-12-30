-- The day a room was taken out of use, so the nights before it still count it.
alter table rooms add column closed_on date;
update rooms set closed_on = (select (now() at time zone timezone)::date from settings) where not active;
alter table rooms add check (active = (closed_on is null));
