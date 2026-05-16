import { createServer } from "node:http";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { parse, pathToFileURL } from "node:url";
import {
  createEntityRelationship,
  createExposure,
  createLegalEntity,
  EntityStatus,
  ReviewStatus
} from "../../../packages/domain/src/index.mjs";
import {
  aggregateExposures,
  createRepository,
  summarizeExposure,
  verifyAuditEventChain
} from "../../../packages/persistence/src/index.mjs";
import {
  runConservativeFuzzyNameResolution,
  runExactLeiResolution
} from "../../../packages/entity-resolution/src/index.mjs";
import {
  buildScenarioReport,
  runEntityShockScenario
} from "../../../packages/scenario/src/index.mjs";
import {
  runDataQualityChecks,
  selectFindingsForCase,
  selectFindingsForScenarioReport,
  summarizeDataQualityFindings
} from "../../../packages/data-quality/src/index.mjs";
import {
  authenticateRequest,
  createAuthPolicy,
  requireRole,
  resolveTenantId
} from "../../../packages/security/src/index.mjs";

const CASE_PACKET_SCHEMA_VERSION = "case-evidence-packet/v1";
const CLAIM_PACKET_SCHEMA_VERSION = "claim-evidence-packet/v1";
const EXPOSURE_CONCENTRATION_REPORT_SCHEMA_VERSION = "exposure-concentration-report/v1";

