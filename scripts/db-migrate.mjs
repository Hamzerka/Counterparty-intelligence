import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import pg from "pg";

const { Pool } = pg;

const databaseUrl = process.env.DATABASE_URL;
const migrationsDir = resolve(process.env.MIGRATIONS_DIR ?? "infra/db/migrations");

if (!databaseUrl) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl });

try {
  await pool.query("begin");
  await pool.query(`
    create table if not exists schema_migration (
      id text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const appliedResult = await pool.query("select id from schema_migration");
  const applied = new Set(appliedResult.rows.map((row) => row.id));
  const appliedNow = [];
  const migrationFiles = (await readdir(migrationsDir))
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort();

  for (const file of migrationFiles) {
    const migrationId = basename(file);
    if (applied.has(migrationId)) {
      continue;
    }
    const sql = await readFile(join(migrationsDir, file), "utf8");
    await pool.query(sql);
    await pool.query("insert into schema_migration (id) values ($1)", [migrationId]);
    appliedNow.push(migrationId);
  }

  await pool.query("commit");
  console.log(
    JSON.stringify(
      {
        status: "ok",
        migrationsDir,
        applied: appliedNow,
        skipped: migrationFiles.filter((file) => !appliedNow.includes(basename(file)))
      },
      null,
      2
    )
  );
} catch (error) {
  await pool.query("rollback");
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
