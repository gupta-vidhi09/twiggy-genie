# Twiggy Genie
Order food from any MCP assistant or from the Genie web chat.

**Live app:** https://twiggy-genie-qedn.onrender.com  **MCP endpoint:** https://twiggy-genie-qedn.onrender.com/mcp

## Test token
```bash
curl -X POST https://twiggy-genie-qedn.onrender.com/api/eval/token -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
```
Send it as `Authorization: Bearer <token>`. Tokens last 7 days. The free host sleeps, so the first request may take a minute.

## Tools
search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order

## Run locally
1. `npm install`
2. In `.env`: `DATABASE_URL`, `LLM_API_KEY` (Google AI Studio). Optional: `LLM_BASE_URL`, `LLM_MODEL`, `TEST_TIME=13:00` (testing only).
3. `npx tsx src/db/seed.ts`, then `npm start`
4. With the server running: `npm test` and `npx tsx evals/run.ts 25`

## MCP client (Claude Desktop)
```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","https://twiggy-genie-qedn.onrender.com/mcp","--header","Authorization:${AUTH}"],"env":{"AUTH":"Bearer YOUR_TOKEN"}}}}
```

## Eval results
PASTE_TABLE_HERE

Success is checked from the cart and reply with simple rules (see `evals/run.ts`). The evals are single turn.

## Known limits
- No preference memory or pushed order tracking.
- Tool calls stream live; the reply text arrives in one piece.
- Chat history is kept in server memory and is lost on restart.
