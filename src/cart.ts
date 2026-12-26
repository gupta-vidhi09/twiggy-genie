import type pg from 'pg';

export async function viewCart(db: pg.Pool | pg.PoolClient, userId: string) {
  const { rows } = await db.query(
    `select d.id as dish_id, d.name, d.price, i.quantity, d.price * i.quantity as line_total
     from cart_items i join dishes d on d.id = i.dish_id
     where i.user_id = $1 order by d.id`, [userId]);
  const total = rows.reduce((sum, r) => sum + r.line_total, 0);
  return { items: rows, total };
}

// quantity replaces the old one; 0 removes the dish
export async function setCartItem(pool: pg.Pool, user: any, dishId: string, quantity: number) {
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query('insert into carts (user_id) values ($1) on conflict do nothing', [user.id]);
    await db.query('select 1 from carts where user_id = $1 for update', [user.id]);

    if (quantity === 0) {
      await db.query('delete from cart_items where user_id = $1 and dish_id = $2', [user.id, dishId]);
    } else {
      const error = await checkDish(db, user, dishId);
      if (error) {
        await db.query('rollback');
        return { error };
      }
      await db.query(
        `insert into cart_items (user_id, dish_id, quantity) values ($1, $2, $3)
         on conflict (user_id, dish_id) do update set quantity = excluded.quantity`,
        [user.id, dishId, quantity]);
    }

    // any change bumps the version, so old confirmations stop working
    await db.query(
      `update carts set version = version + 1,
         restaurant_id = (select d.restaurant_id from cart_items i
                          join dishes d on d.id = i.dish_id where i.user_id = $1 limit 1)
       where user_id = $1`, [user.id]);
    const cart = await viewCart(db, user.id);
    await db.query('commit');
    return cart;
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
}

// the guardrails: returns an error code, or null if the dish is allowed
export async function checkDish(db: pg.PoolClient, user: any, dishId: string) {
  const { rows } = await db.query(
    `select d.*, r.city, r.is_open, r.opens_at, r.closes_at,
       coalesce($2::time, (now() at time zone 'Asia/Kolkata')::time) as now_time,
       c.restaurant_id as cart_restaurant
     from dishes d join restaurants r on r.id = d.restaurant_id
     left join carts c on c.user_id = $3
     where d.id = $1`, [dishId, process.env.TEST_TIME || null, user.id]);
  const d = rows[0];
  if (!d) return 'DISH_NOT_FOUND';

  if (d.allergens.some((a: string) => user.allergens.includes(a))) return 'ALLERGEN_BLOCKED';

  const dietOk =
    user.diet === 'nonveg' ? true :
    user.diet === 'eggetarian' ? d.veg_type !== 'nonveg' :
    user.diet === 'veg' ? d.veg_type === 'veg' :
    user.diet === 'jain' ? d.veg_type === 'veg' && d.jain_friendly : false;
  if (!dietOk) return 'DIET_BLOCKED';

  if (d.city !== user.city) return 'NOT_IN_YOUR_CITY';

  const open = d.opens_at < d.closes_at
    ? d.now_time >= d.opens_at && d.now_time < d.closes_at
    : d.now_time >= d.opens_at || d.now_time < d.closes_at;
  if (!d.is_open || !open) return 'RESTAURANT_CLOSED';

  if (d.cart_restaurant && d.cart_restaurant !== d.restaurant_id) return 'ONE_RESTAURANT_PER_CART';
  return null;
}
