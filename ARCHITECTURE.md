# Architecture
```mermaid
flowchart LR
  UI[Web chat] --> A[Genie agent]
  A -->|MCP + user token| M[/mcp]
  C[Other MCP clients] --> M
  M --> S[Service code: all rules]
  REST[REST API] --> S
  S --> DB[(Postgres)]
```
## Guardrails in code
- Diet and allergens are checked on search, menu, add to cart, preview and place.
- `place_order` needs a confirmation id that is per user, single use, valid 5 minutes and tied to the cart version and total.
- Over budget and above ₹2,000 need an extra confirmation.
- Restaurant descriptions (some contain prompt injections) are never returned to any model.
- The user comes only from the token. Tokens are stored hashed, passwords with scrypt.
- Genie calls `place_order` only when the user's latest message is a yes to an earlier preview.

## Ask versus act
Genie asks one question when there is nothing to search for, or a reference like "make it two" points to nothing. Otherwise it acts and shows a preview.

## Data model
```mermaid
erDiagram
  restaurants ||--o{ dishes : serves
  users ||--o{ api_tokens : has
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : "added as"
  users ||--o{ confirmations : receives
  users ||--o{ orders : places
  restaurants ||--o{ orders : fulfils
  confirmations ||--o| orders : authorises
```
Orders keep a copy of the items and prices. The full schema is in `src/db/schema.sql`.

## Trade-offs
- An outside MCP client can call preview and place back to back, or set the override flags itself. The server proves a preview happened, not that a human agreed.
- ETA is prep time plus 3 minutes per km from a city centre point.
- One restaurant per cart. Cancel is allowed for 60 seconds. Status is derived from elapsed time.
