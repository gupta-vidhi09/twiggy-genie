import { McpServer } from '@modelcontextprotocol/server';
import type pg from 'pg';
import { z } from 'zod';
import { setCartItem, viewCart } from './cart.ts';
import { previewOrder, placeOrder, trackOrder, cancelOrder } from './order.ts';
import { searchRestaurants, getMenu } from './search.ts';

const Item = z.object({
  dish_id: z.string(), name: z.string(), price: z.number(),
  quantity: z.number(), line_total: z.number(),
});
const Cart = z.object({ items: z.array(Item), total: z.number() });

// errors are returned with their code, so the AI can explain them
function reply(result: any) {
  const data = JSON.parse(JSON.stringify(result));
  const content = [{ type: 'text' as const, text: JSON.stringify(data) }];
  return data.error ? { content, isError: true } : { content, structuredContent: data };
}

// a new server for each request, locked to the user who owns the token
export function buildMcpServer(pool: pg.Pool, user: any) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });

  server.registerTool('search_restaurants', {
    description: 'Find open restaurants in the user\'s city with dishes that are safe for their diet and allergies. query matches a dish, restaurant or cuisine name. Each result lists up to 3 safe matching dishes, ready for add_to_cart. Diet and allergies are filtered automatically. min_spice is 0 to 5.',
    inputSchema: z.object({
      query: z.string().optional(), cuisine: z.string().optional(), veg: z.boolean().optional(),
      max_price: z.number().optional(), min_rating: z.number().optional(),
      max_eta_minutes: z.number().optional(), min_spice: z.number().int().optional(), jain_only: z.boolean().optional(),
      avoid: z.array(z.enum(['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'])).optional(),
    }),
    outputSchema: z.object({
      count: z.number(),
      restaurants: z.array(z.object({
        id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
        cheapest: z.number(), eta_minutes: z.number(),
        dishes: z.array(z.object({ id: z.string(), name: z.string(), price: z.number() })),
      })),
      available_cuisines: z.array(z.string()).optional(),
    }),
  }, async (args) => reply(await searchRestaurants(pool, user, args)));

  server.registerTool('get_menu', {
    description: 'Dishes of one restaurant that are safe for this user.',
    inputSchema: z.object({ restaurant_id: z.string() }),
    outputSchema: z.object({
      restaurant_id: z.string(),
      dishes: z.array(z.object({
        id: z.string(), name: z.string(), price: z.number(), veg_type: z.string(),
        spice_level: z.number(), prep_minutes: z.number(), rating: z.number(),
      })),
    }),
  }, async (args) => reply(await getMenu(pool, user, args.restaurant_id)));

  server.registerTool('add_to_cart', {
    description: 'Set the quantity of a dish in the cart. It replaces the old quantity; 0 removes the dish.',
    inputSchema: z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50) }),
    outputSchema: Cart,
  }, async (args) => reply(await setCartItem(pool, user, args.dish_id, args.quantity)));

  server.registerTool('view_cart', {
    description: 'Show the current cart.',
    inputSchema: z.object({}),
    outputSchema: Cart,
  }, async () => reply(await viewCart(pool, user.id)));

  server.registerTool('preview_order', {
    description: 'Show the bill and get a confirmation_id valid for 5 minutes. Show it to the user and wait for a clear yes before place_order. Set allow_over_budget or confirm_high_value only after the user explicitly agrees.',
    inputSchema: z.object({
      max_total: z.number().optional(), allow_over_budget: z.boolean().optional(),
      confirm_high_value: z.boolean().optional(),
    }),
    outputSchema: Cart.extend({ confirmation_id: z.string(), expires_at: z.string() }),
  }, async (args) => reply(await previewOrder(pool, user, args)));

  server.registerTool('place_order', {
    description: 'Place the previewed order. Call only after the user said yes.',
    inputSchema: z.object({ confirmation_id: z.string() }),
    outputSchema: z.object({
      order_id: z.string(), status: z.string(), total: z.number(), eta_minutes: z.number(),
    }),
  }, async (args) => reply(await placeOrder(pool, user, args.confirmation_id)));

  server.registerTool('track_order', {
    description: 'Current status of an order.',
    inputSchema: z.object({ order_id: z.string() }),
    outputSchema: z.object({
      order_id: z.string(), status: z.string(), total: z.number(),
      eta_minutes: z.number(), items: z.array(Item),
    }),
  }, async (args) => reply(await trackOrder(pool, user, args.order_id)));

  server.registerTool('cancel_order', {
    description: 'Cancel an order. Possible only in the first 60 seconds.',
    inputSchema: z.object({ order_id: z.string() }),
    outputSchema: z.object({ order_id: z.string(), status: z.string() }),
  }, async (args) => reply(await cancelOrder(pool, user, args.order_id)));

  return server;
}
