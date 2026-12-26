import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { z } from 'zod';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { setCartItem, viewCart } from './cart.ts';
import { previewOrder, placeOrder, trackOrder, cancelOrder } from './order.ts';
import { getUser, searchRestaurants, getMenu, sha256 } from './search.ts';
import { buildMcpServer } from './mcp.ts';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', (e) => console.error('Database connection lost:', e.message));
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

  await pool.query(
    `with u as (
       insert into users (diet, allergens, city, lat, lng, budget)
       values ($1, $2, $3, $4, $5, $6) returning id
     )
     insert into api_tokens (token_hash, user_id, expires_at)
     select $7, id, now() + interval '7 days' from u`,
    [diet, allergens, city, lat, lng, budget ?? null, sha256(token)],
  );
  res.json({ token });
});

// MCP endpoint: every request needs a valid token
app.all('/mcp', async (req, res) => {
  const user = await getUser(pool, req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });
  const handler = createMcpHandler(() => buildMcpServer(pool, user));
  await toNodeHandler(handler)(req, res, req.body);
});

function route(method: 'get' | 'post', path: string, work: (user: any, req: express.Request) => Promise<any>) {
  app[method](path, async (req, res) => {
    const user = await getUser(pool, req.headers.authorization);
    if (!user) return res.status(401).json({ error: 'Invalid or missing token' });
    const result = await work(user, req);
    res.status(result.error ? 409 : 200).json(result);
  });
}

const Search = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  maxPrice: z.coerce.number().optional(),
  minRating: z.coerce.number().optional(),
  maxEta: z.coerce.number().optional(),
});
const CartItem = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50) });

route('get', '/api/restaurants', async (user, req) => {
  const q = Search.safeParse(req.query);
  if (!q.success) return { error: q.error.issues };
  const { maxPrice, minRating, maxEta, ...rest } = q.data;
  return searchRestaurants(pool, user,
    { ...rest, max_price: maxPrice, min_rating: minRating, max_eta_minutes: maxEta });
});
route('get', '/api/restaurants/:id/menu', (user, req) => getMenu(pool, user, String(req.params.id)));
route('get', '/api/cart', (user) => viewCart(pool, user.id));
route('post', '/api/cart/items', async (user, req) => {
  const body = CartItem.safeParse(req.body);
  if (!body.success) return { error: body.error.issues };
  return setCartItem(pool, user, body.data.dish_id, body.data.quantity);
});
route('post', '/api/orders/preview', (user, req) => previewOrder(pool, user, req.body ?? {}));
route('post', '/api/orders', (user, req) => placeOrder(pool, user, String(req.body?.confirmation_id)));
route('get', '/api/orders/:id', (user, req) => trackOrder(pool, user, String(req.params.id)));
route('post', '/api/orders/:id/cancel', (user, req) => cancelOrder(pool, user, String(req.params.id)));

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Server running on http://localhost:${port}`));