export function createApiServer({ repository, tenantId, security = {} }) {
  const authPolicy = createAuthPolicy({
    ...security,
    defaultTenantId: tenantId
  });
  const requestLoggingEnabled =
    security.requestLoggingEnabled ?? process.env.REQUEST_LOGS === "true";
  const reportSigning = {
    secret: security.reportSigningSecret ?? process.env.REPORT_SIGNING_SECRET ?? null,
    keyId: security.reportSigningKeyId ?? process.env.REPORT_SIGNING_KEY_ID ?? null
  };
  const routes = [
  {
    method: "GET",
    pattern: /^\/health$/,
    public: true,
    handler: () => ({ status: "ok", service: "counterparty-intel-api", repository: repository.kind })
  },
  {
    method: "GET",
    pattern: /^\/ready$/,
    public: true,
    handler: async () => readinessCheck(repository)
  },
  {
    method: "GET",
    pattern: /^\/entities$/,
    handler: async () => ({ data: await repository.listEntities() })
  },
  {
    method: "GET",
    pattern: /^\/counterparties$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listInternalCounterparties({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        statuses: parseCsvQuery(query.statuses)
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/imports$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listImportJobs({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        status: query.status,
        importType: query.importType
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/data-quality\/findings$/,
    handler: async (_match, query, _request, context) => {
      const findings = await repository.listDataQualityFindings({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        status: query.status,
        severity: query.severity,
        blocking: parseBooleanQuery(query.blocking)
      });
      return { data: findings, summary: summarizeDataQualityFindings(findings) };
    }
  },
  {
    method: "POST",
    pattern: /^\/data-quality\/checks$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const checkTenantId = resolveTenantId(body.tenantId, context, tenantId);
      const result = await runDataQualityChecks(repository, {
        tenantId: checkTenantId,
        policy: body.policy,
        policyId: body.policyId,
        policyVersion: body.policyVersion,
        highValueThreshold: body.highValueThreshold,
        claimConfidenceThreshold: body.claimConfidenceThreshold
      });
      const findings = await repository.replaceDataQualityFindings({
        tenantId: checkTenantId,
        findings: result.findings
      });
      return {
        data: {
          ...result,
          findings,
          summary: summarizeDataQualityFindings(findings)
        }
      };
    }
  },
  {
    method: "POST",
    pattern: /^\/imports\/client-csv$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const result = await importClientCsv(repository, {
        tenantId: resolveTenantId(body.tenantId, context, tenantId),
        sourceName: body.sourceName ?? "client-csv",
        counterpartiesCsv: body.counterpartiesCsv ?? "",
        exposuresCsv: body.exposuresCsv ?? "",
        createdBy: context.principal.actorId ?? body.createdBy ?? null
      });
      return { data: result };
    }
  },
  {
    method: "POST",
    pattern: /^\/imports\/reference-csv$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const result = await importReferenceCsv(repository, {
        tenantId: resolveTenantId(body.tenantId, context, tenantId),
        sourceName: body.sourceName ?? "reference-upload",
        entitiesCsv: body.entitiesCsv ?? "",
        relationshipsCsv: body.relationshipsCsv ?? "",
        createdBy: context.principal.actorId ?? body.createdBy ?? null
      });
      return { data: result };
    }
  },
  {
    method: "GET",
    pattern: /^\/cases$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listCases({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        status: query.status,
        caseType: query.caseType,
        subjectType: query.subjectType,
        subjectId: query.subjectId,
        scenarioId: query.scenarioId
      })
    })
  },
  {
    method: "POST",
    pattern: /^\/cases$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const investigationCase = await repository.createCase({
        tenantId: resolveTenantId(body.tenantId, context, tenantId),
        caseType: body.caseType ?? "GENERAL_REVIEW",
        title: body.title ?? defaultCaseTitle(body),
        status: body.status ?? "OPEN",
        priority: body.priority ?? "MEDIUM",
        subjectType: body.subjectType ?? null,
        subjectId: body.subjectId ?? null,
        scenarioId: body.scenarioId ?? null,
        claimIds: body.claimIds ?? [],
        exposureIds: body.exposureIds ?? [],
        owner: body.owner ?? null,
        disposition: body.disposition ?? null,
        createdBy: context.principal.actorId ?? body.createdBy ?? null
      });
      return { data: investigationCase };
    }
  },
  {
    method: "GET",
    pattern: /^\/cases\/([^/]+)$/,
    handler: async ([, caseId], _query, _request, context) => {
      const investigationCase = await repository.getCase(caseId);
      if (!investigationCase) {
        return notFound("case_not_found");
      }
      enforceResourceTenant(investigationCase.tenantId, context, tenantId);
      return { data: investigationCase };
    }
  },
  {
    method: "GET",
    pattern: /^\/cases\/([^/]+)\/packet$/,
    handler: async ([, caseId], _query, _request, context) => {
      const investigationCase = await repository.getCase(caseId);
      if (!investigationCase) {
        return notFound("case_not_found");
      }
      enforceResourceTenant(investigationCase.tenantId, context, tenantId);
      const packet = await buildCasePacket(repository, caseId);
      if (!packet) {
        return notFound("case_not_found");
      }
      return { data: packet };
    }
  },
  {
    method: "PATCH",
    pattern: /^\/cases\/([^/]+)$/,
    roles: ["ANALYST"],
    handler: async ([, caseId], _query, request, context) => {
      const body = await readJson(request);
      const existingCase = await repository.getCase(caseId);
      if (!existingCase) {
        return notFound("case_not_found");
      }
      enforceResourceTenant(existingCase.tenantId, context, tenantId);
      await enforceCaseClosureControls(repository, existingCase, body);
      const investigationCase = await repository.updateCase(caseId, {
        ...body,
        actorId: context.principal.actorId ?? body.actorId ?? null
      });
      return { data: investigationCase };
    }
  },
  {
    method: "POST",
    pattern: /^\/entity-resolution\/jobs$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const method = body.method ?? "EXACT_LEI";
      const options = {
        tenantId: resolveTenantId(body.tenantId, context, tenantId),
        minimumScore: body.minimumScore,
        maxCandidatesPerCounterparty: body.maxCandidatesPerCounterparty
      };
      const result =
        method === "FUZZY_NAME_JURISDICTION"
          ? await runConservativeFuzzyNameResolution(repository, options)
          : await runExactLeiResolution(repository, options);
      return { data: result };
    }
  },
  {
    method: "GET",
    pattern: /^\/entity-resolution\/candidates$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listMatchCandidates({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        internalCounterpartyId: query.internalCounterpartyId,
        statuses: parseCsvQuery(query.statuses)
      })
    })
  },
  {
    method: "POST",
    pattern: /^\/entity-resolution\/candidates\/([^/]+)\/approve$/,
    roles: ["ANALYST"],
    handler: async ([, candidateId], _query, _request, context) => {
      const candidate = await repository.approveMatchCandidate(candidateId, {
        actorId: context.principal.actorId ?? null
      });
      if (!candidate) {
        return notFound("candidate_not_found");
      }
      return { data: candidate };
    }
  },
  {
    method: "POST",
    pattern: /^\/entity-resolution\/candidates\/([^/]+)\/do-not-merge$/,
    roles: ["ANALYST"],
    handler: async ([, candidateId], _query, request, context) => {
      const body = await readJson(request);
      const candidates = await repository.listMatchCandidates({});
      const candidate = candidates.find((item) => item.id === candidateId);
      if (!candidate) {
        return notFound("candidate_not_found");
      }
      const assertion = await repository.createDoNotMergeAssertion({
        tenantId: candidate.tenantId,
        internalCounterpartyId: candidate.internalCounterpartyId,
        candidateEntityId: candidate.candidateEntityId,
        reason: body.reason ?? null,
        actorId: context.principal.actorId ?? body.actorId ?? null
      });
      return { data: assertion };
    }
  },
  {
    method: "POST",
    pattern: /^\/entity-resolution\/assertions\/do-not-merge$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const assertion = await repository.createDoNotMergeAssertion({
        tenantId: resolveTenantId(body.tenantId, context, tenantId),
        internalCounterpartyId: body.internalCounterpartyId,
        candidateEntityId: body.candidateEntityId,
        reason: body.reason ?? null,
        actorId: context.principal.actorId ?? body.actorId ?? null
      });
      return { data: assertion };
    }
  },
  {
    method: "POST",
    pattern: /^\/entity-resolution\/candidates\/([^/]+)\/reject$/,
    roles: ["ANALYST"],
    handler: async ([, candidateId], _query, _request, context) => {
      const candidate = await repository.rejectMatchCandidate(candidateId, {
        actorId: context.principal.actorId ?? null
      });
      if (!candidate) {
        return notFound("candidate_not_found");
      }
      return { data: candidate };
    }
  },
  {
    method: "GET",
    pattern: /^\/assertions$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listAssertions({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        subjectType: query.subjectType,
        subjectId: query.subjectId,
        assertionType: query.assertionType
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/ontology\/claims$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listOntologyClaims({
        tenantId: query.tenantId
          ? resolveTenantId(query.tenantId, context, tenantId)
          : query.tenantId,
        subjectType: query.subjectType,
        subjectId: query.subjectId,
        objectType: query.objectType,
        objectId: query.objectId,
        entityId: query.entityId,
        predicate: query.predicate,
        status: query.status,
        relatedResourceType: query.relatedResourceType,
        relatedResourceId: query.relatedResourceId
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/ontology\/claims\/([^/]+)$/,
    handler: async ([, claimId], _query, _request, context) => {
      const claims = await repository.listOntologyClaims({});
      const claim = claims.find((item) => item.id === claimId);
      if (!claim) {
        return notFound("ontology_claim_not_found");
      }
      enforceResourceTenant(claim.tenantId, context, tenantId);
      return { data: await buildClaimPacket(repository, claim) };
    }
  },
  {
    method: "GET",
    pattern: /^\/audit-events\/verify$/,
    handler: async (_match, query, _request, context) => {
      const verificationTenantId = resolveTenantId(query.tenantId, context, tenantId);
      const events = await repository.listAuditEvents({
        tenantId: verificationTenantId
      });
      return {
        data: {
          tenantId: verificationTenantId,
          ...verifyAuditEventChain(events)
        }
      };
    }
  },
  {
    method: "GET",
    pattern: /^\/audit-events$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listAuditEvents({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        subjectType: query.subjectType,
        subjectId: query.subjectId
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/entities\/([^/]+)$/,
    handler: async ([, entityId]) => {
      const entity = await repository.getEntity(entityId);
      if (!entity) {
        return notFound("entity_not_found");
      }
      return { data: entity };
    }
  },
  {
    method: "GET",
    pattern: /^\/entities\/([^/]+)\/profile$/,
    handler: async ([, entityId], query, _request, context) => {
      const profile = await buildEntityProfile(repository, entityId, {
        tenantId: resolveTenantId(query.tenantId, context, tenantId)
      });
      if (!profile) {
        return notFound("entity_not_found");
      }
      return { data: profile };
    }
  },
  {
    method: "GET",
    pattern: /^\/entities\/([^/]+)\/relationships$/,
    handler: async ([, entityId]) => ({ data: await repository.listEntityRelationships(entityId) })
  },
  {
    method: "GET",
    pattern: /^\/entities\/([^/]+)\/exposure-summary$/,
    handler: async ([, entityId], query, _request, context) => ({
      data: await summarizeExposure(repository, entityId, {
        tenantId: resolveTenantId(query.tenantId, context, tenantId)
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/exposures\/aggregations$/,
    handler: async (_match, query, _request, context) => ({
      data: await aggregateExposures(repository, query.groupBy ?? "entity", {
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        fxPolicyId: query.fxPolicyId,
        fxPolicyVersion: query.fxPolicyVersion,
        baseCurrency: query.baseCurrency,
        rateSource: query.rateSource,
        rateSetId: query.rateSetId,
        normalized: parseBooleanQuery(query.normalized)
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/reports\/exposure-concentration$/,
    handler: async (_match, query, _request, context) => ({
      data: await buildExposureConcentrationReport(repository, {
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        reportSigning
      })
    })
  },
  {
    method: "POST",
    pattern: /^\/reports\/exposure-concentration$/,
    roles: ["ANALYST"],
    handler: async (_match, query, _request, context) => {
      const reportTenantId = resolveTenantId(query.tenantId, context, tenantId);
      const report = await buildExposureConcentrationReport(repository, {
        tenantId: reportTenantId,
        reportSigning
      });
      const artifact = await repository.createReportArtifact({
        tenantId: reportTenantId,
        reportType: report.reportType,
        schemaVersion: report.schemaVersion,
        title: "Exposure Concentration Report",
        contentHash: report.integrity.contentHash,
        integrity: report.integrity,
        payload: report,
        createdBy: context.principal.actorId ?? null
      });
      return { data: artifact };
    }
  },
  {
    method: "GET",
    pattern: /^\/reports$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listReportArtifacts({
        tenantId: resolveTenantId(query.tenantId, context, tenantId),
        reportType: query.reportType,
        schemaVersion: query.schemaVersion
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/reports\/([^/]+)$/,
    handler: async ([, reportId], _query, _request, context) => {
      const artifact = await repository.getReportArtifact(reportId);
      if (!artifact) {
        return notFound("report_not_found");
      }
      enforceResourceTenant(artifact.tenantId, context, tenantId);
      return { data: artifact };
    }
  },
  {
    method: "GET",
    pattern: /^\/scenarios$/,
    handler: async (_match, query, _request, context) => ({
      data: await repository.listScenarios({
        tenantId: resolveTenantId(query.tenantId, context, tenantId)
      })
    })
  },
  {
    method: "GET",
    pattern: /^\/scenarios\/([^/]+)\/results$/,
    handler: async ([, scenarioId], _query, _request, context) => {
      const scenario = await findTenantScenario(repository, scenarioId, context, tenantId);
      if (!scenario) {
        return notFound("scenario_result_not_found");
      }
      const result = await repository.getScenarioResult(scenarioId);
      if (!result) {
        return notFound("scenario_result_not_found");
      }
      return { data: result };
    }
  },
  {
    method: "GET",
    pattern: /^\/scenarios\/([^/]+)\/report$/,
    handler: async ([, scenarioId], _query, _request, context) => {
      const scenario = await findTenantScenario(repository, scenarioId, context, tenantId);
      if (!scenario) {
        return notFound("scenario_result_not_found");
      }
      const result = await repository.getScenarioResult(scenarioId);
      if (!result) {
        return notFound("scenario_result_not_found");
      }
      return { data: await buildScenarioReportWithControls(repository, result.result, scenario.tenantId ?? tenantId) };
    }
  },
  {
    method: "POST",
    pattern: /^\/scenarios$/,
    roles: ["ANALYST"],
    handler: async (_match, _query, request, context) => {
      const body = await readJson(request);
      const scenarioTenantId = resolveTenantId(body.tenantId, context, tenantId);
      const result = await runEntityShockScenario(repository, body);
      result.tenantId = scenarioTenantId;
      const report = await buildScenarioReportWithControls(repository, result, scenarioTenantId);
      const persisted = await repository.createScenarioRun({
        tenantId: scenarioTenantId,
        name: result.scenarioName,
        shockType: result.shockType,
        parameters: result.parameters,
        ruleVersion: result.ruleVersion,
        createdBy: context.principal.actorId ?? body.createdBy ?? null,
        result
      });
      return { data: { scenario: persisted.scenario, result: persisted.result.result, report } };
    }
  }
  ].map(assignRouteRoles);

  return createServer(async (request, response) => {
    const requestId = resolveRequestId(request);
    const startedAt = Date.now();
    response.setHeader("x-request-id", requestId);
    if (requestLoggingEnabled) {
      response.once("finish", () => {
        console.log(JSON.stringify({
          level: "info",
          event: "http_request",
          requestId,
          method: request.method,
          path: parse(request.url, true).pathname,
          statusCode: response.statusCode,
          durationMs: Date.now() - startedAt
        }));
      });
    }

    try {
      if (request.method === "OPTIONS") {
        writeJson(response, 204, null);
        return;
      }

      const parsed = parse(request.url, true);
      const route = routes.find(
        (candidate) => candidate.method === request.method && candidate.pattern.test(parsed.pathname)
      );

      if (!route) {
        writeJson(response, 404, { error: "route_not_found" });
        return;
      }

      const context = await createRequestContext(request, route, authPolicy);
      if (!context.ok) {
        writeJson(response, context.statusCode, { error: context.error });
        return;
      }

      const match = parsed.pathname.match(route.pattern);
      const result = await route.handler(match, parsed.query, request, context);
      const status = result?.statusCode ?? 200;
      writeJson(response, status, result?.body ?? result);
    } catch (error) {
      writeJson(response, error.statusCode ?? 500, {
        error: error.code ?? "internal_error",
        message: error.message
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.API_HOST ?? "127.0.0.1";
  const port = Number(process.env.API_PORT ?? 4000);
  const tenantId = process.env.DEFAULT_TENANT_ID ?? "00000000-0000-4000-8000-000000000001";
  const repository = await createRepository();
  const server = createApiServer({ repository, tenantId });

  server.listen(port, host, () => {
    console.log(`API listening on http://${host}:${port}`);
  });
}

function resolveRequestId(request) {
  const headerValue = request.headers["x-request-id"];
  const requestId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  return requestId?.trim() || randomUUID();
}

async function readinessCheck(repository) {
  const startedAt = Date.now();
  try {
    const [entities, cases, findings] = await Promise.all([
      repository.listEntities(),
      repository.listCases({}),
      repository.listDataQualityFindings({})
    ]);
    return {
      status: "ready",
      service: "counterparty-intel-api",
      repository: repository.kind,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      checks: {
        repository: "ok",
        entitiesReadable: Array.isArray(entities),
        casesReadable: Array.isArray(cases),
        dataQualityFindingsReadable: Array.isArray(findings)
      }
    };
  } catch (error) {
    return {
      statusCode: 503,
      body: {
        status: "not_ready",
        service: "counterparty-intel-api",
        repository: repository.kind,
        checkedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        checks: {
          repository: "failed"
        },
        error: "dependency_unavailable"
      }
    };
  }
}

function enforceResourceTenant(resourceTenantId, context, fallbackTenantId) {
  if (!resourceTenantId) {
    return;
  }
  resolveTenantId(resourceTenantId, context, fallbackTenantId);
}

async function findTenantScenario(repository, scenarioId, context, fallbackTenantId) {
  const allowedTenantId = resolveTenantId(null, context, fallbackTenantId);
  const scenarios = await repository.listScenarios({ tenantId: allowedTenantId });
  return scenarios.find((item) => item.id === scenarioId) ?? null;
}

async function createRequestContext(request, route, authPolicy) {
  if (route.public) {
    return {
      ok: true,
      authRequired: authPolicy.authRequired,
      principal: {
        actorId: null,
        tenantId: authPolicy.defaultTenantId,
        roles: ["PUBLIC"],
        authMode: "public"
      }
    };
  }

  const auth = authenticateRequest(request.headers, authPolicy);
  if (!auth.ok) {
    return auth;
  }

  if (!requireRole(auth.principal, route.roles)) {
    return { ok: false, statusCode: 403, error: "forbidden_role" };
  }

  return {
    ok: true,
    authRequired: authPolicy.authRequired,
    principal: auth.principal
  };
}

function assignRouteRoles(route) {
  if (route.public || route.roles) {
    return route;
  }
  return {
    ...route,
    roles: defaultRolesForRoute(route)
  };
}

function defaultRolesForRoute(route) {
  const pattern = String(route.pattern);
  if (route.method === "GET" && pattern.includes("\\/audit-events")) {
    return ["ADMIN"];
  }
  if (route.method === "GET" && pattern.includes("\\/imports")) {
    return ["ANALYST"];
  }
  if (route.method === "GET") {
    return ["VIEWER", "ANALYST"];
  }
  return ["ANALYST"];
}

async function buildEntityProfile(repository, entityId, options = {}) {
  const entity = await repository.getEntity(entityId);
  if (!entity) {
    return null;
  }

  const [entities, relationships, exposures, exposureSummary, entitySourceRecords, ontologyClaims] =
    await Promise.all([
      repository.listEntities(),
      repository.listEntityRelationships(entity.id),
      repository.listExposures({ tenantId: options.tenantId }),
      summarizeExposure(repository, entity.id, { tenantId: options.tenantId }),
      entity.lei ? repository.listSourceRecords({ externalRecordId: entity.lei }) : [],
      repository.listOntologyClaims({ entityId: entity.id })
    ]);

  const entitiesById = new Map(entities.map((item) => [item.id, item]));
  const relationshipEvidenceIds = relationships
    .map((item) => item.evidenceId)
    .filter(Boolean);
  const sourceRecordIds = entitySourceRecords.map((item) => item.id);
  const evidence = await repository.listEvidence({
    ids: relationshipEvidenceIds,
    sourceRecordIds
  });
  const directExposures = exposures.filter((item) => item.resolvedEntityId === entity.id);

  return {
    entity,
    directExposures,
    exposureSummary,
    relationships: relationships.map((relationship) => ({
      ...relationship,
      sourceEntity: summarizeEntity(entitiesById.get(relationship.sourceEntityId)),
      targetEntity: summarizeEntity(entitiesById.get(relationship.targetEntityId))
    })),
    ontologyClaims: ontologyClaims.map((claim) => ({
      ...claim,
      subjectEntity:
        claim.subjectType === "LEGAL_ENTITY" ? summarizeEntity(entitiesById.get(claim.subjectId)) : null,
      objectEntity:
        claim.objectType === "LEGAL_ENTITY" ? summarizeEntity(entitiesById.get(claim.objectId)) : null
    })),
    evidence,
    sourceRecords: entitySourceRecords
  };
}

async function buildExposureConcentrationReport(repository, options = {}) {
  const tenantId = options.tenantId;
  const [
    entities,
    entityGroups,
    parentGroups,
    dataQualityFindings,
    auditEvents,
    importJobs
  ] = await Promise.all([
    repository.listEntities(),
    aggregateExposures(repository, "entity", { tenantId }),
    aggregateExposures(repository, "ultimate_parent", { tenantId }),
    repository.listDataQualityFindings({ tenantId }),
    repository.listAuditEvents({ tenantId }),
    repository.listImportJobs({ tenantId })
  ]);
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const blockers = dataQualityFindings.filter((finding) => finding.blocking);
  const unresolvedGroups = entityGroups.filter((group) => !entitiesById.has(group.groupEntityId));
  const auditIntegrity = verifyAuditEventChain(auditEvents);

  const report = {
    schemaVersion: EXPOSURE_CONCENTRATION_REPORT_SCHEMA_VERSION,
    reportVersion: EXPOSURE_CONCENTRATION_REPORT_SCHEMA_VERSION,
    reportType: "EXPOSURE_CONCENTRATION",
    tenantId,
    generatedAt: new Date().toISOString(),
    policyVersion: entityGroups[0]?.policyVersion ?? "n/a",
    summary: {
      totalExposure: sumExposureAmount(entityGroups),
      unresolvedExposure: sumExposureAmount(unresolvedGroups),
      concentrationGroups: entityGroups.length,
      parentGroups: parentGroups.length,
      decisionReady: blockers.length === 0,
      blockingFindings: blockers.length
    },
    topConcentrations: entityGroups.slice(0, 10).map((group) =>
      reportExposureGroup(group, entitiesById)
    ),
    parentConcentrations: parentGroups.slice(0, 10).map((group) =>
      reportExposureGroup(group, entitiesById)
    ),
    unresolvedConcentrations: unresolvedGroups.slice(0, 10).map((group) =>
      reportExposureGroup(group, entitiesById)
    ),
    dataQuality: {
      summary: summarizeDataQualityFindings(dataQualityFindings),
      findings: dataQualityFindings.slice(0, 25).map((finding) => ({
        id: finding.id,
        ruleId: finding.ruleId,
        title: finding.title,
        severity: finding.severity,
        blocking: finding.blocking,
        subjectType: finding.subjectType,
        subjectId: finding.subjectId,
        message: finding.message,
        relatedExposureIds: finding.relatedExposureIds ?? []
      }))
    },
    evidence: {
      auditIntegrity,
      auditEventCount: auditEvents.length,
      importJobCount: importJobs.length
    },
    assumptions: [
      "Exposure totals use the current aggregation output for the tenant.",
      "Parent-group concentration uses available ultimate-parent relationships and may understate exposure when hierarchy data is missing.",
      "No netting, collateral, guarantees, or legally enforceable offsets are applied unless represented upstream in exposure data.",
      "Unresolved exposure is not tied to a trusted legal entity and requires resolution review before decision use."
    ]
  };
  return attachReportIntegrity(report, options.reportSigning);
}

function reportExposureGroup(group, entitiesById) {
  const entity = entitiesById.get(group.groupEntityId);
  const evidence = group.evidenceSummary ?? {};
  return {
    groupEntityId: group.groupEntityId,
    groupBy: group.groupBy,
    legalName: entity?.legalName ?? null,
    lei: entity?.lei ?? null,
    amount: Number(group.amount ?? 0),
    exposureIds: group.exposureIds ?? [],
    exposureCount: group.exposureIds?.length ?? 0,
    currencies: group.currencies ?? [],
    amountByCurrency: group.amountByCurrency ?? {},
    asOfDateRange: group.asOfDateRange ?? { min: null, max: null },
    normalized: Boolean(group.normalized),
    policyId: group.policyId,
    policyVersion: group.policyVersion,
    aggregationRuleVersion: group.aggregationRuleVersion,
    evidenceSummary: {
      requestedEvidenceCount: evidence.requestedEvidenceCount ?? 0,
      foundEvidenceCount: evidence.foundEvidenceCount ?? 0,
      missingEvidenceIds: evidence.missingEvidenceIds ?? [],
      minReliabilityScore: evidence.minReliabilityScore ?? null,
      observedAtRange: evidence.observedAtRange ?? { min: null, max: null }
    },
    limitations: group.limitations ?? []
  };
}

function sumExposureAmount(groups) {
  return groups.reduce((sum, group) => sum + Number(group.amount ?? 0), 0);
}

function attachReportIntegrity(report, signing = {}) {
  const canonicalPayload = stableJson(report);
  const contentHash = createHash("sha256").update(canonicalPayload).digest("hex");
  const signature = signing?.secret
    ? createHmac("sha256", signing.secret).update(canonicalPayload).digest("hex")
    : null;
  return {
    ...report,
    integrity: {
      algorithm: "sha256",
      canonicalization: "stable-json/v1",
      contentHash,
      signed: Boolean(signature),
      signatureAlgorithm: signature ? "hmac-sha256" : null,
      signatureKeyId: signature ? signing.keyId ?? "default" : null,
      signature
    }
  };
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function summarizeEntity(entity) {
  if (!entity) {
    return null;
  }
  return {
    id: entity.id,
    lei: entity.lei,
    legalName: entity.legalName,
    jurisdiction: entity.jurisdiction
  };
}

async function importClientCsv(repository, input) {
  const importJob = await repository.createImportJob({
    tenantId: input.tenantId,
    importType: "CLIENT_COUNTERPARTY_EXPOSURE_CSV",
    sourceName: input.sourceName,
    status: "PENDING",
    createdBy: input.createdBy
  });

  const counterpartyParse = parseCsv(input.counterpartiesCsv);
  const exposureParse = parseCsv(input.exposuresCsv);
  const validationErrors = [
    ...counterpartyParse.errors.map((error) => ({ file: "counterparties", ...error })),
    ...exposureParse.errors.map((error) => ({ file: "exposures", ...error })),
    ...validateRows("counterparties", counterpartyParse.rows, [
      "source_system",
      "source_record_id",
      "display_name"
    ]),
    ...validateRows("exposures", exposureParse.rows, [
      "source_system",
      "source_record_id",
      "counterparty_source_record_id",
      "exposure_type",
      "exposure_measure",
      "amount",
      "currency",
      "as_of_date"
    ]),
    ...validateExposureRows(exposureParse.rows)
  ];

  if (validationErrors.length > 0) {
    const failedJob = await repository.updateImportJob(importJob.id, {
      status: "FAILED",
      summary: {
        counterpartiesParsed: counterpartyParse.rows.length,
        exposuresParsed: exposureParse.rows.length,
        errorCount: validationErrors.length
      },
      errors: validationErrors.slice(0, 100)
    });
    return { job: failedJob };
  }

  const legalEntities = await repository.listEntities();
  const entitiesByLei = new Map(
    legalEntities.filter((entity) => entity.lei).map((entity) => [entity.lei, entity])
  );
  const counterpartiesBySourceId = new Map(
    counterpartyParse.rows.map((row) => [row.source_record_id, row])
  );
  const normalizedCounterparties = counterpartyParse.rows.map((counterparty) => ({
    id: deterministicUuid(`counterparty:${counterparty.source_system}:${counterparty.source_record_id}`),
    tenantId: input.tenantId,
    sourceSystem: counterparty.source_system,
    sourceRecordId: counterparty.source_record_id,
    displayName: counterparty.display_name,
    country: counterparty.country || null,
    address: counterparty.address || null,
    providedLei: counterparty.provided_lei || null,
    status:
      counterparty.provided_lei && entitiesByLei.has(counterparty.provided_lei)
        ? "MATCHED"
        : "REVIEW_REQUIRED"
  }));
  const normalizedCounterpartiesBySourceId = new Map(
    normalizedCounterparties.map((counterparty) => [counterparty.sourceRecordId, counterparty])
  );

  const exposureErrors = [];
  const normalizedExposures = exposureParse.rows.flatMap((exposure, index) => {
    const counterparty = counterpartiesBySourceId.get(exposure.counterparty_source_record_id);
    const normalizedCounterparty = normalizedCounterpartiesBySourceId.get(
      exposure.counterparty_source_record_id
    );
    if (!counterparty || !normalizedCounterparty) {
      exposureErrors.push({
        file: "exposures",
        row: index + 2,
        field: "counterparty_source_record_id",
        message: `No counterparty row found for ${exposure.counterparty_source_record_id}`
      });
      return [];
    }
    const resolvedEntity = counterparty.provided_lei
      ? entitiesByLei.get(counterparty.provided_lei)
      : null;
    return [
      createExposure({
        id: deterministicUuid(`exposure:${exposure.source_system}:${exposure.source_record_id}`),
        tenantId: input.tenantId,
        sourceSystem: exposure.source_system,
        sourceRecordId: exposure.source_record_id,
        counterpartyId: normalizedCounterparty.id,
        resolvedEntityId: resolvedEntity?.id ?? null,
        exposureType: exposure.exposure_type,
        measure: exposure.exposure_measure,
        amount: Number(exposure.amount),
        currency: exposure.currency,
        asOfDate: exposure.as_of_date
      })
    ];
  });

  if (exposureErrors.length > 0) {
    const failedJob = await repository.updateImportJob(importJob.id, {
      status: "FAILED",
      summary: {
        counterpartiesParsed: counterpartyParse.rows.length,
        exposuresParsed: exposureParse.rows.length,
        errorCount: exposureErrors.length
      },
      errors: exposureErrors
    });
    return { job: failedJob };
  }

  await repository.ensureTenant({ id: input.tenantId, name: "Default Tenant" });
  await repository.insertInternalCounterparties(normalizedCounterparties);
  await repository.insertExposures(normalizedExposures);

  const summary = normalizedExposures.reduce(
    (acc, exposure) => {
      acc.totalAmount += Number(exposure.amount);
      acc.byCurrency[exposure.currency] = (acc.byCurrency[exposure.currency] ?? 0) + Number(exposure.amount);
      return acc;
    },
    { totalAmount: 0, byCurrency: {} }
  );
  const completedJob = await repository.updateImportJob(importJob.id, {
    status: "COMPLETED",
    summary: {
      counterpartiesImported: normalizedCounterparties.length,
      exposuresImported: normalizedExposures.length,
      matchedCounterparties: normalizedCounterparties.filter((item) => item.status === "MATCHED").length,
      reviewRequiredCounterparties: normalizedCounterparties.filter(
        (item) => item.status === "REVIEW_REQUIRED"
      ).length,
      ...summary
    },
    errors: []
  });

  return {
    job: completedJob,
    imported: {
      counterparties: normalizedCounterparties.length,
      exposures: normalizedExposures.length
    }
  };
}

async function importReferenceCsv(repository, input) {
  const importJob = await repository.createImportJob({
    tenantId: input.tenantId,
    importType: "REFERENCE_LEI_OWNERSHIP_CSV",
    sourceName: input.sourceName,
    status: "PENDING",
    createdBy: input.createdBy
  });

  const entityParse = parseCsv(input.entitiesCsv);
  const relationshipParse = parseCsv(input.relationshipsCsv);
  const validationErrors = [
    ...entityParse.errors.map((error) => ({ file: "entities", ...error })),
    ...relationshipParse.errors.map((error) => ({ file: "relationships", ...error })),
    ...validateRows("entities", entityParse.rows, ["lei", "legal_name"]),
    ...validateRows("relationships", relationshipParse.rows, [
      "source_lei",
      "target_lei",
      "relationship_type"
    ]),
    ...validateReferenceEntityRows(entityParse.rows),
    ...validateReferenceRelationshipRows(relationshipParse.rows)
  ];

  const entitiesByLei = new Map(entityParse.rows.map((row) => [row.lei, row]));
  relationshipParse.rows.forEach((row, index) => {
    for (const field of ["source_lei", "target_lei"]) {
      if (row[field] && !entitiesByLei.has(row[field])) {
        validationErrors.push({
          file: "relationships",
          row: index + 2,
          field,
          message: `No entity row found for ${row[field]}`
        });
      }
    }
  });

  if (validationErrors.length > 0) {
    const failedJob = await repository.updateImportJob(importJob.id, {
      status: "FAILED",
      summary: {
        entitiesParsed: entityParse.rows.length,
        relationshipsParsed: relationshipParse.rows.length,
        errorCount: validationErrors.length
      },
      errors: validationErrors.slice(0, 100)
    });
    return { job: failedJob };
  }

  const observedAt = new Date().toISOString();
  const sourceRecords = entityParse.rows.map((row) => ({
    id: deterministicUuid(`source-record:${input.sourceName}:lei:${row.lei}`),
    tenantId: null,
    sourceName: input.sourceName,
    sourceType: "REFERENCE_DATA",
    externalRecordId: row.lei,
    rawPayload: row,
    observedAt: row.observed_at || observedAt,
    payloadHash: createHash("sha256").update(stableJson(row)).digest("hex")
  }));
  const evidenceRecords = sourceRecords.map((record) => ({
    id: deterministicUuid(`evidence:${record.id}`),
    sourceRecordId: record.id,
    sourceName: input.sourceName,
    reliabilityScore: 0.9,
    observedAt: record.observedAt
  }));
  const entities = entityParse.rows.map((row) =>
    createLegalEntity({
      id: deterministicUuid(`legal-entity:lei:${row.lei}`),
      lei: row.lei,
      legalName: row.legal_name,
      jurisdiction: row.jurisdiction || row.country || null,
      legalFormCode: row.legal_form_code || null,
      entityStatus: row.entity_status || EntityStatus.UNKNOWN
    })
  );
  const entityByLei = new Map(entities.map((entity) => [entity.lei, entity]));
  const evidenceByLei = new Map(
    entityParse.rows.map((row, index) => [row.lei, evidenceRecords[index]])
  );
  const relationships = relationshipParse.rows.map((row) =>
    createEntityRelationship({
      id: deterministicUuid(`relationship:${row.source_lei}:${row.relationship_type}:${row.target_lei}`),
      sourceEntityId: entityByLei.get(row.source_lei).id,
      targetEntityId: entityByLei.get(row.target_lei).id,
      relationshipType: row.relationship_type,
      ownershipPercentage: row.ownership_percentage ? Number(row.ownership_percentage) : null,
      confidence: row.confidence ? Number(row.confidence) : 0.9,
      status: row.status || ReviewStatus.APPROVED,
      validFrom: row.valid_from || null,
      validTo: row.valid_to || null,
      evidenceId: evidenceByLei.get(row.source_lei)?.id ?? null,
      source: input.sourceName
    })
  );

  await repository.insertSourceRecords(sourceRecords);
  await repository.upsertEvidence(evidenceRecords);
  await repository.upsertLegalEntities(entities);
  await repository.upsertRelationships(relationships);
  const completedJob = await repository.updateImportJob(importJob.id, {
    status: "COMPLETED",
    summary: {
      entitiesImported: entities.length,
      relationshipsImported: relationships.length,
      sourceRecordsImported: sourceRecords.length,
      evidenceRecordsImported: evidenceRecords.length
    },
    errors: []
  });

  return {
    job: completedJob,
    imported: {
      entities: entities.length,
      relationships: relationships.length,
      sourceRecords: sourceRecords.length,
      evidenceRecords: evidenceRecords.length
    }
  };
}

function defaultCaseTitle(input) {
  if (input.caseType === "ENTITY_SHOCK") {
    return "Entity shock review";
  }
  if (input.caseType === "EXPOSURE_CONCENTRATION") {
    return "Exposure concentration review";
  }
  if (input.caseType === "ONTOLOGY_CLAIM_REVIEW") {
    return "Ontology claim review";
  }
  return "Investigation case";
}

async function buildCasePacket(repository, caseId) {
  const investigationCase = await repository.getCase(caseId);
  if (!investigationCase) {
    return null;
  }

  const [allClaims, exposures, auditEvents, allFindings] = await Promise.all([
    repository.listOntologyClaims({}),
    repository.listExposures(),
    repository.listAuditEvents({
      tenantId: investigationCase.tenantId,
      subjectType: "CASE",
      subjectId: investigationCase.id
    }),
    repository.listDataQualityFindings({ tenantId: investigationCase.tenantId })
  ]);
  const claimIds = new Set(investigationCase.claimIds ?? []);
  const exposureIds = new Set(investigationCase.exposureIds ?? []);
  const linkedClaims = allClaims.filter(
    (claim) => claimIds.has(claim.id) && claimVisibleToTenant(claim, investigationCase.tenantId)
  );
  const claimPackets = await Promise.all(
    linkedClaims.map((claim) => buildClaimPacket(repository, claim))
  );
  const linkedExposures = exposures.filter(
    (exposure) => exposureIds.has(exposure.id) && exposure.tenantId === investigationCase.tenantId
  );
  const scenarioResult = investigationCase.scenarioId
    ? await repository.getScenarioResult(investigationCase.scenarioId)
    : null;
  const scenarioReport = scenarioResult
    ? await buildScenarioReportWithControls(repository, scenarioResult.result, investigationCase.tenantId)
    : null;
  const dataQualityFindings = selectFindingsForCase(allFindings, investigationCase);
  const dataQualitySummary = summarizeDataQualityFindings(dataQualityFindings);

  return {
    packetType: "CASE_EVIDENCE_PACKET",
    packetVersion: CASE_PACKET_SCHEMA_VERSION,
    schemaVersion: CASE_PACKET_SCHEMA_VERSION,
    case: investigationCase,
    claims: claimPackets,
    exposures: linkedExposures,
    scenarioResult,
    scenarioReport,
    dataQualityFindings,
    dataQualitySummary,
    decisionSummary: buildCaseDecisionSummary({
      investigationCase,
      linkedClaims,
      linkedExposures,
      scenarioResult,
      dataQualityFindings,
      dataQualitySummary,
      auditEvents
    }),
    auditEvents,
    exportVersion: CASE_PACKET_SCHEMA_VERSION,
    limitations: [
      "This packet captures linked system evidence and analyst disposition; it does not replace legal or credit approval.",
      "Exposure amounts are shown as imported and are not FX-normalized unless explicitly stated.",
      "Linked claims should be reviewed for source freshness, confidence, and validity period before final reliance."
    ]
  };
}

function buildCaseDecisionSummary(input) {
  const {
    investigationCase,
    linkedClaims,
    linkedExposures,
    scenarioResult,
    dataQualityFindings,
    dataQualitySummary,
    auditEvents
  } = input;
  const blockingFindings = dataQualityFindings.filter((finding) => finding.blocking);
  const overrideReason = String(investigationCase.controlOverride?.reason ?? "").trim();
  const hasOverride = overrideReason.length >= 20;
  const terminalStatus = ["APPROVED", "REJECTED", "CLOSED"].includes(investigationCase.status);
  const missing = [
    !investigationCase.owner ? "owner" : null,
    terminalStatus && !investigationCase.disposition ? "disposition" : null,
    blockingFindings.length > 0 && !hasOverride ? "controlOverride.reason" : null
  ].filter(Boolean);
  return {
    summaryVersion: "case-decision-summary/v1",
    decisionReady: missing.length === 0 && (dataQualitySummary.decisionReady || hasOverride),
    status: investigationCase.status,
    priority: investigationCase.priority,
    terminalStatus,
    owner: investigationCase.owner ?? null,
    disposition: investigationCase.disposition ?? null,
    missing,
    controls: {
      blockingFindings: blockingFindings.length,
      overrideRequired: blockingFindings.length > 0,
      overrideProvided: hasOverride,
      overrideAcknowledgesBlockingFindings:
        investigationCase.controlOverride?.acknowledgedBlockingFindings === true
    },
    linkedEvidence: {
      claims: linkedClaims.length,
      exposures: linkedExposures.length,
      scenarioLinked: Boolean(scenarioResult),
      auditEvents: auditEvents.length
    },
    recommendedAction: recommendCaseAction({
      investigationCase,
      missing,
      blockingFindings,
      hasOverride
    })
  };
}

function claimVisibleToTenant(claim, caseTenantId) {
  return !claim.tenantId || claim.tenantId === caseTenantId;
}

function recommendCaseAction({ investigationCase, missing, blockingFindings, hasOverride }) {
  if (missing.length > 0) {
    return `Complete missing decision fields: ${missing.join(", ")}.`;
  }
  if (blockingFindings.length > 0 && hasOverride) {
    return "Blocking findings remain; approval or closure relies on the documented control override.";
  }
  if (investigationCase.status === "OPEN") {
    return "Move to IN_REVIEW or document disposition before final decision.";
  }
  return "Case packet has required decision fields for current status.";
}

async function enforceCaseClosureControls(repository, investigationCase, patch) {
  const targetStatus = patch.status ?? investigationCase.status;
  if (!["APPROVED", "CLOSED"].includes(targetStatus)) {
    return;
  }
  const findings = await repository.listDataQualityFindings({
    tenantId: investigationCase.tenantId
  });
  const linkedFindings = selectFindingsForCase(findings, investigationCase);
  const blockingFindings = linkedFindings.filter((finding) => finding.blocking);
  if (blockingFindings.length === 0) {
    return;
  }

  const override = patch.controlOverride ?? investigationCase.controlOverride;
  const reason = String(override?.reason ?? "").trim();
  if (reason.length < 20) {
    const error = new Error(
      "Closing or approving this case requires a controlOverride.reason of at least 20 characters because blocking data-quality findings are linked."
    );
    error.statusCode = 409;
    error.code = "case_closure_blocked_by_data_quality";
    throw error;
  }
}

async function buildScenarioReportWithControls(repository, result, reportTenantId) {
  const report = await buildScenarioReport(repository, result);
  const findings = await repository.listDataQualityFindings({ tenantId: reportTenantId });
  const dataQualityFindings = selectFindingsForScenarioReport(findings, report);
  return {
    ...report,
    dataQualityFindings,
    dataQualitySummary: summarizeDataQualityFindings(dataQualityFindings)
  };
}

function parseCsv(input) {
  const text = String(input ?? "").trim();
  if (!text) {
    return { headers: [], rows: [], errors: [{ row: 1, message: "CSV is empty" }] };
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const headers = splitCsvLine(lines[0]).map((header) => header.trim());
  const rows = [];
  const errors = [];
  for (let index = 1; index < lines.length; index += 1) {
    try {
      const values = splitCsvLine(lines[index]);
      rows.push(
        Object.fromEntries(headers.map((header, headerIndex) => [header, values[headerIndex] ?? ""]))
      );
    } catch (error) {
      errors.push({ row: index + 1, message: error.message });
    }
  }
  return { headers, rows, errors };
}

function splitCsvLine(line) {
  const values = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      values.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (inQuotes) {
    throw new Error("Unclosed quoted field");
  }
  values.push(current.trim());
  return values;
}

function validateRows(file, rows, requiredFields) {
  const errors = [];
  rows.forEach((row, index) => {
    for (const field of requiredFields) {
      if (!row[field]) {
        errors.push({ file, row: index + 2, field, message: "Required value is missing" });
      }
    }
  });
  return errors;
}

function validateExposureRows(rows) {
  const errors = [];
  rows.forEach((row, index) => {
    if (row.amount && Number.isNaN(Number(row.amount))) {
      errors.push({ file: "exposures", row: index + 2, field: "amount", message: "Amount must be numeric" });
    }
    if (row.currency && !/^[A-Z]{3}$/.test(row.currency)) {
      errors.push({ file: "exposures", row: index + 2, field: "currency", message: "Currency must be a 3-letter ISO code" });
    }
    if (row.as_of_date && Number.isNaN(Date.parse(row.as_of_date))) {
      errors.push({ file: "exposures", row: index + 2, field: "as_of_date", message: "Date must be parseable" });
    }
  });
  return errors;
}

function validateReferenceEntityRows(rows) {
  const errors = [];
  rows.forEach((row, index) => {
    if (row.lei && !/^[A-Z0-9]{20}$/.test(row.lei)) {
      errors.push({ file: "entities", row: index + 2, field: "lei", message: "LEI must be a 20-character alphanumeric identifier" });
    }
  });
  return errors;
}

function validateReferenceRelationshipRows(rows) {
  const errors = [];
  rows.forEach((row, index) => {
    if (row.source_lei && !/^[A-Z0-9]{20}$/.test(row.source_lei)) {
      errors.push({ file: "relationships", row: index + 2, field: "source_lei", message: "Source LEI must be a 20-character alphanumeric identifier" });
    }
    if (row.target_lei && !/^[A-Z0-9]{20}$/.test(row.target_lei)) {
      errors.push({ file: "relationships", row: index + 2, field: "target_lei", message: "Target LEI must be a 20-character alphanumeric identifier" });
    }
    if (row.confidence && (Number.isNaN(Number(row.confidence)) || Number(row.confidence) < 0 || Number(row.confidence) > 1)) {
      errors.push({ file: "relationships", row: index + 2, field: "confidence", message: "Confidence must be between 0 and 1" });
    }
    if (row.ownership_percentage && (Number.isNaN(Number(row.ownership_percentage)) || Number(row.ownership_percentage) < 0 || Number(row.ownership_percentage) > 100)) {
      errors.push({ file: "relationships", row: index + 2, field: "ownership_percentage", message: "Ownership percentage must be between 0 and 100" });
    }
  });
  return errors;
}

function deterministicUuid(value) {
  const hash = createHash("sha256").update(value).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32)
  ].join("-");
}

async function buildClaimPacket(repository, claim) {
  const [entities, evidenceRows] = await Promise.all([
    repository.listEntities(),
    claim.evidenceId ? repository.listEvidence({ ids: [claim.evidenceId] }) : []
  ]);
  const entitiesById = new Map(entities.map((item) => [item.id, item]));
  const evidence = evidenceRows[0] ?? null;
  const sourceRecords = evidence?.sourceRecordId
    ? await repository.listSourceRecords({ ids: [evidence.sourceRecordId] })
    : [];

  return {
    packetType: "CLAIM_EVIDENCE_PACKET",
    packetVersion: CLAIM_PACKET_SCHEMA_VERSION,
    schemaVersion: CLAIM_PACKET_SCHEMA_VERSION,
    claim: {
      ...claim,
      subjectEntity:
        claim.subjectType === "LEGAL_ENTITY" ? summarizeEntity(entitiesById.get(claim.subjectId)) : null,
      objectEntity:
        claim.objectType === "LEGAL_ENTITY" ? summarizeEntity(entitiesById.get(claim.objectId)) : null
    },
    evidence,
    sourceRecord: sourceRecords[0] ?? null,
    limitations: [
      "This packet explains the asserted relationship or decision; it is not a legal opinion.",
      "Confidence comes from the source or review workflow and should be interpreted with the claim kind.",
      "Validity dates and source freshness should be checked before using this in a regulated decision."
    ]
  };
}

function notFound(error) {
  return { statusCode: 404, body: { error } };
}

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "access-control-allow-origin": process.env.CORS_ORIGIN ?? "http://127.0.0.1:5173",
    "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
    "access-control-allow-headers": "authorization,content-type,x-request-id",
    "content-type": "application/json"
  });
  response.end(payload === null ? "" : JSON.stringify(payload, null, 2));
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function parseCsvQuery(value) {
  if (!value) {
    return [];
  }
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseBooleanQuery(value) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return value === "true" || value === "1";
}
