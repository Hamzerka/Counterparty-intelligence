# Ship Runbook

Use this when you need a clean local demo or a production-like smoke run.

## Fast Local Demo

From the repo root:

```powershell
npm install
npm run dev:reset
npm run dev:seed
npm run check
npm test
npm run api:dev
```

In a second terminal:

```powershell
npm run web:dev
```

Open `http://127.0.0.1:5173`.

Expected workflow:

1. Upload or use seeded sample counterparty, exposure, LEI, and ownership data.
2. Resolve counterparties to legal entities.
3. Review legal-entity and parent-group concentration in Exposure Map.
4. Open a concentration drilldown and verify contributing exposures, ownership path, evidence, and limitations.
5. Run a Shock Test from an entity or parent group.
6. Export or save an Exposure Concentration Report.

## Signed Report Artifacts

Set these before starting the API when you want report integrity signatures:

```powershell
$env:REPORT_SIGNING_SECRET="<local-report-signing-secret>"
$env:REPORT_SIGNING_KEY_ID="<local-key-id>"
npm run api:dev
```

The saved exposure concentration report includes a content hash and, when configured, an HMAC signature.

## Postgres Smoke

Start Postgres:

```powershell
docker compose -f infra/docker/docker-compose.yml up -d
```

Configure and verify storage:

```powershell
$env:DATABASE_URL="postgres://counterparty:counterparty@127.0.0.1:5432/counterparty_intel"
npm run db:migrate
npm run db:smoke
npm run dev:seed
```

Run the API:

```powershell
$env:DATABASE_URL="postgres://counterparty:counterparty@127.0.0.1:5432/counterparty_intel"
npm run api:dev
```

## Production-Like Auth Smoke

Use a long local token so the production environment check passes:

```powershell
$env:NODE_ENV="production"
$env:DATABASE_URL="postgres://counterparty:counterparty@127.0.0.1:5432/counterparty_intel"
$env:DEFAULT_TENANT_ID="00000000-0000-4000-8000-000000000001"
$env:REQUIRE_AUTH="true"
$env:REQUIRE_DATABASE="true"
$env:API_KEYS="<local-production-smoke-token>|00000000-0000-4000-8000-000000000001|ADMIN|local-operator"
$env:CORS_ORIGIN="http://127.0.0.1:5173"
$env:REQUEST_LOGS="true"
npm run prod:check
npm run api:dev
```

When auth is required, API calls need:

```http
Authorization: Bearer <local-production-smoke-token>
```

For the web app, append `?apiToken=<local-production-smoke-token>` once. The browser stores it in local storage for subsequent API calls.

## Ship Gate

Do not call the build shippable unless these pass:

```powershell
npm run check
npm test
npm run prod:check
```

For production-like verification, also pass:

```powershell
npm run db:migrate
npm run db:smoke
```
