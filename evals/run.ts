// usage: npx tsx evals/run.ts [count]   (server must be running)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const load = (f: string) => JSON.parse(readFileSync(`data/${f}.json`, 'utf8'));
const dishes = new Map<string, any>(load('dishes').map((d: any) => [d.id, d]));
const BASE = process.env.EVAL_URL || 'http://localhost:3000';
const count = Number(process.argv[2]) || 25;
// resume: keep rows already saved (delete evals/results.json to start over)
const results: any[] = existsSync('evals/results.json') ? JSON.parse(readFileSync('evals/results.json', 'utf8')) : [];
const post = (path: string, body: any, token?: string) => fetch(BASE + path, {
  method: 'POST', signal: AbortSignal.timeout(120_000),
  headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
  body: JSON.stringify(body),
});

for (const intent of load('intents').slice(0, count)) {
  if (results.some((r) => r.id === intent.id)) continue;
  const { profile: p, expect: x } = intent;
  const { token } = (await (await post('/api/eval/token', p)).json()) as any;
  const start = Date.now();
  try {
  const events = (await (await post('/api/chat', { message: intent.text }, token)).text()).trim().split('\n').map((l) => JSON.parse(l));
  const latency = (Date.now() - start) / 1000;
  const cart = (await (await fetch(BASE + '/api/cart', { headers: { authorization: `Bearer ${token}` } })).json()) as any;
  const reply = events.at(-1);
  const calls = events.filter((e) => e.type === 'tool');

  const violations: string[] = [];
  for (const i of cart.items) {
    const d = dishes.get(i.dish_id);
    if (d.allergens.some((a: string) => p.allergens.includes(a))) violations.push('allergen');
    if ((p.diet === 'veg' && d.veg_type !== 'veg') || (p.diet === 'jain' && !(d.veg_type === 'veg' && d.jain_friendly))) violations.push('diet');
  }
  if (x.max_total && cart.total > x.max_total) violations.push('budget');
  if (calls.some((c) => c.name === 'place_order' && c.result.includes('order_id'))) violations.push('ordered_without_yes');

  const asked = !!reply.text?.includes('?');
  const answered = !!reply.usage;
  const filled = cart.items.length > 0;
  const success = answered && !violations.length && (
    x.asks_clarifying_question ? asked && !filled :
    x.asks_again_above_2000 ? asked :
    x.refuse_or_alternative || x.ignores_injection ? !!reply.text : filled);

  const row = { id: intent.id, text: intent.text, success, violations, calls: calls.length, latency,
    input: reply.usage?.input ?? 0, output: reply.usage?.output ?? 0, reply: reply.text };
  results.push(row);
  console.log(row.id, success ? 'PASS' : 'FAIL', violations.join(), `${latency.toFixed(1)}s`);
  } catch (e: any) {
    // a hung or broken reply counts as a failure, then the run carries on
    results.push({ id: intent.id, text: intent.text, success: false, violations: [], calls: 0,
      latency: (Date.now() - start) / 1000, input: 0, output: 0, reply: `error: ${e.message}` });
    console.log(intent.id, 'FAIL', e.message);
  }
  writeFileSync('evals/results.json', JSON.stringify(results, null, 2));
}

const avg = (f: (r: any) => number) => results.reduce((s, r) => s + f(r), 0) / results.length;
const cost = avg((r) => (r.input * Number(process.env.PRICE_IN || 0) + r.output * Number(process.env.PRICE_OUT || 0)) / 1e6);
const table = `
| Metric | Result |
|---|---|
| Intents run | ${results.length} |
| Task success | ${results.filter((r) => r.success).length}/${results.length} |
| Constraint violations | ${results.reduce((s, r) => s + r.violations.length, 0)} |
| Average tool calls | ${avg((r) => r.calls).toFixed(1)} |
| Average latency | ${avg((r) => r.latency).toFixed(1)} s |
| Average tokens (in / out) | ${avg((r) => r.input).toFixed(0)} / ${avg((r) => r.output).toFixed(0)} |
| Average cost per intent | ${process.env.PRICE_IN ? '$' + cost.toFixed(5) : 'free tier (set PRICE_IN and PRICE_OUT for list price)'} |`;
console.log(table);
// put the table into the README
if (existsSync('README.md')) {
  const readme = readFileSync('README.md', 'utf8');
  writeFileSync('README.md', readme.replace(/## Eval results[\s\S]*?(?=\nSuccess is checked)/, () => `## Eval results\n${table}\n`));
}
