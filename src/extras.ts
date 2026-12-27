import crypto from 'node:crypto';
import express from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { chat, resetChat } from './agent.ts';
import { getUser, sha256 } from './search.ts';

const scrypt = (password: string, salt: string) => crypto.scryptSync(password, salt, 64).toString('hex');

// "12 mg road, ghaziabad" -> "12 Mg Road, Ghaziabad"
const titleCase = (text: string) => text.replace(/(^|[\s,/(-])([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase());

export function extras(app: express.Express, pool: pg.Pool, Profile: any, cities: Record<string, [number, number]>, port: number) {
  app.use(express.static('web'));
  const Login = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8) });

  async function newToken(userId: string) {
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(`insert into api_tokens values ($1, $2, now() + interval '7 days')`, [sha256(token), userId]);
    return token;
  }

  app.post('/api/signup', async (req, res) => {
    const login = Login.safeParse(req.body), profile = Profile.safeParse(req.body);
    const address = String(req.body?.address ?? '').trim();
    if (!login.success || !profile.success || !address)
      return res.status(400).json({ error: 'Need email, password (8+ characters), address, city and diet' });
    const { diet, allergens, city, budget } = profile.data;
    const salt = crypto.randomBytes(16).toString('hex');
    const { rows } = await pool.query(
      `insert into users (email, password_hash, address, diet, allergens, city, lat, lng, budget)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (email) do nothing returning id`,
      [login.data.email, `${salt}:${scrypt(login.data.password, salt)}`, titleCase(address), diet, allergens, city,
       ...cities[city], budget ?? null]);
    if (!rows[0]) return res.status(409).json({ error: 'Email already registered' });
    res.json({ token: await newToken(rows[0].id) });
  });

  app.post('/api/login', async (req, res) => {
    const login = Login.safeParse(req.body);
    if (!login.success) return res.status(400).json({ error: 'Invalid email or password' });
    const { rows } = await pool.query('select * from users where email = $1', [login.data.email]);
    const [salt, hash] = rows[0]?.password_hash?.split(':') ?? [];
    if (!hash || !crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(scrypt(login.data.password, salt), 'hex')))
      return res.status(401).json({ error: 'Invalid email or password' });
    res.json({ token: await newToken(rows[0].id) });
  });

  // account menu: profile, order history, logout
  pool.query('alter table users add column if not exists phone text').catch((e) => console.error(e.message));
  const signedIn = (work: (user: any, req: express.Request, res: express.Response) => Promise<any>) =>
    async (req: express.Request, res: express.Response) => {
      const user = await getUser(pool, req.headers.authorization);
      if (!user) return res.status(401).json({ error: 'Please log in again' });
      await work(user, req, res);
    };
  const Details = z.object({
    address: z.string().trim().min(1).max(300),
    phone: z.string().trim().regex(/^(\+?[0-9 -]{10,15})?$/),
  });
  app.get('/api/me', signedIn(async (u, _req, res) =>
    res.json({ email: u.email, address: titleCase(u.address ?? ''), phone: u.phone ?? '', city: u.city, diet: u.diet, allergens: u.allergens, budget: u.budget })));
  app.post('/api/me', signedIn(async (u, req, res) => {
    const d = Details.safeParse(req.body), p = Profile.safeParse(req.body);
    if (!d.success || !p.success)
      return res.status(400).json({ error: 'Check the address, phone (10 to 15 digits) and budget' });
    const { diet, allergens, city, budget } = p.data;
    const changed = diet !== u.diet || city !== u.city || [...allergens].sort().join() !== [...u.allergens].sort().join();
    await pool.query(
      `update users set address = $1, phone = $2, diet = $3, allergens = $4, city = $5, lat = $6, lng = $7, budget = $8
       where id = $9`,
      [titleCase(d.data.address), d.data.phone || null, diet, allergens, city, ...cities[city], budget ?? null, u.id]);
    // items chosen under the old rules may no longer be safe, so empty the cart and void old bills
    if (changed) {
      await pool.query('delete from cart_items where user_id = $1', [u.id]);
      await pool.query('update carts set restaurant_id = null, version = version + 1 where user_id = $1', [u.id]);
    }
    resetChat(req.headers.authorization!);
    res.json({ ok: true, changed });
  }));
  app.get('/api/orders', signedIn(async (u, _req, res) => {
    const { rows } = await pool.query(
      `select o.id, r.name as restaurant, o.items, o.total, o.placed_at, o.cancelled_at is not null as cancelled
       from orders o join restaurants r on r.id = o.restaurant_id
       where o.user_id = $1 order by o.placed_at desc limit 20`, [u.id]);
    res.json({ orders: rows });
  }));
  app.post('/api/logout', signedIn(async (_u, req, res) => {
    await pool.query('delete from api_tokens where token_hash = $1', [sha256(req.headers.authorization!.replace('Bearer ', ''))]);
    res.json({ ok: true });
  }));

  // streams one JSON line per tool call, then the reply
  app.post('/api/chat', async (req, res) => {
    const auth = req.headers.authorization;
    const user = await getUser(pool, auth);
    if (!user) return res.status(401).json({ error: 'Invalid or missing token' });
    res.setHeader('content-type', 'application/x-ndjson');
    const emit = (e: any) => void res.write(JSON.stringify(e) + '\n');
    try {
      await chat(user, auth!, String(req.body?.message ?? '').slice(0, 1000), port, emit);
    } catch (e: any) {
      console.error(e.message);
      emit({ type: 'reply', text: 'Sorry, the assistant is unavailable right now. Please try again.' });
    }
    res.end();
  });
}
