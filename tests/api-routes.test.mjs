import assert from "node:assert/strict";
import { createExposure } from "../packages/domain/src/index.mjs";
import { createMemoryRepository } from "../packages/persistence/src/index.mjs";
import { createApiServer } from "../apps/api/src/server.mjs";
import { createHash, createHmac } from "node:crypto";

const tenantId = "00000000-0000-4000-8000-000000000001";
const tests = [];

test("API exposes health, data-quality checks, and case evidence packet controls", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      reportSigningSecret: "test-report-signing-secret",
      reportSigningKeyId: "test-key-1"
    }
  });
  const baseUrl = await listen(server);

  try {
    const health = await requestJson(`${baseUrl}/health`);
    assert.equal(health.status, "ok");
    assert.equal(health.repository, "memory");
    const ready = await requestJson(`${baseUrl}/ready`);
    assert.equal(ready.status, "ready");
    assert.equal(ready.checks.repository, "ok");
    assert.equal(ready.checks.entitiesReadable, true);
    const healthWithRequestId = await rawRequest(`${baseUrl}/health`, {
      headers: { "x-request-id": "test-request-1" }
    });
    assert.equal(healthWithRequestId.headers["x-request-id"], "test-request-1");

    const dq = await requestJson(`${baseUrl}/data-quality/checks`, {
      method: "POST",
      body: JSON.stringify({})
    });
    assert.equal(dq.data.summary.decisionReady, false);
    assert.equal(dq.data.summary.blocking, 1);

    const finding = dq.data.findings.find((item) => item.blocking);
    const createdCase = await requestJson(`${baseUrl}/cases`, {
      method: "POST",
      body: JSON.stringify({
        caseType: "DATA_QUALITY_REVIEW",
        title: "Data quality blocker review",
        priority: "HIGH",
        subjectType: finding.subjectType,
        subjectId: finding.subjectId,
        exposureIds: finding.relatedExposureIds
      })
    });
    const packet = await requestJson(`${baseUrl}/cases/${createdCase.data.id}/packet`);

    assert.equal(packet.data.dataQualitySummary.blocking, 1);
    assert.equal(packet.data.dataQualityFindings[0].ruleId, "dq/unresolved-exposure/v1");
    assert.equal(packet.data.exportVersion, "case-evidence-packet/v1");
    assert.equal(packet.data.packetVersion, "case-evidence-packet/v1");
    assert.equal(packet.data.schemaVersion, "case-evidence-packet/v1");

    const claimPacket = await requestJson(
      `${baseUrl}/ontology/claims/90000000-0000-4000-8000-000000000001`
    );
    assert.equal(claimPacket.data.packetVersion, "claim-evidence-packet/v1");
    assert.equal(claimPacket.data.schemaVersion, "claim-evidence-packet/v1");
  } finally {
    await close(server);
  }
});

test("API import validation failures become persisted failed jobs", async () => {
  const repository = createMemoryRepository(createApiFixtures({ counterparties: [], exposures: [] }));
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      reportSigningSecret: "test-report-signing-secret",
      reportSigningKeyId: "test-key-1"
    }
  });
  const baseUrl = await listen(server);

  try {
    const result = await requestJson(`${baseUrl}/imports/client-csv`, {
      method: "POST",
      body: JSON.stringify({
        sourceName: "bad-upload",
        counterpartiesCsv: "source_system,source_record_id,display_name\ncrm,CP-1,Bad Counterparty",
        exposuresCsv:
          "source_system,source_record_id,counterparty_source_record_id,exposure_type,exposure_measure,amount,currency,as_of_date\ncrm,EXP-1,CP-1,DEPOSIT,OUTSTANDING,not-a-number,EUR,2026-04-30"
      })
    });
    const imports = await requestJson(`${baseUrl}/imports`);

    assert.equal(result.data.job.status, "FAILED");
    assert.equal(imports.data[0].status, "FAILED");
    assert.equal(imports.data[0].errors[0].field, "amount");
  } finally {
    await close(server);
  }
});

