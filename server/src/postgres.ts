import "dotenv/config";
import { readFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not configured.");
}

const supabaseCa = readFileSync(
  new URL("../certs/prod-ca-2021.crt", import.meta.url),
  "utf8",
);

export const postgresPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  ssl: {
    ca: supabaseCa,
    rejectUnauthorized: true,
  },
});

postgresPool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error:", error.message);
});

export async function withPostgresTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await postgresPool.connect();

  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}