import type pg from 'pg';
import { checkDish, viewCart } from './cart.ts';

type Options = { max_total?: number; allow_over_budget?: boolean; confirm_high_value?: boolean };

// runs several queries as one: all succeed or none do
async function transaction(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<any>) {
  const db = await pool.connect();
  try {
    await db.query('begin');
    const result = await work(db);
    await db.query('commit');
    return result;
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
}

async function checkCart(db: pg.PoolClient, user: any) {
  const found = await db.query('select * from carts where user_id = $1 for update', [user.id]);
  const cart = await viewCart(db, user.id);
  if (cart.items.length === 0) return { error: 'CART_EMPTY' };
  for (const item of cart.items) {
    const error = await checkDish(db, user, item.dish_id);
    if (error) return { error, dish_id: item.dish_id };
  }
  return { ...cart, version: found.rows[0].version as number };
}

export function previewOrder(pool: pg.Pool, user: any, options: Options) {
  return transaction(pool, async (db) => {
    const cart: any = await checkCart(db, user);
    if (cart.error) return cart;

    const limit = options.max_total ?? user.budget;
    if (limit && cart.total > limit && !options.allow_over_budget)
      return { error: 'OVER_BUDGET', total: cart.total, budget: limit };

    const insert = (minutes: number) => db.query(
      `insert into confirmations (user_id, cart_version, total, expires_at)
       values ($1, $2, $3, now() + make_interval(mins => $4)) returning id, expires_at`,
      [user.id, cart.version, cart.total, minutes]);

    // above 2000: the first call only records the warning, a second call is needed
    if (cart.total > 2000) {
      const warned = await db.query(
        'select 1 from confirmations where user_id = $1 and cart_version = $2',
        [user.id, cart.version]);
      if (!warned.rowCount || !options.confirm_high_value) {
        if (!warned.rowCount) await insert(0);
        return { error: 'HIGH_VALUE_CONFIRMATION_NEEDED', total: cart.total };
      }
    }

    const { rows } = await insert(5);
    return { confirmation_id: rows[0].id, expires_at: rows[0].expires_at,
             items: cart.items, total: cart.total };
  });
}

export function placeOrder(pool: pg.Pool, user: any, confirmationId: string) {
  return transaction(pool, async (db) => {
    const cart: any = await checkCart(db, user);
    if (cart.error) return cart;

    // compare as text, so a made-up id is rejected instead of crashing
    const found = await db.query(
      `select * from confirmations
       where id::text = $1 and user_id = $2 and used_at is null and expires_at > now()
       for update`, [confirmationId, user.id]);
    const c = found.rows[0];
    if (!c || c.cart_version !== cart.version || c.total !== cart.total)
      return { error: 'INVALID_OR_EXPIRED_CONFIRMATION' };

    const place = await db.query(
      `select r.id, ceil(max(d.prep_minutes) + 3 * 2 * 6371 * asin(sqrt(
         power(sin(radians(r.lat - $2::float8) / 2), 2) +
         cos(radians($2::float8)) * cos(radians(r.lat)) *
         power(sin(radians(r.lng - $3::float8) / 2), 2))))::int as eta
       from cart_items i join dishes d on d.id = i.dish_id
       join restaurants r on r.id = d.restaurant_id
       where i.user_id = $1 group by r.id`, [user.id, user.lat, user.lng]);

    const order = await db.query(
      `insert into orders (user_id, restaurant_id, confirmation_id, items, total, eta_minutes)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [user.id, place.rows[0].id, c.id, JSON.stringify(cart.items), cart.total, place.rows[0].eta]);

    await db.query('update confirmations set used_at = now() where id = $1', [c.id]);
    await db.query('delete from cart_items where user_id = $1', [user.id]);
    await db.query(
      'update carts set restaurant_id = null, version = version + 1 where user_id = $1', [user.id]);

    return { order_id: order.rows[0].id, status: 'PLACED',
             total: cart.total, eta_minutes: place.rows[0].eta };
  });
}

// simulator: the status depends on how long ago the order was placed
export async function trackOrder(pool: pg.Pool, user: any, orderId: string) {
  const { rows } = await pool.query(
    `select id as order_id, items, total, eta_minutes,
       case when cancelled_at is not null then 'CANCELLED'
            when now() - placed_at < interval '30 seconds' then 'PLACED'
            when now() - placed_at < interval '60 seconds' then 'ACCEPTED'
            when now() - placed_at < interval '2 minutes' then 'PREPARING'
            when now() - placed_at < interval '3 minutes' then 'OUT_FOR_DELIVERY'
            else 'DELIVERED' end as status
     from orders where id::text = $1 and user_id = $2`, [orderId, user.id]);
  return rows[0] ?? { error: 'ORDER_NOT_FOUND' };
}

export async function cancelOrder(pool: pg.Pool, user: any, orderId: string) {
  const { rowCount } = await pool.query(
    `update orders set cancelled_at = now()
     where id::text = $1 and user_id = $2 and cancelled_at is null
       and now() - placed_at < interval '60 seconds'`, [orderId, user.id]);
  return rowCount ? { order_id: orderId, status: 'CANCELLED' } : { error: 'CANNOT_CANCEL' };
}