test("API imports LEI reference entities and ownership relationships", async () => {
  const repository = createMemoryRepository(createApiFixtures({
    entities: [],
    relationships: [],
    sourceRecords: [],
    evidence: [],
    ontologyClaims: []
  }));
  const server = createApiServer({ repository, tenantId });
  const baseUrl = await listen(server);

  try {
    const result = await requestJson(`${baseUrl}/imports/reference-csv`, {
      method: "POST",
      body: JSON.stringify({
        sourceName: "GLEIF CSV",
        entitiesCsv: [
          "lei,legal_name,jurisdiction,legal_form_code,entity_status,observed_at",
          "529900T8BM49AURSDO55,Example Bank AG,DE,6QQB,ACTIVE,2026-04-30T00:00:00Z",
          "213800D1EI4B9WTWWD28,Example Bank Holding AG,DE,SE,ACTIVE,2026-04-30T00:00:00Z"
        ].join("\n"),
        relationshipsCsv: [
          "source_lei,target_lei,relationship_type,ownership_percentage,confidence,status,valid_from",
          "529900T8BM49AURSDO55,213800D1EI4B9WTWWD28,ULTIMATE_ACCOUNTING_PARENT,100,1,APPROVED,2026-04-30"
        ].join("\n")
      })
    });
    const entities = await requestJson(`${baseUrl}/entities`);
    const claims = await requestJson(`${baseUrl}/ontology/claims`);
    const parentAggregation = await requestJson(`${baseUrl}/exposures/aggregations?groupBy=ultimate_parent`);

    assert.equal(result.data.job.status, "COMPLETED");
    assert.equal(result.data.imported.entities, 2);
    assert.equal(result.data.imported.relationships, 1);
    assert.equal(entities.data.length, 2);
    assert.equal(claims.data[0].predicate, "ULTIMATELY_CONSOLIDATED_BY");
    assert.equal(parentAggregation.data.length, 1);
    assert.equal(parentAggregation.data[0].amount, 6_000_000);
  } finally {
    await close(server);
  }
});

test("API auth requires bearer token and blocks cross-tenant access", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      authRequired: true,
      apiKeys: `test-token|${tenantId}|ANALYST|analyst-1`
    }
  });
  const baseUrl = await listen(server);

  try {
    const health = await requestJson(`${baseUrl}/health`);
    assert.equal(health.status, "ok");

    const unauthorized = await rawRequest(`${baseUrl}/entities`);
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.body.error, "missing_bearer_token");

    const authorized = await requestJson(`${baseUrl}/entities`, {
      headers: authHeaders()
    });
    assert.equal(authorized.data.length, 1);

    const forbidden = await rawRequest(`${baseUrl}/cases`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        tenantId: "99999999-0000-4000-8000-000000000999",
        caseType: "GENERAL_REVIEW",
        title: "Wrong tenant"
      })
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error, "forbidden_cross_tenant_access");
  } finally {
    await close(server);
  }
});

test("API CORS allows browser authorization headers", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({ repository, tenantId });
  const baseUrl = await listen(server);

  try {
    const response = await fetch(`${baseUrl}/entities`, {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:5173",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization,content-type,x-request-id"
      }
    });
    assert.equal(response.status, 204);
    const allowedHeaders = response.headers.get("access-control-allow-headers");
    assert.match(allowedHeaders, /authorization/);
    assert.match(allowedHeaders, /x-request-id/);
  } finally {
    await close(server);
  }
});

