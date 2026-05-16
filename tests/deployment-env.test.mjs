import assert from "node:assert/strict";
import { validateProductionEnvironment } from "../scripts/prod-env-check.mjs";

const tenantId = "00000000-0000-4000-8000-000000000001";
const tests = [];

test("production environment contract rejects unsafe defaults", () => {
  const result = validateProductionEnvironment({
    NODE_ENV: "production",
    DATABASE_URL: "",
    REQUIRE_AUTH: "false",
    API_KEYS: "short|bad-tenant|OWNER|actor",
    DEFAULT_TENANT_ID: tenantId,
    CORS_ORIGIN: "*",
    LOCAL_STORE_PATH: ".local/store.json"
  });

  assert.equal(result.ok, false);
  assert(result.errors.includes("DATABASE_URL is required."));
  assert(result.errors.includes("REQUIRE_AUTH must be true in production."));
  assert(result.errors.includes("CORS_ORIGIN must not be '*'."));
  assert(result.errors.includes("LOCAL_STORE_PATH must not be set in production."));
  assert(result.errors.some((error) => error.includes("unknown role OWNER")));
});

test("production environment contract accepts explicit production settings", () => {
  const result = validateProductionEnvironment({
    NODE_ENV: "production",
    DATABASE_URL: "postgres://app:secret@db:5432/counterparty",
    REQUIRE_AUTH: "true",
    API_KEYS: `long-production-token-1|${tenantId}|VIEWER;ANALYST|analyst-1,long-production-token-2|${tenantId}|ADMIN|admin-1`,
    DEFAULT_TENANT_ID: tenantId,
    CORS_ORIGIN: "https://counterparty.example.com",
    REQUEST_LOGS: "true"
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

function test(name, fn) {
  tests.push({ name, fn });
}

for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}
