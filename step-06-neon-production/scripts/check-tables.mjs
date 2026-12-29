import { Pool } from "pg";
const pool = new Pool({ connectionString: process.env.NEON_DB_URL });
(async () => {
  const r = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
  console.log("Tables:", r.rows.map(x => x.tablename).join(", "));
  const o = await pool.query("SELECT * FROM organizations LIMIT 5").catch(e => ({ rows: [{ err: e.message }] }));
  console.log("Organizations:", JSON.stringify(o.rows));
  await pool.end();
})();