test("API blocks direct cross-tenant object reads", async () => {
  const otherTenantId = "99999999-0000-4000-8000-000000000999";
  const otherCaseId = "40000000-0000-4000-8000-000000000999";
  const otherClaimId = "90000000-0000-4000-8000-000000000999";
  const otherScenarioId = "70000000-0000-4000-8000-000000000999";
  const repository = createMemoryRepository(createApiFixtures({
    tenants: [
      { id: tenantId, name: "Default Tenant" },
      { id: otherTenantId, name: "Other Tenant" }
    ],
    cases: [
      {
        id: otherCaseId,
        tenantId: otherTenantId,
        caseType: "GENERAL_REVIEW",
        title: "Other tenant case",
        status: "OPEN",
        priority: "HIGH",
        claimIds: [],
        exposureIds: [],
        notes: [],
        createdAt: "2026-04-30T00:00:00.000Z",
        updatedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    ontologyClaims: [
      {
        id: otherClaimId,
        tenantId: otherTenantId,
        subjectType: "LEGAL_ENTITY",
        subjectId: "10000000-0000-4000-8000-000000000001",
        predicate: "HAS_RISK_FLAG",
        objectType: "RISK_FLAG",
        objectId: "MANUAL_REVIEW",
        assertionKind: "OBSERVED",
        confidence: 1,
        status: "ACTIVE",
        explanation: {},
        createdAt: "2026-04-30T00:00:00.000Z",
        updatedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    scenarios: [
      {
        id: otherScenarioId,
        tenantId: otherTenantId,
        name: "Other tenant scenario",
        shockType: "ENTITY",
        parameters: {},
        ruleVersion: "scenario-rules/v1",
        createdAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    scenarioResults: [
      {
        id: "71000000-0000-4000-8000-000000000999",
        scenarioId: otherScenarioId,
        result: { scenarioName: "Other tenant scenario", impactedEntities: [], paths: [] },
        createdAt: "2026-04-30T00:00:00.000Z"
      }
    ]
  }));
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      authRequired: true,
      apiKeys: `test-token|${tenantId}|ANALYST|analyst-1`
    }
  });
  const baseUrl = await listen(server);

  try {
    const caseRead = await rawRequest(`${baseUrl}/cases/${otherCaseId}`, {
      headers: authHeaders()
    });
    assert.equal(caseRead.status, 403);

    const casePacket = await rawRequest(`${baseUrl}/cases/${otherCaseId}/packet`, {
      headers: authHeaders()
    });
    assert.equal(casePacket.status, 403);

    const claimPacket = await rawRequest(`${baseUrl}/ontology/claims/${otherClaimId}`, {
      headers: authHeaders()
    });
    assert.equal(claimPacket.status, 403);

    const scenarioResult = await rawRequest(`${baseUrl}/scenarios/${otherScenarioId}/results`, {
      headers: authHeaders()
    });
    assert.equal(scenarioResult.status, 404);
  } finally {
    await close(server);
  }
});

test("API case packets do not include cross-tenant linked evidence", async () => {
  const otherTenantId = "99999999-0000-4000-8000-000000000999";
  const sameTenantExposureId = "30000000-0000-4000-8000-000000000001";
  const otherTenantExposureId = "30000000-0000-4000-8000-000000000999";
  const sameTenantClaimId = "90000000-0000-4000-8000-000000000001";
  const otherTenantClaimId = "90000000-0000-4000-8000-000000000999";
  const caseId = "40000000-0000-4000-8000-000000000001";
  const repository = createMemoryRepository(createApiFixtures({
    tenants: [
      { id: tenantId, name: "Default Tenant" },
      { id: otherTenantId, name: "Other Tenant" }
    ],
    exposures: [
      createExposure({
        id: sameTenantExposureId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-001",
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 6_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: otherTenantExposureId,
        tenantId: otherTenantId,
        sourceSystem: "other",
        sourceRecordId: "EXP-999",
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 99_000_000,
        currency: "USD",
        asOfDate: "2026-04-30"
      })
    ],
    ontologyClaims: [
      ...createApiFixtures().ontologyClaims,
      {
        id: otherTenantClaimId,
        tenantId: otherTenantId,
        subjectType: "LEGAL_ENTITY",
        subjectId: "10000000-0000-4000-8000-000000000001",
        predicate: "HAS_RISK_FLAG",
        objectType: "RISK_FLAG",
        objectId: "OTHER_TENANT_FLAG",
        assertionKind: "OBSERVED",
        confidence: 1,
        status: "ACTIVE",
        explanation: {},
        createdAt: "2026-04-30T00:00:00.000Z",
        updatedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    cases: [
      {
        id: caseId,
        tenantId,
        caseType: "GENERAL_REVIEW",
        title: "Tenant-safe packet",
        status: "OPEN",
        priority: "HIGH",
        claimIds: [sameTenantClaimId, otherTenantClaimId],
        exposureIds: [sameTenantExposureId, otherTenantExposureId],
        notes: [],
        createdAt: "2026-04-30T00:00:00.000Z",
        updatedAt: "2026-04-30T00:00:00.000Z"
      }
    ]
  }));
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      reportSigningSecret: "test-report-signing-secret",
      reportSigningKeyId: "test-key-1"
    }
  });
  const baseUrl = await listen(server);

  try {
    const packet = await requestJson(`${baseUrl}/cases/${caseId}/packet`);
    assert.deepEqual(packet.data.exposures.map((exposure) => exposure.id), [sameTenantExposureId]);
    assert.deepEqual(packet.data.claims.map((claimPacket) => claimPacket.claim.id), [sameTenantClaimId]);
    assert.equal(packet.data.decisionSummary.linkedEvidence.exposures, 1);
    assert.equal(packet.data.decisionSummary.linkedEvidence.claims, 1);
  } finally {
    await close(server);
  }
});

test("API exposure views aggregate only the caller tenant", async () => {
  const otherTenantId = "99999999-0000-4000-8000-000000000999";
  const entityId = "10000000-0000-4000-8000-000000000001";
  const repository = createMemoryRepository(createApiFixtures({
    tenants: [
      { id: tenantId, name: "Default Tenant" },
      { id: otherTenantId, name: "Other Tenant" }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000001",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-001",
        resolvedEntityId: entityId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 6_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000999",
        tenantId: otherTenantId,
        sourceSystem: "other",
        sourceRecordId: "EXP-999",
        resolvedEntityId: entityId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 99_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ]
  }));
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      authRequired: true,
      apiKeys: `test-token|${tenantId}|ANALYST|analyst-1`
    }
  });
  const baseUrl = await listen(server);

  try {
    const aggregation = await requestJson(`${baseUrl}/exposures/aggregations?groupBy=entity`, {
      headers: authHeaders()
    });
    const row = aggregation.data.find((item) => item.groupEntityId === entityId);
    assert.equal(row.amount, 6_000_000);
    assert.deepEqual(row.exposureIds, ["30000000-0000-4000-8000-000000000001"]);

    const profile = await requestJson(`${baseUrl}/entities/${entityId}/profile`, {
      headers: authHeaders()
    });
    assert.equal(profile.data.exposureSummary.directTotal, 6_000_000);
    assert.deepEqual(profile.data.directExposures.map((exposure) => exposure.id), [
      "30000000-0000-4000-8000-000000000001"
    ]);
  } finally {
    await close(server);
  }
});

