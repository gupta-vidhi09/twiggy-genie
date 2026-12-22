import 'dotenv/config';
import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const result = await client.query('select now()');
console.log('Connected:', result.rows[0].now);
await client.end();