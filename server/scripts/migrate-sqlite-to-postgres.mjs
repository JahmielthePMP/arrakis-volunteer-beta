import "dotenv/config";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const supabaseCa = readFileSync(
  resolve(scriptDirectory, "../certs/prod-ca-2021.crt"),
  "utf8",
);

const backupPath = resolve(
  scriptDirectory,
  "../data/arrakis.pre-postgres-backup-consistent.db",
);

const executeMigration = process.argv.includes("--execute");

const tableOrder = [
  "tester_users",
  "tester_accounts",
  "tester_sessions",
  "venue_account_watchlist",
  "wallet_watchlist",
  "risk_book_snapshots",
  "spread_history",
  "simulated_orders",
];

const issues = [];
let sqlite;
let pool;

function issue(level, message) {
  issues.push({ level, message });
}

function countRows(db, table) {
  return db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  sqlite = new DatabaseSync(backupPath, { readOnly: true });

  const integrity = sqlite.prepare("PRAGMA integrity_check").get();

  if (integrity?.integrity_check !== "ok") {
    throw new Error("SQLite backup integrity check failed.");
  }

  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10000,
    ssl: {
  ca: supabaseCa,
  rejectUnauthorized: true,
},
  });

  console.log("SQLITE BACKUP: OK");

  const connection = await pool.query(
    "SELECT current_database() AS db",
  );

  console.log("POSTGRES DATABASE:", connection.rows[0].db);
  console.log("MODE:", executeMigration ? "EXECUTE" : "DRY-RUN");

  const sourceData = new Map();
  const sourceCounts = {};
  const destinationCounts = {};

  for (const table of tableOrder) {
    const sourceColumns = sqlite
      .prepare(`PRAGMA table_info("${table}")`)
      .all();

    if (sourceColumns.length === 0) {
      issue("ERROR", `Source table missing: ${table}`);
      continue;
    }

    const rows = sqlite
      .prepare(`SELECT * FROM "${table}"`)
      .all();

    sourceData.set(table, rows);
    sourceCounts[table] = rows.length;

    const destinationSchema = await pool.query(
      `SELECT column_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public'
       AND table_name = $1
       ORDER BY ordinal_position`,
      [table],
    );

    if (destinationSchema.rows.length === 0) {
      issue("ERROR", `Destination table missing: ${table}`);
      continue;
    }

    const sourceNames = new Set(
      sourceColumns.map((column) => column.name),
    );

    const destinationNames = new Set(
      destinationSchema.rows.map((column) => column.column_name),
    );

    for (const name of sourceNames) {
      if (!destinationNames.has(name)) {
        issue("ERROR", `${table}: destination column missing: ${name}`);
      }
    }

    for (const column of destinationSchema.rows) {
      if (
        rows.length > 0 &&
        column.is_nullable === "NO" &&
        column.column_default === null &&
        !sourceNames.has(column.column_name)
      ) {
        issue(
          "ERROR",
          `${table}: required destination column missing from source: ${column.column_name}`,
        );
      }
    }

    const destinationCount = await pool.query(
      `SELECT COUNT(*)::int AS count FROM public."${table}"`,
    );

    destinationCounts[table] = destinationCount.rows[0].count;

    if (destinationCounts[table] > 0) {
      issue(
        "ERROR",
        `${table}: destination is not empty (${destinationCounts[table]} rows).`,
      );
    }

    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (column.endsWith("_json") && typeof value === "string") {
          try {
            JSON.parse(value);
          } catch {
            issue("ERROR", `${table}: invalid JSON in ${column}.`);
          }
        }
      }
    }
  }

  const orphanChecks = [
    ["tester_accounts", "user_id"],
    ["tester_sessions", "user_id"],
    ["venue_account_watchlist", "user_id"],
    ["wallet_watchlist", "user_id"],
  ];

  for (const [table, column] of orphanChecks) {
    const orphanCount = sqlite.prepare(`
      SELECT COUNT(*) AS count
      FROM "${table}" child
      LEFT JOIN tester_users parent
      ON parent.id = child."${column}"
      WHERE parent.id IS NULL
    `).get().count;

    if (orphanCount > 0) {
      issue("ERROR", `${table}: ${orphanCount} orphan records.`);
    }
  }

  const duplicateUsernames = sqlite.prepare(`
    SELECT COUNT(*) AS count
    FROM (
      SELECT LOWER(username)
      FROM tester_users
      GROUP BY LOWER(username)
      HAVING COUNT(*) > 1
    )
  `).get().count;

  if (duplicateUsernames > 0) {
    issue("ERROR", "Duplicate usernames detected.");
  }

  if (sourceCounts.simulated_orders > 0) {
    issue(
      "ERROR",
      "Historical simulated orders exist, but their user ownership cannot be mapped automatically.",
    );
  }

  console.log("\nSOURCE COUNTS:");
  console.table(
    Object.entries(sourceCounts).map(([table, count]) => ({
      table,
      sourceRows: count,
      destinationRows: destinationCounts[table],
    })),
  );

  console.log("\nVALIDATION ISSUES:");
  console.table(issues);

  if (issues.length > 0) {
    throw new Error("Validation failed. Migration blocked.");
  }

  if (!executeMigration) {
    console.log("\nDRY-RUN PASSED.");
    console.log("No database records were changed.");
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");

    for (const table of tableOrder) {
      await client.query(
        `LOCK TABLE public."${table}" IN SHARE ROW EXCLUSIVE MODE`,
      );
    }

    for (const table of tableOrder) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM public."${table}"`,
      );

      if (result.rows[0].count !== 0) {
        throw new Error(
          `${table} is no longer empty. Migration cancelled.`,
        );
      }
    }

    for (const table of tableOrder) {
      const rows = sourceData.get(table) ?? [];

      if (rows.length === 0) {
        console.log(`${table}: 0 rows — skipped.`);
        continue;
      }

      const columns = Object.keys(rows[0]);
      const columnList = columns
        .map((column) => `"${column}"`)
        .join(", ");

      const batchSize = 250;

      for (let start = 0; start < rows.length; start += batchSize) {
        const batch = rows.slice(start, start + batchSize);

        const values = [];
        const placeholders = [];

        for (const [rowIndex, row] of batch.entries()) {
          const rowPlaceholders = [];

          for (const column of columns) {
            values.push(row[column]);
            rowPlaceholders.push(`$${values.length}`);
          }

          placeholders.push(`(${rowPlaceholders.join(", ")})`);
        }

        await client.query(
          `INSERT INTO public."${table}" (${columnList})
           VALUES ${placeholders.join(", ")}`,
          values,
        );
      }

      console.log(`${table}: inserted ${rows.length} rows.`);
    }

    for (const table of ["risk_book_snapshots", "spread_history"]) {
      await client.query(
        `SELECT setval(
          pg_get_serial_sequence('public.${table}', 'id'),
          COALESCE((SELECT MAX(id) FROM public."${table}"), 1),
          EXISTS(SELECT 1 FROM public."${table}")
        )`,
      );
    }

    for (const table of tableOrder) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM public."${table}"`,
      );

      if (result.rows[0].count !== sourceCounts[table]) {
        throw new Error(
          `${table}: count mismatch after insertion.`,
        );
      }
    }

    await client.query("COMMIT");

    console.log("\nMIGRATION COMMITTED.");
    console.log("All source and destination record counts match.");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("\nMIGRATION ROLLED BACK.");
    throw error;
  } finally {
    client.release();
  }
}

try {
  await main();
} catch (error) {
  console.error("\nMIGRATION ERROR:", error.message);
  process.exitCode = 1;
} finally {
  sqlite?.close();

  if (pool) {
    await pool.end();
  }
}
