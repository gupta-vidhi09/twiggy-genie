import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { z } from 'zod';
import { setCartItem, viewCart } from './cart.ts';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json());

// default delivery point for each city
const cities: Record<string, [number, number]> = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
};

const Allergen = z.preprocess(
  (v) => {
    const s = String(v).trim().toLowerCase().replace(/[ -]/g, '_').replace(/s$/, '');
    return s === 'milk' ? 'dairy' : s === 'groundnut' ? 'peanut' : s;
  },
  z.enum(['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish']),
);

const Profile = z.object({
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(Allergen).default([]),
  city: z.enum(['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']),
  budget: z.number().int().positive().optional(),
});

app.get('/health', async (req, res) => {
  const { rows } = await pool.query('select count(*)::int as total from restaurants');
  res.json({ ok: true, restaurants: rows[0].total });
});

app.post('/api/eval/token', async (req, res) => {
  const parsed = Profile.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });

  const { diet, allergens, city, budget } = parsed.data;
  const [lat, lng] = cities[city];
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');

  await pool.query(
    `with u as (
       insert into users (diet, allergens, city, lat, lng, budget)
       values ($1, $2, $3, $4, $5, $6) returning id
     )
     insert into api_tokens (token_hash, user_id, expires_at)
     select $7, id, now() + interval '7 days' from u`,
    [diet, allergens, city, lat, lng, budget ?? null, hash],
  );
  res.json({ token });
});
// finds the user who owns the token
async function getUser(req: express.Request) {
  const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const { rows } = await pool.query(
    `select u.* from api_tokens t join users u on u.id = t.user_id
     where t.token_hash = $1 and t.expires_at > now()`, [hash]);
  return rows[0];
}

const Search = z.object({
  cuisine: z.string().optional(),
  veg: z.enum(['true', 'false']).optional(),
  maxPrice: z.coerce.number().optional(),
  minRating: z.coerce.number().optional(),
  maxEta: z.coerce.number().optional(),
});

// ETA = prep time + 3 minutes per km
const searchSql = `
with matches as (
  select r.id, r.name, r.cuisine, r.rating::float as rating, d.price,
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
)
select id, name, cuisine, rating, min(price) as cheapest, min(eta) as eta_minutes
from matches
where ($10::float8 is null or eta <= $10)
group by id, name, cuisine, rating
order by rating desc, eta_minutes
limit 10`;

app.get('/api/restaurants', async (req, res) => {
  const user = await getUser(req);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const q = Search.safeParse(req.query);
  if (!q.success) return res.status(400).json({ error: q.error.issues });
  const { cuisine, veg, maxPrice, minRating, maxEta } = q.data;

  const { rows } = await pool.query(searchSql, [
    user.city, user.lat, user.lng, user.diet, user.allergens,
    cuisine ?? null, veg === 'true', maxPrice ?? null, minRating ?? null,
    maxEta ?? null, process.env.TEST_TIME || null,
  ]);
  res.json({ count: rows.length, restaurants: rows });
});
app.get('/api/restaurants/:id/menu', async (req, res) => {
  const user = await getUser(req);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const { rows } = await pool.query(
    `select id, name, price, veg_type, spice_level, prep_minutes, rating::float as rating
     from dishes
     where restaurant_id = $1
       and not (allergens && $2::text[])
       and case $3::text
             when 'veg' then veg_type = 'veg'
             when 'jain' then veg_type = 'veg' and jain_friendly
             when 'eggetarian' then veg_type in ('veg', 'egg')
             when 'nonveg' then true
             else false end
     order by id`,
    [req.params.id, user.allergens, user.diet],
  );
  res.json({ restaurant_id: req.params.id, dishes: rows });
});
const CartItem = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50) });

app.post('/api/cart/items', async (req, res) => {
  const user = await getUser(req);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const body = CartItem.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues });

  const result = await setCartItem(pool, user, body.data.dish_id, body.data.quantity);
  res.status('error' in result ? 409 : 200).json(result);
});

app.get('/api/cart', async (req, res) => {
  const user = await getUser(req);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });
  res.json(await viewCart(pool, user.id));
});

app.listen(3000, () => console.log('Server running on http://localhost:3000'));