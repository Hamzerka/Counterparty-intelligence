# Deployment Environment Contract

Production deployments must pass `npm run prod:check` before starting the API.

Required variables:

- `NODE_ENV=production`
- `DATABASE_URL`: Postgres connection string. Local JSON storage is not allowed.
- `REQUIRE_AUTH=true`
- `API_KEYS`: comma-separated principals in `token|tenantId|role1;role2|actorId` format, or JSON array.
- `DEFAULT_TENANT_ID`: UUID used when no tenant is supplied.
- `CORS_ORIGIN`: explicit UI origin. `*` is not allowed.

Recommended variables:

- `REQUEST_LOGS=true` for structured request logs with request IDs.
- `API_HOST` and `API_PORT` for the bind address.
- `REPORT_SIGNING_SECRET` and `REPORT_SIGNING_KEY_ID` for signed report artifacts.
- `WEB_HOST` and `WEB_PORT` for the static web server in self-hosted deployments.

Do not set `LOCAL_STORE_PATH` in production. Secrets must be provided by the deployment platform or secret manager, not committed to the repository.
