import { timingSafeEqual } from "node:crypto";

export function createAuthPolicy(options = {}) {
  const authRequired =
    options.authRequired ??
    (process.env.REQUIRE_AUTH === "true" || process.env.NODE_ENV === "production");
  const defaultTenantId = options.defaultTenantId ?? null;
  const principals = parseApiKeys(options.apiKeys ?? process.env.API_KEYS, defaultTenantId);

  if (authRequired && principals.length === 0) {
    throw new Error("API_KEYS is required when authentication is required.");
  }

  return {
    authRequired,
    defaultTenantId,
    principals
  };
}

export function authenticateRequest(headers, policy) {
  if (!policy.authRequired) {
    return {
      ok: true,
      principal: {
        actorId: null,
        tenantId: policy.defaultTenantId,
        roles: ["ADMIN"],
        authMode: "development"
      }
    };
  }

  const token = extractBearerToken(headers.authorization);
  if (!token) {
    return { ok: false, statusCode: 401, error: "missing_bearer_token" };
  }

  const principal = policy.principals.find((item) => tokensEqual(item.token, token));
  if (!principal) {
    return { ok: false, statusCode: 401, error: "invalid_bearer_token" };
  }

  return {
    ok: true,
    principal: {
      actorId: principal.actorId,
      tenantId: principal.tenantId,
      roles: principal.roles,
      authMode: "api_key"
    }
  };
}

export function requireRole(principal, allowedRoles) {
  if (!allowedRoles || allowedRoles.length === 0) {
    return true;
  }
  const roles = new Set(principal.roles ?? []);
  return roles.has("ADMIN") || allowedRoles.some((role) => roles.has(role));
}

export function resolveTenantId(requestedTenantId, context, fallbackTenantId) {
  const tenantId = requestedTenantId ?? context?.principal?.tenantId ?? fallbackTenantId;
  const principalTenantId = context?.principal?.tenantId;
  if (
    context?.authRequired &&
    principalTenantId &&
    tenantId &&
    tenantId !== principalTenantId
  ) {
    const error = new Error("forbidden_cross_tenant_access");
    error.statusCode = 403;
    error.code = "forbidden_cross_tenant_access";
    throw error;
  }
  return tenantId;
}

function parseApiKeys(input, defaultTenantId) {
  const text = String(input ?? "").trim();
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    const rows = JSON.parse(text);
    return rows.map((row) => normalizePrincipal(row, defaultTenantId));
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [token, tenantId, roles, actorId] = item.split("|");
      return normalizePrincipal(
        {
          token,
          tenantId: tenantId || defaultTenantId,
          roles: roles ? roles.split(";") : ["ADMIN"],
          actorId: actorId || null
        },
        defaultTenantId
      );
    });
}

function normalizePrincipal(row, defaultTenantId) {
  if (!row.token) {
    throw new Error("API key principal is missing token.");
  }
  return {
    token: String(row.token),
    tenantId: row.tenantId ?? defaultTenantId,
    roles: Array.isArray(row.roles)
      ? row.roles
      : String(row.roles ?? "ADMIN")
          .split(";")
          .map((role) => role.trim())
          .filter(Boolean),
    actorId: row.actorId ?? null
  };
}

function extractBearerToken(value) {
  const match = String(value ?? "").match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? null;
}

function tokensEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}
