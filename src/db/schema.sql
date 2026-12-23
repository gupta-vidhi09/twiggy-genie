create table if not exists restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text not null,  -- untrusted: never send this to the model
  lat double precision not null,
  lng double precision not null,
  rating numeric(2,1) not null,
  opens_at time not null,
  closes_at time not null,    -- earlier than opens_at means it closes after midnight
  is_open boolean not null,
  price_band int not null check (price_band between 1 and 4)
);

create table if not exists dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id),
  name text not null,
  veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level int not null check (spice_level between 0 and 5),
  allergens text[] not null,
  price int not null check (price > 0),
  prep_minutes int not null,
  rating numeric(2,1) not null
);
create index if not exists dishes_restaurant on dishes(restaurant_id);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text unique,            -- null for eval users
  password_hash text,
  diet text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  address text,
  city text not null,
  lat double precision not null,
  lng double precision not null,
  budget int check (budget > 0)
);

create table if not exists api_tokens (
  token_hash text primary key,
  user_id uuid not null references users(id),
  expires_at timestamptz not null
);

create table if not exists carts (
  user_id uuid primary key references users(id),
  restaurant_id text references restaurants(id),
  version int not null default 1
);

create table if not exists cart_items (
  user_id uuid not null references carts(user_id),
  dish_id text not null references dishes(id),
  quantity int not null check (quantity between 1 and 50),
  primary key (user_id, dish_id)
);

create table if not exists confirmations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  cart_version int not null,
  total int not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  restaurant_id text not null references restaurants(id),
  confirmation_id uuid not null unique references confirmations(id),
  items jsonb not null,         -- copy of what was ordered, with prices
  total int not null,
  eta_minutes int not null,
  placed_at timestamptz not null default now(),
  cancelled_at timestamptz
);
