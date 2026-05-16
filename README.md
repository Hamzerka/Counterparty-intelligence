# Exposure Concentration Review

Focused working repository for an explainable exposure concentration review tool.

The product goal is to help a risk or treasury analyst answer:

- which internal counterparties are unresolved
- which LEI-backed legal entities the organization is actually exposed to
- where ownership rollups create hidden parent-group concentration
- which input rows, match decisions, and ownership relationships explain each number
- what exposure is impacted by a simple entity or parent-group shock

The product is intentionally narrow. It is not a generic AI dashboard and it does not lead with ontology language. The serious internals exist to make the concentration numbers explainable, reviewable, and auditable.

## Workflow

The primary workflow is:

1. Upload internal counterparties and exposures.
2. Upload LEI legal entities and ownership relationships.
3. Resolve internal counterparties to legal entities.
4. Review exposure by legal entity and ultimate parent group.
5. Drill into any concentration number and inspect source rows, ownership path, evidence, confidence, and limitations.
6. Run a simple shock test when needed.
7. Export or save an evidence-backed exposure concentration report.

The focused wedge is documented in [Focused Product Wedge](docs/product/focused-wedge.md).

## Local Commands

Prerequisites:

- Node.js 20+
- npm
- Docker Desktop only if you want the optional Postgres run

```bash
npm run check
npm test
npm run dev:seed
npm run api:dev
npm run web:dev
```

The API starts on `http://127.0.0.1:4000` by default.
The web app starts on `http://127.0.0.1:5173` by default.

The npm scripts include Node symlink-preservation flags because this sandbox cannot realpath the OneDrive parent directory.

Without `DATABASE_URL`, the API uses a durable local JSON store at `.local/counterparty-store.json`. Seed it with:

```bash
npm run dev:reset
npm run dev:seed
```

The `.local` directory is ignored by Git.

`npm run dev:seed` runs reference ingestion first, then client ingestion:

1. `npm run gleif:sample` loads sample GLEIF Level 1 entities and Level 2 relationship records.
2. `npm run ingest:sample` loads internal counterparties and exposures against those reference entities.

To run with Postgres instead of in-memory fixtures:

```powershell
docker compose -f infra/docker/docker-compose.yml up -d
$env:DATABASE_URL="postgres://counterparty:counterparty@localhost:5432/counterparty_intel"
npm run db:migrate
npm run db:smoke
npm run dev:seed
npm run api:dev
```

If Docker Desktop is not running, the API and ingestion script use the local JSON store for development.

For the full local shipping runbook, including production-like auth, signed report artifacts, and smoke checks, see [Ship Runbook](docs/ops/ship-runbook.md).

## GitHub Safety

- Do not commit `.env`, `.env.*`, `.local/`, logs, database files, private keys, or certificates.
- `.env.example` contains placeholders only.
- Sample CSVs under `data/` are synthetic demo data.
- Production-like runs should provide secrets through the shell, deployment platform, or secret manager.

Core API endpoints:

```http
POST /imports/client-csv
POST /imports/reference-csv
POST /entity-resolution/jobs
GET /entity-resolution/candidates?statuses=PROPOSED
POST /entity-resolution/candidates/{candidateId}/approve
POST /entity-resolution/candidates/{candidateId}/reject
GET /counterparties?statuses=REVIEW_REQUIRED,MATCHED
GET /exposures/aggregations?groupBy=entity
GET /exposures/aggregations?groupBy=ultimate_parent
GET /entities/{entityId}/profile
POST /scenarios
GET /reports/exposure-concentration
POST /reports/exposure-concentration
```

Web workflow:

1. Start the API with `npm run api:dev`.
2. Start the web app with `npm run web:dev`.
3. Open `http://127.0.0.1:5173`.
4. Upload or use the seeded sample data.
5. Resolve counterparties.
6. Review concentration.
7. Drill into a number.
8. Export or save the report.

## Docs

- [Focused Product Wedge](docs/product/focused-wedge.md)
- [Import Workflow](docs/product/import-workflow.md)
- [Entity Resolution Workflow](docs/product/entity-resolution-workflow.md)
- [Reference Data Ingestion](docs/product/reference-data-ingestion.md)
- [Architecture](docs/architecture/system-architecture.md)
- [API Boundaries](docs/architecture/api-boundaries.md)
- [Domain Model](docs/domain/domain-model.md)
- [Data Contracts](docs/domain/data-contracts.md)
- [Ship Runbook](docs/ops/ship-runbook.md)
