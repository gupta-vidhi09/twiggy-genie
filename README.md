# Twiggy Genie

Food, just by asking. Twiggy Genie is a food-ordering AI agent backed by an MCP server, so you can order from its own web chat or from any MCP assistant.

- **Live app:** https://twiggy-genie-qedn.onrender.com
- **MCP endpoint:** https://twiggy-genie-qedn.onrender.com/mcp
- **Health check:** https://twiggy-genie-qedn.onrender.com/health

The free host sleeps when idle, so the first request may take a minute.

## Features

- Ask in plain language, for example "something spicy under ₹300 in 30 minutes, no peanuts".
- Diet and allergen rules are enforced in server code, not left to the model.
- Nothing is ordered without a preview and a confirmation.

### Web app

- Sign-up and login, with separate `#login` and `#order` views.
- Homepage food showcase that rotates through five dishes, each with its own colour and texture.
- Chat ordering with an editable cart.
- Profile and order history pages.
- Food icons drifting in alternating rows behind the ordering screen.
- A pull-string lamp that switches dark mode.

## Logins
No shared account is needed. On the live app, choose "New here? Create account" with any email and a password of 8 or more characters. For API and MCP access, use a test token (below).

## Feature status
| Feature | Status |
|---|---|
| 8 MCP tools over HTTP | Done |
| Diet, allergy, budget and confirmation guardrails | Done |
| Web chat, cart, profile and order history | Done |
| 25-intent eval | Done: 19/25, 0 constraint violations |
| Preference memory | Not built |
| Pushed order tracking | Not built |

## Data

120 restaurants and 3,000 dishes across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. See `data/README.md`.

## How it works

```mermaid
flowchart LR
  UI[Web chat] --> A[Genie agent]
  A -->|MCP + user token| M[MCP server]
  C[Other MCP clients] --> M
  M --> S[Service code: all rules]
  REST[REST API] --> S
  S --> DB[(Postgres)]
```

**Stack:** TypeScript, Express, Postgres (Neon), Gemini, MCP SDK, hosted on Render. See `ARCHITECTURE.md` for guardrails and trade-offs.

## MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds restaurants and dishes |
| `get_menu` | Shows a restaurant's menu |
| `add_to_cart` | Adds or changes an item |
| `view_cart` | Shows the cart and total |
| `preview_order` | Prepares the bill and a confirmation ID |
| `place_order` | Places the order using that ID |
| `track_order` | Reports order status |
| `cancel_order` | Cancels within 60 seconds |

## Get a test token

Allowed diets: `veg`, `jain`, `eggetarian`, `nonveg`. Allergens: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`. `budget` is optional.

```bash
curl -X POST https://twiggy-genie-qedn.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
```

Send it as `Authorization: Bearer <token>`. Tokens last 7 days.

## Connect from Claude Desktop

```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","https://twiggy-genie-qedn.onrender.com/mcp","--header","Authorization:${AUTH}"],"env":{"AUTH":"Bearer YOUR_TOKEN"}}}}
```

## Run locally

1. `npm install`
2. Create `.env` with `DATABASE_URL` and `LLM_API_KEY` (Google AI Studio). Optional: `LLM_BASE_URL`, `LLM_MODEL`, `TEST_TIME=13:00` (testing only).
3. `npx tsx src/db/seed.ts`
4. `npm start`, then open http://localhost:3000
5. In a second terminal: `npm test` and `npx tsx evals/run.ts 25`

## Project layout

| Path | Contents |
|---|---|
| `src/` | Server, agent, MCP tools, search, cart and order rules |
| `web/index.html` | Web app |
| `data/` | Dataset and eval intents |
| `evals/` | Eval runner and saved results |
| `tests/` | Guardrail tests |

## Eval results

| Metric | Result |
|---|---|
| Intents run | 25 |
| Task success | 19/25 |
| Constraint violations | 0 |
| Average tool calls | 2.2 |
| Average latency | 23.0 s |
| Average tokens (in / out) | 4592 / 89 |
| Average cost per intent | free tier |

Two of the six failures were replies that timed out after 2 minutes. They count as 0 tool calls and 0 tokens in the averages.

Success is checked from the cart and reply with simple rules (see `evals/run.ts`). The evals are single turn.

## Known limits

- No preference memory or pushed order tracking.
- Tool calls stream live, but the reply text arrives in one piece.
- Chat history is kept in server memory and is lost on restart.
- An outside MCP client can call preview and place back to back. The server proves a preview happened, not that a human agreed.
- Delivery time is an estimate from distance to a city-centre point.
- One restaurant per cart.
