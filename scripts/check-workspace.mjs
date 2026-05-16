import { existsSync } from "node:fs";
import { join } from "node:path";

const requiredPaths = [
  "apps/api/src/server.mjs",
  "apps/web/server.mjs",
  "apps/web/src/index.html",
  "apps/web/README.md",
  "docs/product/focused-wedge.md",
  "docs/product/import-workflow.md",
  "docs/product/entity-resolution-workflow.md",
  "docs/product/data-quality-controls.md",
  "docs/ops/ship-runbook.md",
  "docs/ops/postgres-runbook.md",
  "packages/domain/src/index.mjs",
  "packages/data-quality/src/index.mjs",
  "packages/entity-resolution/src/index.mjs",
  "packages/persistence/src/index.mjs",
  "packages/scenario/src/index.mjs",
  "packages/security/src/index.mjs",
  "services/gleif-ingestion/src/ingest-local.mjs",
  "services/client-ingestion/src/ingest-sample.mjs",
  "scripts/db-migrate.mjs",
  "scripts/db-smoke.mjs",
  "scripts/prod-env-check.mjs",
  "tests/run-tests.mjs",
  "tests/critical-flows.test.mjs",
  "tests/api-routes.test.mjs",
  "infra/docker/docker-compose.yml",
  "infra/db/migrations/001_initial_schema.sql",
  "data/reference/gleif-level1-sample.csv",
  "data/reference/gleif-level2-relationships-sample.csv",
  "data/samples/counterparties.csv",
  "data/samples/exposures.csv"
];

const missing = requiredPaths.filter((path) => !existsSync(join(process.cwd(), path)));

if (missing.length > 0) {
  console.error("Workspace check failed. Missing paths:");
  for (const path of missing) {
    console.error(`- ${path}`);
  }
  process.exit(1);
}

console.log("Workspace check passed.");
