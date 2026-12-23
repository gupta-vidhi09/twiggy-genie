import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const read = (path: string) => readFile(path, 'utf8');

const restaurantSql = `
insert into restaurants
select id, name, city, cuisine, description, lat, lng, rating,
       split_part(open_hours, '-', 1)::time, split_part(open_hours, '-', 2)::time,
       is_open, price_band
from jsonb_to_recordset($1::jsonb) as r(
  id text, name text, city text, cuisine text, description text, lat float8, lng float8,
  rating numeric, open_hours text, is_open boolean, price_band int)
on conflict (id) do update set
  name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
  description = excluded.description, lat = excluded.lat, lng = excluded.lng,
  rating = excluded.rating, opens_at = excluded.opens_at, closes_at = excluded.closes_at,
  is_open = excluded.is_open, price_band = excluded.price_band`;

const dishSql = `
insert into dishes
select * from jsonb_to_recordset($1::jsonb) as d(
  id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
  spice_level int, allergens text[], price int, prep_minutes int, rating numeric)
on conflict (id) do update set
  restaurant_id = excluded.restaurant_id, name = excluded.name, veg_type = excluded.veg_type,
  jain_friendly = excluded.jain_friendly, spice_level = excluded.spice_level,
  allergens = excluded.allergens, price = excluded.price,
  prep_minutes = excluded.prep_minutes, rating = excluded.rating`;

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query(await read('src/db/schema.sql'));
  await client.query('begin');
  await client.query(restaurantSql, [await read('data/restaurants.json')]);
  await client.query(dishSql, [await read('data/dishes.json')]);
  await client.query('commit');
  const { rows } = await client.query(
    'select (select count(*) from restaurants) as restaurants, (select count(*) from dishes) as dishes');
  console.log('Seeded:', rows[0]);
} finally {
  await client.end();
}
