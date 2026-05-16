# Postgres Runbook

This project supports local JSON only for development. Production-like runs must set `DATABASE_URL` and use Postgres.

## Local Postgres

Start the database:

```powershell
docker compose -f infra/docker/docker-compose.yml up -d
```

Set the connection string:

```powershell
$env:DATABASE_URL = "postgres://counterparty:counterparty@127.0.0.1:5432/counterparty_intel"
```

Apply migrations:

```powershell
npm run db:migrate
```

Verify repository access:

```powershell
npm run db:smoke
```

Load sample data:

```powershell
npm run gleif:sample
npm run ingest:sample
```

Run the API against Postgres:

```powershell
$env:DATABASE_URL = "postgres://counterparty:counterparty@127.0.0.1:5432/counterparty_intel"
npm run api:dev
```

## Guardrails

`NODE_ENV=production` or `REQUIRE_DATABASE=true` prevents fallback to `.local/counterparty-store.json`.

`NODE_ENV=production` or `REQUIRE_AUTH=true` also requires `API_KEYS` for all non-health API routes.

Use this before production-like verification:

```powershell
$env:REQUIRE_DATABASE = "true"
$env:REQUIRE_AUTH = "true"
$env:API_KEYS = "local-test-key|00000000-0000-4000-8000-000000000001|ADMIN|local-operator"
```

If `DATABASE_URL` is missing, the app should fail fast. That is intentional; silent local persistence is not acceptable for production decisions.

If an API request omits `Authorization: Bearer <token>` when auth is required, it should return `401`. If the token tries to access another tenant, it should return `403`.

## Notes

The Docker compose file mounts `infra/db/migrations` into Postgres init for first boot, but `npm run db:migrate` is the repeatable command for existing databases.

The migration runner applies every `NNN_*.sql` file in lexical order and records applied files in `schema_migration`. Before multi-team production work, add checksum validation and a stricter forward-only migration review convention.
