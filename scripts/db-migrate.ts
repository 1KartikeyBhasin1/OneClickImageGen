import { pool } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";

const applied = await migrate((s) => console.log(s));
console.log(applied.length ? `done: ${applied.length} applied` : "up to date");
await pool().end();
