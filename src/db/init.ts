import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";
import dotenv from "dotenv";
import { pool } from "./pool.js";
import { runSeed } from "./seed.js";
import { syncPlansToStripe, stripe } from "../services/stripeSync.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const dbUrl =
    process.env.DATABASE_URL || "postgresql://postgres:root@localhost:5432/astra_academy";
  const parsed = new URL(dbUrl);
  const dbName = parsed.pathname.replace(/^\//, "") || "astra_academy";
  parsed.pathname = "/postgres";

  const adminClient = new pg.Client({ connectionString: parsed.toString() });
  await adminClient.connect();
  const exists = await adminClient.query(
    `SELECT 1 FROM pg_database WHERE datname = $1`,
    [dbName]
  );
  if ((exists.rowCount ?? 0) === 0) {
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
    console.log(`✅ Created PostgreSQL database: ${dbName}`);
  } else {
    console.log(`ℹ️ Database '${dbName}' already exists`);
  }
  await adminClient.end();

  // Apply schema.sql
  const schemaPath = path.join(__dirname, "..", "..", "db", "schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf8");
  await pool.query(sql);
  console.log("✅ Applied db/schema.sql");

  // Run seed
  await runSeed();

  // Sync plans to Stripe if key is configured
  if (stripe) {
    const synced = await syncPlansToStripe();
    console.log("✅ Synced plans, prices & limits metadata to Stripe:", synced);
  } else {
    console.log("⚠️ Stripe key not configured; skipped Stripe sync.");
  }

  await pool.end();
}

main().catch(async (err) => {
  console.error("❌ DB Init failed:", err);
  await pool.end();
  process.exit(1);
});
