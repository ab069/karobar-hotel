-- Lets one constraint compare a room id and a range of days. The database's owner may add it.
create extension if not exists btree_gist;

create table room_types (
  id         uuid primary key, -- made by the browser
  branch_id  uuid not null references branches (id),
  name       text not null check (name <> ''),
  price      bigint not null check (price >= 0), -- for one night
  tax_rate   int not null default 0 check (tax_rate between 0 and 100000), -- thousandths of a percent
  sleeps     int not null default 2 check (sleeps between 1 and 50),
  unique (branch_id, name),
  unique (id, branch_id)
);

create table rooms (
  id           uuid primary key, -- made by the browser
  branch_id    uuid not null references branches (id),
  type_id      uuid not null,
  number       text not null check (number <> ''),
  floor        text not null default '',
  active       boolean not null default true,
  state        text not null default 'clean' check (state in ('clean', 'dirty', 'out_of_order')),
  state_reason text not null default '',
  created_at   timestamptz not null default now(),
  unique (branch_id, number),
  foreign key (type_id, branch_id) references room_types (id, branch_id),
  check ((state = 'out_of_order') = (state_reason <> ''))
);

-- Guests are core customers. This holds what only a hotel asks them.
create table guests (
  customer_id uuid primary key references customers (id),
  id_card     text not null default '',
  nationality text not null default '',
  vehicle     text not null default ''
);

create table stays (
  id             uuid primary key, -- made by the browser, so a retry can't book twice
  number         bigint generated always as identity unique,
  branch_id      uuid not null references branches (id),
  customer_id    uuid not null references customers (id),
  status         text not null default 'booked' check (status in ('booked', 'in_house', 'checked_out', 'cancelled', 'no_show')),
  adults         int not null default 1 check (adults between 1 and 50),
  children       int not null default 0 check (children between 0 and 50),
  note           text not null default '',
  reason         text not null default '', -- why it was cancelled, or marked as a no-show
  booked_by      uuid not null references staff (id),
  booked_at      timestamptz not null default now(),
  checked_in_at  timestamptz,
  checked_out_at timestamptz,
  sale_id        uuid unique references sales (id), -- the bill, once checked out
  unique (id, status),
  check ((status in ('in_house', 'checked_out')) = (checked_in_at is not null)),
  check ((status = 'checked_out') = (checked_out_at is not null)),
  check ((status = 'checked_out') = (sale_id is not null)),
  check ((status in ('cancelled', 'no_show')) = (reason <> ''))
);
create index on stays (branch_id) where status in ('booked', 'in_house');
create index on stays (customer_id);

-- Which room a stay has on which nights, and for how much. A guest who moves, or whose price changes, gets a new row
-- from that night on, so nights already slept keep their room and price. from_day is the first night, to_day the morning they leave.
create table stay_rooms (
  id       uuid primary key default uuidv7(),
  stay_id  uuid not null,
  status   text not null, -- always the stay's own, so the constraint below can see it
  room_id  uuid not null references rooms (id),
  from_day date not null,
  to_day   date not null,
  price    bigint not null check (price >= 0), -- agreed for one night
  tax_rate int not null check (tax_rate between 0 and 100000),
  latest   boolean not null default true, -- the room they have now
  foreign key (stay_id, status) references stays (id, status) on update cascade,
  check (to_day > from_day),
  -- A room can't be promised to two guests on one night. One may leave and the next arrive on the same day.
  constraint one_stay_per_night exclude using gist (room_id with =, daterange(from_day, to_day) with &&)
    where (status in ('booked', 'in_house'))
);
create index on stay_rooms (stay_id);
create index on stay_rooms (to_day);
create unique index one_latest_room on stay_rooms (stay_id) where latest;
-- Holds even when the last guest stays past their departure day.
create unique index one_party_per_room on stay_rooms (room_id) where latest and status = 'in_house';

create table stay_extras (
  id         uuid primary key, -- made by the browser
  position   bigint generated always as identity,
  stay_id    uuid not null references stays (id),
  item_id    uuid not null references items (id),
  name       text not null,
  unit       text not null,
  qty        bigint not null check (qty > 0),
  price      bigint not null check (price >= 0), -- as it was when added
  tax_rate   int not null,
  added_by   uuid not null references staff (id),
  added_at   timestamptz not null default now(),
  removed_at timestamptz
);
create index on stay_extras (stay_id);