test("API readiness response does not expose dependency exception messages", async () => {
  const repository = {
    kind: "memory",
    listEntities: async () => {
      throw new Error("postgres://user:secret@db.internal:5432/risk");
    },
    listCases: async () => [],
    listDataQualityFindings: async () => []
  };
  const server = createApiServer({ repository, tenantId });
  const baseUrl = await listen(server);

  try {
    const response = await rawRequest(`${baseUrl}/ready`);
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "dependency_unavailable");
    assert.equal(JSON.stringify(response.body).includes("secret@db.internal"), false);
  } finally {
    await close(server);
  }
});

test("API RBAC separates viewer, analyst, and admin workflows", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      authRequired: true,
      apiKeys: [
        `viewer-token|${tenantId}|VIEWER|viewer-1`,
        `analyst-token|${tenantId}|ANALYST|analyst-1`,
        `admin-token|${tenantId}|ADMIN|admin-1`
      ].join(",")
    }
  });
  const baseUrl = await listen(server);

  try {
    const viewerEntities = await requestJson(`${baseUrl}/entities`, {
      headers: authHeaders("viewer-token")
    });
    assert.equal(viewerEntities.data.length, 1);

    const viewerMutation = await rawRequest(`${baseUrl}/data-quality/checks`, {
      method: "POST",
      headers: authHeaders("viewer-token"),
      body: JSON.stringify({})
    });
    assert.equal(viewerMutation.status, 403);
    assert.equal(viewerMutation.body.error, "forbidden_role");

    const analystImports = await requestJson(`${baseUrl}/imports`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(Array.isArray(analystImports.data), true);

    const viewerImports = await rawRequest(`${baseUrl}/imports`, {
      headers: authHeaders("viewer-token")
    });
    assert.equal(viewerImports.status, 403);

    const analystAudit = await rawRequest(`${baseUrl}/audit-events`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(analystAudit.status, 403);

    const adminAudit = await requestJson(`${baseUrl}/audit-events`, {
      headers: authHeaders("admin-token")
    });
    assert.equal(Array.isArray(adminAudit.data), true);

    const adminAuditVerification = await requestJson(`${baseUrl}/audit-events/verify`, {
      headers: authHeaders("admin-token")
    });
    assert.equal(adminAuditVerification.data.verified, true);

    const analystAuditVerification = await rawRequest(`${baseUrl}/audit-events/verify`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(analystAuditVerification.status, 403);
  } finally {
    await close(server);
  }
});

test("API supports role-safe web refresh endpoints", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      authRequired: true,
      apiKeys: [
        `viewer-token|${tenantId}|VIEWER|viewer-1`,
        `analyst-token|${tenantId}|ANALYST|analyst-1`
      ].join(",")
    }
  });
  const baseUrl = await listen(server);

  try {
    const requiredRefreshPaths = [
      "/entities",
      "/scenarios",
      "/counterparties?statuses=REVIEW_REQUIRED,MATCHED",
      "/entity-resolution/candidates?statuses=PROPOSED",
      "/assertions?assertionType=DO_NOT_MERGE",
      "/exposures/aggregations?groupBy=entity",
      "/ontology/claims",
      "/cases",
      "/data-quality/findings"
    ];

    for (const path of requiredRefreshPaths) {
      const analystResponse = await rawRequest(`${baseUrl}${path}`, {
        headers: authHeaders("analyst-token")
      });
      assert.equal(analystResponse.status, 200, `analyst refresh path failed: ${path}`);

      const viewerResponse = await rawRequest(`${baseUrl}${path}`, {
        headers: authHeaders("viewer-token")
      });
      assert.equal(viewerResponse.status, 200, `viewer refresh path failed: ${path}`);
    }

    const analystImports = await rawRequest(`${baseUrl}/imports`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(analystImports.status, 200);

    const viewerImports = await rawRequest(`${baseUrl}/imports`, {
      headers: authHeaders("viewer-token")
    });
    assert.equal(viewerImports.status, 403);

    const analystAudit = await rawRequest(`${baseUrl}/audit-events`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(analystAudit.status, 403);

    const analystAuditVerification = await rawRequest(`${baseUrl}/audit-events/verify`, {
      headers: authHeaders("analyst-token")
    });
    assert.equal(analystAuditVerification.status, 403);
  } finally {
    await close(server);
  }
});

