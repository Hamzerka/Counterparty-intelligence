import { pathToFileURL } from "node:url";

const REQUIRED_ROLES = new Set(["VIEWER", "ANALYST", "ADMIN"]);

export function validateProductionEnvironment(env = process.env) {
  const errors = [];
  const warnings = [];

  requireValue(env, "NODE_ENV", errors);
  if (env.NODE_ENV !== "production") {
    errors.push("NODE_ENV must be production.");
  }

  requireValue(env, "DATABASE_URL", errors);
  requireValue(env, "DEFAULT_TENANT_ID", errors);
  if (env.DEFAULT_TENANT_ID && !isUuid(env.DEFAULT_TENANT_ID)) {
    errors.push("DEFAULT_TENANT_ID must be a UUID.");
  }

  if (env.REQUIRE_AUTH !== "true") {
    errors.push("REQUIRE_AUTH must be true in production.");
  }

  requireValue(env, "API_KEYS", errors);
  if (env.API_KEYS) {
    errors.push(...validateApiKeys(env.API_KEYS));
  }

  requireValue(env, "CORS_ORIGIN", errors);
  if (env.CORS_ORIGIN === "*") {
    errors.push("CORS_ORIGIN must not be '*'.");
  }
  if (env.CORS_ORIGIN && !/^https?:\/\/[^/]+/.test(env.CORS_ORIGIN)) {
    errors.push("CORS_ORIGIN must be an http(s) origin.");
  }

  if (env.LOCAL_STORE_PATH) {
    errors.push("LOCAL_STORE_PATH must not be set in production.");
  }
  if (env.REQUEST_LOGS !== "true") {
    warnings.push("REQUEST_LOGS is not true; request logging will be disabled.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings
  };
}

function requireValue(env, key, errors) {
  if (!String(env[key] ?? "").trim()) {
    errors.push(`${key} is required.`);
  }
}

function validateApiKeys(input) {
  const errors = [];
  const rows = parseApiKeys(input);
  if (rows.length === 0) {
    return ["API_KEYS must contain at least one principal."];
  }
  for (const [index, row] of rows.entries()) {
    if (!row.token || row.token.length < 20) {
      errors.push(`API_KEYS principal ${index + 1} token must be at least 20 characters.`);
    }
    if (!row.tenantId || !isUuid(row.tenantId)) {
      errors.push(`API_KEYS principal ${index + 1} tenantId must be a UUID.`);
    }
    if (row.roles.length === 0) {
      errors.push(`API_KEYS principal ${index + 1} must include at least one role.`);
    }
    for (const role of row.roles) {
      if (!REQUIRED_ROLES.has(role)) {
        errors.push(`API_KEYS principal ${index + 1} has unknown role ${role}.`);
      }
    }
  }
  return errors;
}

function parseApiKeys(input) {
  const text = String(input ?? "").trim();
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    return JSON.parse(text).map((row) => ({
      token: String(row.token ?? ""),
      tenantId: row.tenantId ?? "",
      roles: Array.isArray(row.roles) ? row.roles : parseRoles(row.roles)
    }));
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [token, tenantId, roles] = item.split("|");
      return {
        token: token ?? "",
        tenantId: tenantId ?? "",
        roles: parseRoles(roles)
      };
    });
}

function parseRoles(value) {
  return String(value ?? "")
    .split(";")
    .map((role) => role.trim())
    .filter(Boolean);
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value ?? "")
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = validateProductionEnvironment();
  for (const warning of result.warnings) {
    console.warn(`warning: ${warning}`);
  }
  if (!result.ok) {
    console.error("Production environment check failed:");
    for (const error of result.errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }
  console.log("Production environment check passed.");
}
