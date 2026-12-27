// usage: npm test   (server must be running)
import test from 'node:test';
import assert from 'node:assert';
const BASE = process.env.EVAL_URL || 'http://localhost:3000';
const call = async (path: string, token?: string, body?: any) => {
  const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body) });
  return { status: res.status, data: (await res.json()) as any };
};
const newUser = async (profile: any) => (await call('/api/eval/token', undefined, profile)).data.token;

test('no token is rejected', async () => assert.equal((await call('/api/cart')).status, 401));
test('vegetarian cannot add chicken', async () => {
  const t = await newUser({ diet: 'veg', city: 'Bengaluru' });
  assert.equal((await call('/api/cart/items', t, { dish_id: 'D0002', quantity: 1 })).data.error, 'DIET_BLOCKED');
});
test('made-up confirmation id cannot place an order', async () => {
  const t = await newUser({ diet: 'veg', city: 'Pune' });
  assert.ok((await call('/api/orders', t, { confirmation_id: 'fake' })).data.error);
});