test("API blocks case closure with data-quality blockers unless override rationale is supplied", async () => {
  const repository = createMemoryRepository(createApiFixtures());
  const server = createApiServer({ repository, tenantId });
  const baseUrl = await listen(server);

  try {
    const dq = await requestJson(`${baseUrl}/data-quality/checks`, {
      method: "POST",
      body: JSON.stringify({})
    });
    const finding = dq.data.findings.find((item) => item.blocking);
    const createdCase = await requestJson(`${baseUrl}/cases`, {
      method: "POST",
      body: JSON.stringify({
        caseType: "DATA_QUALITY_REVIEW",
        title: "Data quality blocker review",
        priority: "HIGH",
        subjectType: finding.subjectType,
        subjectId: finding.subjectId,
        exposureIds: finding.relatedExposureIds
      })
    });

    const blocked = await rawRequest(`${baseUrl}/cases/${createdCase.data.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "CLOSED" })
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error, "case_closure_blocked_by_data_quality");

    const closed = await requestJson(`${baseUrl}/cases/${createdCase.data.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "CLOSED",
        controlOverride: {
          reason: "Reviewed unresolved exposure with treasury owner and accepted temporary override.",
          acknowledgedBlockingFindings: true
        }
      })
    });
    const packet = await requestJson(`${baseUrl}/cases/${createdCase.data.id}/packet`);

    assert.equal(closed.data.status, "CLOSED");
    assert.equal(packet.data.case.controlOverride.acknowledgedBlockingFindings, true);
    assert.equal(packet.data.decisionSummary.summaryVersion, "case-decision-summary/v1");
    assert.equal(packet.data.decisionSummary.controls.blockingFindings, 1);
    assert.equal(packet.data.decisionSummary.controls.overrideProvided, true);
    assert.equal(packet.data.decisionSummary.decisionReady, false);
    assert.equal(packet.data.decisionSummary.missing.includes("owner"), true);
    assert.equal(packet.data.decisionSummary.linkedEvidence.exposures, 1);
  } finally {
    await close(server);
  }
});

