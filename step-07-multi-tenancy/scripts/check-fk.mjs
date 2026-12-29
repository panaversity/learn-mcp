import { Pool } from "pg";
const pool = new Pool({ connectionString: process.env.NEON_DB_URL });
(async () => {
  const r = await pool.query(`
    SELECT conname, conrelid::regclass::text AS tbl, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE contype = 'f' AND conrelid::regclass::text IN ('customers','categories','products','orders','order_items')
  `);
  console.table(r.rows);
  await pool.end();
})();
