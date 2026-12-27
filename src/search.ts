import crypto from 'node:crypto';
import type pg from 'pg';

export const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

// finds the user who owns the token
export async function getUser(pool: pg.Pool, header?: string) {
  const token = header?.replace('Bearer ', '') ?? '';
  const { rows } = await pool.query(
    `select u.* from api_tokens t join users u on u.id = t.user_id
     where t.token_hash = $1 and t.expires_at > now()`, [sha256(token)]);
  return rows[0];
}

export type Filters = {
  query?: string; cuisine?: string; veg?: boolean; max_price?: number;
  min_rating?: number; max_eta_minutes?: number; min_spice?: number;
  jain_only?: boolean; avoid?: string[];
};

// ETA = prep time + 3 minutes per km
const searchSql = `
with matches as (
  select r.id, r.name, r.cuisine, r.rating::float as rating, d.price,
    d.id as dish_id, d.name as dish_name,
    ceil(d.prep_minutes + 3 * 2 * 6371 * asin(sqrt(
      power(sin(radians(r.lat - $2::float8) / 2), 2) +
      cos(radians($2::float8)) * cos(radians(r.lat)) *
      power(sin(radians(r.lng - $3::float8) / 2), 2))))::int as eta
  from restaurants r join dishes d on d.restaurant_id = r.id,
    (select coalesce($11::time, (now() at time zone 'Asia/Kolkata')::time) as t) clock
  where r.city = $1
    and r.is_open
    and case when r.opens_at < r.closes_at
          then clock.t >= r.opens_at and clock.t < r.closes_at
          else clock.t >= r.opens_at or clock.t < r.closes_at end
    and case $4::text
          when 'veg' then d.veg_type = 'veg'
          when 'jain' then d.veg_type = 'veg' and d.jain_friendly
          when 'eggetarian' then d.veg_type in ('veg', 'egg')
          when 'nonveg' then true
          else false end
    and not (d.allergens && $5::text[])
    and ($6::text is null or lower(r.cuisine) = lower($6))
    and (not $7::boolean or d.veg_type = 'veg')
    and ($8::float8 is null or d.price <= $8)
    and ($9::float8 is null or r.rating >= $9::numeric)
    and ($12::text is null or d.name ilike '%' || $12 || '%' or r.name ilike '%' || $12 || '%' or r.cuisine ilike '%' || $12 || '%')
    and ($13::int is null or d.spice_level >= $13)
)
select id, name, cuisine, rating, min(price) as cheapest, min(eta) as eta_minutes,
  (json_agg(json_build_object('id', dish_id, 'name', dish_name, 'price', price)
     order by price, dish_id)) as dishes
from matches
where ($10::float8 is null or eta <= $10)
group by id, name, cuisine, rating
order by rating desc, eta_minutes
limit 10`;

// diet and meal words are not dish names; the diet filter is already applied
const FILLER = /\b(jain|vegetarian|veg|non-?veg|gluten[- ]free|dairy[- ]free|light|lunch|dinner|breakfast|meal|food|dishes|dish|something|nice)\b/gi;
const clean = (text?: string) => text?.replace(FILLER, '').trim() || null;

export async function searchRestaurants(pool: pg.Pool, user: any, f: Filters) {
  const { rows } = await pool.query(searchSql, [
    user.city, user.lat, user.lng,
    // a request can make the filter stricter than the profile, never looser
    f.jain_only ? 'jain' : user.diet, [...user.allergens, ...(f.avoid ?? [])],
    clean(f.cuisine), f.veg ?? false, f.max_price ?? null, f.min_rating ?? null,
    f.max_eta_minutes ?? null, process.env.TEST_TIME || null,
    clean(f.query)?.replace(/^(dessert|sweet)s?$/i, '$1') ?? null, f.min_spice ?? null,
  ]);
  const restaurants = rows.map((r) => ({ ...r, dishes: r.dishes.slice(0, 3) }));
  if (rows.length) return { count: rows.length, restaurants };
  // nothing matched: say what does exist, so the assistant does not guess again and again
  const found = await pool.query('select distinct cuisine from restaurants where city = $1 order by 1', [user.city]);
  return { count: 0, restaurants, available_cuisines: found.rows.map((r) => r.cuisine) };
}

export async function getMenu(pool: pg.Pool, user: any, restaurantId: string) {
  const { rows } = await pool.query(
    `select d.id, d.name, d.price, d.veg_type, d.spice_level, d.prep_minutes,
       d.rating::float as rating
     from dishes d join restaurants r on r.id = d.restaurant_id
     where r.id = $1 and r.city = $4
       and not (d.allergens && $2::text[])
       and case $3::text
             when 'veg' then d.veg_type = 'veg'
             when 'jain' then d.veg_type = 'veg' and d.jain_friendly
             when 'eggetarian' then d.veg_type in ('veg', 'egg')
             when 'nonveg' then true
             else false end
     order by d.id`,
    [restaurantId, user.allergens, user.diet, user.city]);
  return { restaurant_id: restaurantId, dishes: rows };
}