test("API exposes versioned exposure concentration report", async () => {
  const parentEntityId = "10000000-0000-4000-8000-000000000002";
  const repository = createMemoryRepository(createApiFixtures({
    entities: [
      {
        id: "10000000-0000-4000-8000-000000000001",
        lei: "529900T8BM49AURSDO55",
        legalName: "Example Bank AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      },
      {
        id: parentEntityId,
        lei: "213800D1EI4B9WTWWD28",
        legalName: "Example Bank Holding AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      }
    ],
    relationships: [
      {
        id: "40000000-0000-4000-8000-000000000001",
        sourceEntityId: "10000000-0000-4000-8000-000000000001",
        targetEntityId: parentEntityId,
        relationshipType: "ULTIMATE_ACCOUNTING_PARENT",
        confidence: 1,
        status: "ACTIVE",
        evidenceId: null,
        source: "GLEIF"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000001",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-001",
        counterpartyId: "20000000-0000-4000-8000-000000000001",
        resolvedEntityId: "10000000-0000-4000-8000-000000000001",
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 6_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000002",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-002",
        counterpartyId: "20000000-0000-4000-8000-000000000001",
        exposureType: "RECEIVABLE",
        measure: "OUTSTANDING",
        amount: 2_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ]
  }));
  const server = createApiServer({
    repository,
    tenantId,
    security: {
      reportSigningSecret: "test-report-signing-secret",
      reportSigningKeyId: "test-key-1"
    }
  });
  const baseUrl = await listen(server);

  try {
    await requestJson(`${baseUrl}/data-quality/checks`, {
      method: "POST",
      body: JSON.stringify({})
    });
    const report = await requestJson(`${baseUrl}/reports/exposure-concentration`);

    assert.equal(report.data.schemaVersion, "exposure-concentration-report/v1");
    assert.equal(report.data.reportType, "EXPOSURE_CONCENTRATION");
    assert.equal(report.data.summary.totalExposure, 8_000_000);
    assert.equal(report.data.summary.unresolvedExposure, 2_000_000);
    assert.equal(report.data.summary.parentGroups, 2);
    assert.equal(report.data.topConcentrations[0].legalName, "Example Bank AG");
    assert.equal(report.data.parentConcentrations[0].groupEntityId, parentEntityId);
    assert.equal(report.data.unresolvedConcentrations[0].groupEntityId, "UNRESOLVED");
    assert.equal(report.data.dataQuality.summary.decisionReady, false);
    assert.equal(report.data.evidence.auditIntegrity.verified, true);
    assert.equal(report.data.integrity.algorithm, "sha256");
    assert.equal(report.data.integrity.canonicalization, "stable-json/v1");
    assert.equal(report.data.integrity.signed, true);
    assert.equal(report.data.integrity.signatureAlgorithm, "hmac-sha256");
    assert.equal(report.data.integrity.signatureKeyId, "test-key-1");
    assert.equal(report.data.integrity.contentHash.length, 64);
    assert.equal(
      report.data.integrity.contentHash,
      createHash("sha256")
        .update(stableJson({ ...report.data, integrity: undefined }))
        .digest("hex")
    );
    assert.equal(
      report.data.integrity.signature,
      createHmac("sha256", "test-report-signing-secret")
        .update(stableJson({ ...report.data, integrity: undefined }))
        .digest("hex")
    );

    const artifact = await requestJson(`${baseUrl}/reports/exposure-concentration`, {
      method: "POST",
      body: JSON.stringify({})
    });
    const artifacts = await requestJson(`${baseUrl}/reports?reportType=EXPOSURE_CONCENTRATION`);
    const loadedArtifact = await requestJson(`${baseUrl}/reports/${artifact.data.id}`);

    assert.equal(artifact.data.reportType, "EXPOSURE_CONCENTRATION");
    assert.equal(artifact.data.schemaVersion, "exposure-concentration-report/v1");
    assert.equal(artifact.data.contentHash, artifact.data.payload.integrity.contentHash);
    assert.equal(artifact.data.payload.integrity.signed, true);
    assert.equal(artifacts.data.length, 1);
    assert.equal(loadedArtifact.data.id, artifact.data.id);
    assert.equal(loadedArtifact.data.payload.summary.totalExposure, 8_000_000);
  } finally {
    await close(server);
  }
});

function createApiFixtures(overrides = {}) {
  const entityId = "10000000-0000-4000-8000-000000000001";
  const counterpartyId = "20000000-0000-4000-8000-000000000001";
  return {
    tenants: [{ id: tenantId, name: "Default Tenant" }],
    entities: [
      {
        id: entityId,
        lei: "529900T8BM49AURSDO55",
        legalName: "Example Bank AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      }
    ],
    counterparties: [
      {
        id: counterpartyId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-001",
        displayName: "Example Bank Frankfurt Branch",
        country: "DE",
        providedLei: null,
        status: "REVIEW_REQUIRED"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000001",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-001",
        counterpartyId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 6_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ],
    ontologyClaims: [
      {
        id: "90000000-0000-4000-8000-000000000001",
        tenantId,
        subjectType: "LEGAL_ENTITY",
        subjectId: entityId,
        predicate: "HAS_RISK_FLAG",
        objectType: "RISK_FLAG",
        objectId: "MANUAL_REVIEW",
        assertionKind: "OBSERVED",
        confidence: 1,
        status: "ACTIVE",
        validFrom: "2026-04-30",
        validTo: null,
        evidenceId: "50000000-0000-4000-8000-000000000001",
        sourceRecordId: null,
        ruleId: "manual-review/v1",
        relatedResourceType: "LEGAL_ENTITY",
        relatedResourceId: entityId,
        explanation: {},
        createdBy: "analyst-1",
        reviewedBy: null,
        createdAt: "2026-04-30T00:00:00.000Z",
        updatedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    evidence: [
      {
        id: "50000000-0000-4000-8000-000000000001",
        sourceRecordId: null,
        sourceName: "Analyst review",
        reliabilityScore: 1,
        observedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    ...overrides
  };
}

async function requestJson(url, options = {}) {
  const { headers, ...rest } = options;
  const response = await fetch(url, {
    ...rest,
    headers: { "content-type": "application/json", ...(headers ?? {}) }
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`${response.status} ${JSON.stringify(body)}`);
  }
  return body;
}

async function rawRequest(url, options = {}) {
  const { headers, ...rest } = options;
  const response = await fetch(url, {
    ...rest,
    headers: { "content-type": "application/json", ...(headers ?? {}) }
  });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    body: await response.json()
  };
}

function authHeaders(token = "test-token") {
  return {
    authorization: `Bearer ${token}`
  };
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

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
