import pg from "pg";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  createOntologyClaim,
  OntologyClaimKind,
  OntologyClaimStatus,
  OntologyPredicate
} from "../../domain/src/index.mjs";

const { Pool } = pg;

export async function createRepository(options = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  const requireDatabase =
    options.requireDatabase ?? process.env.REQUIRE_DATABASE === "true";
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;

  if (databaseUrl) {
    return createPostgresRepository({ databaseUrl });
  }

  if (requireDatabase || nodeEnv === "production") {
    throw new Error(
      "DATABASE_URL is required. Local JSON persistence is allowed only for development and tests."
    );
  }

  if (options.fixtures) {
    return createMemoryRepository(options.fixtures);
  }

  return createLocalJsonRepository({
    storePath:
      options.storePath ?? process.env.LOCAL_STORE_PATH ?? ".local/counterparty-store.json"
  });
}

export function verifyAuditEventChain(events = []) {
  const checkedAt = new Date().toISOString();
  const failures = [];
  const eventRows = events.map(cloneAuditEvent);

  if (eventRows.length === 0) {
    return {
      verified: true,
      checkedAt,
      totalEvents: 0,
      verifiedEvents: 0,
      headHash: null,
      tailHash: null,
      failures
    };
  }

  const heads = eventRows.filter((event) => !event.previousHash);
  if (heads.length !== 1) {
    failures.push({
      code: "invalid_chain_head",
      message: `Expected one chain head, found ${heads.length}.`
    });
  }

  const nextByPreviousHash = new Map();
  for (const event of eventRows) {
    if (!event.previousHash) {
      continue;
    }
    const nextEvents = nextByPreviousHash.get(event.previousHash) ?? [];
    nextEvents.push(event);
    nextByPreviousHash.set(event.previousHash, nextEvents);
  }

  const visited = new Set();
  const orderedEvents = [];
  let current = heads[0] ?? eventRows[0];

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    orderedEvents.push(current);
    const expectedHash = auditEventHash(current);
    if (!current.eventHash) {
      failures.push({
        code: "missing_event_hash",
        eventId: current.id,
        message: "Audit event is missing eventHash."
      });
    } else if (current.eventHash !== expectedHash) {
      failures.push({
        code: "hash_mismatch",
        eventId: current.id,
        message: "Audit event hash does not match the event payload."
      });
    }

    const nextEvents = nextByPreviousHash.get(current.eventHash) ?? [];
    if (nextEvents.length > 1) {
      failures.push({
        code: "chain_fork",
        eventId: current.id,
        message: `Audit chain forks into ${nextEvents.length} events.`
      });
    }
    current = nextEvents[0] ?? null;
  }

  if (visited.size !== eventRows.length) {
    failures.push({
      code: "unlinked_events",
      message: `${eventRows.length - visited.size} audit events are not reachable from the chain head.`
    });
  }

  return {
    verified: failures.length === 0,
    checkedAt,
    totalEvents: eventRows.length,
    verifiedEvents: visited.size,
    headHash: orderedEvents[0]?.eventHash ?? null,
    tailHash: orderedEvents.at(-1)?.eventHash ?? null,
    failures
  };
}

export async function createLocalJsonRepository({ storePath }) {
  const resolvedStorePath = resolve(storePath);
  const state = await readState(resolvedStorePath);

  return createMemoryRepository(state, {
    kind: "local-json",
    persist: async (nextState) => {
      await mkdir(dirname(resolvedStorePath), { recursive: true });
      await writeFile(resolvedStorePath, `${JSON.stringify(nextState, null, 2)}\n`, "utf8");
    }
  });
}

export function createMemoryRepository(fixtures = {}, options = {}) {
  const state = {
    tenants: [...(fixtures.tenants ?? [])],
    sourceRecords: [...(fixtures.sourceRecords ?? [])],
    evidence: [...(fixtures.evidence ?? [])],
    entities: [...(fixtures.entities ?? [])],
    relationships: [...(fixtures.relationships ?? [])],
    exposures: [...(fixtures.exposures ?? [])],
    scenarios: [...(fixtures.scenarios ?? [])],
    scenarioResults: [...(fixtures.scenarioResults ?? [])],
    ontologyClaims: [...(fixtures.ontologyClaims ?? fixtures.claims ?? [])],
    cases: [...(fixtures.cases ?? [])],
    importJobs: [...(fixtures.importJobs ?? [])],
    dataQualityFindings: [...(fixtures.dataQualityFindings ?? [])],
    counterparties: [...(fixtures.counterparties ?? [])],
    matchCandidates: [...(fixtures.matchCandidates ?? [])],
    assertions: [...(fixtures.assertions ?? [])],
    auditEvents: [...(fixtures.auditEvents ?? [])],
    reportArtifacts: [...(fixtures.reportArtifacts ?? [])]
  };
  const persist = options.persist ?? (async () => {});

  return {
    kind: options.kind ?? "memory",

    async listEntities() {
      return state.entities;
    },

    async getEntity(idOrLei) {
      return state.entities.find((item) => item.id === idOrLei || item.lei === idOrLei) ?? null;
    },

    async listEntityRelationships(entityId) {
      return state.relationships.filter(
        (item) => item.sourceEntityId === entityId || item.targetEntityId === entityId
      );
    },

    async listExposures(filter = {}) {
      return filterItems(state.exposures, filterExposure(filter));
    },

    async listImportJobs(filter = {}) {
      return filterItems(state.importJobs, filterImportJob(filter)).sort(compareCreatedAtDesc);
    },

    async listDataQualityFindings(filter = {}) {
      return filterItems(state.dataQualityFindings, filterDataQualityFinding(filter))
        .sort(compareFindingPriority);
    },

    async listReportArtifacts(filter = {}) {
      return filterItems(state.reportArtifacts, filterReportArtifact(filter)).sort(compareCreatedAtDesc);
    },

    async getReportArtifact(reportId) {
      return state.reportArtifacts.find((item) => item.id === reportId) ?? null;
    },

    async createReportArtifact(input) {
      const now = new Date().toISOString();
      const reportArtifact = {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        reportType: input.reportType,
        schemaVersion: input.schemaVersion,
        title: input.title,
        contentHash: input.contentHash,
        integrity: input.integrity ?? null,
        payload: input.payload,
        createdBy: input.createdBy ?? null,
        createdAt: now
      };
      state.reportArtifacts.push(reportArtifact);
      appendAuditEvent(state, {
        tenantId: reportArtifact.tenantId,
        actorId: reportArtifact.createdBy,
        eventType: "REPORT_ARTIFACT_CREATED",
        subjectType: "REPORT_ARTIFACT",
        subjectId: reportArtifact.id,
        payload: {
          reportType: reportArtifact.reportType,
          schemaVersion: reportArtifact.schemaVersion,
          contentHash: reportArtifact.contentHash
        }
      });
      await persist(state);
      return reportArtifact;
    },

    async replaceDataQualityFindings({ tenantId = null, findings = [] } = {}) {
      const nextFindings = findings.map((finding) => ({
        ...finding,
        tenantId: finding.tenantId ?? tenantId,
        status: finding.status ?? "OPEN",
        observedAt: finding.observedAt ?? new Date().toISOString(),
        createdAt: finding.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }));
      state.dataQualityFindings = [
        ...state.dataQualityFindings.filter((finding) => finding.tenantId !== tenantId),
        ...nextFindings
      ];
      appendAuditEvent(state, {
        tenantId,
        actorId: null,
        eventType: "DATA_QUALITY_CHECKS_REPLACED",
        subjectType: "DATA_QUALITY",
        subjectId: deterministicUuid(`data-quality:${tenantId ?? "reference"}`),
        payload: summarizeFindingReplacement(nextFindings)
      });
      await persist(state);
      return nextFindings;
    },

    async createImportJob(input) {
      const now = new Date().toISOString();
      const importJob = {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        importType: input.importType,
        sourceName: input.sourceName,
        status: input.status ?? "PENDING",
        summary: input.summary ?? {},
        errors: input.errors ?? [],
        createdBy: input.createdBy ?? null,
        createdAt: now,
        completedAt: input.status && input.status !== "PENDING" ? now : null
      };
      state.importJobs.push(importJob);
      appendAuditEvent(state, {
        tenantId: importJob.tenantId,
        actorId: importJob.createdBy,
        eventType: "IMPORT_JOB_CREATED",
        subjectType: "IMPORT_JOB",
        subjectId: importJob.id,
        payload: importJob
      });
      await persist(state);
      return importJob;
    },

    async updateImportJob(importJobId, patch) {
      const importJob = state.importJobs.find((item) => item.id === importJobId);
      if (!importJob) {
        return null;
      }
      Object.assign(importJob, {
        status: patch.status ?? importJob.status,
        summary: patch.summary ?? importJob.summary,
        errors: patch.errors ?? importJob.errors,
        completedAt:
          patch.status && patch.status !== "PENDING"
            ? new Date().toISOString()
            : importJob.completedAt
      });
      await persist(state);
      return importJob;
    },

    async listCases(filter = {}) {
      return filterItems(state.cases, filterCase(filter)).sort(compareCreatedAtDesc);
    },

    async getCase(caseId) {
      return state.cases.find((item) => item.id === caseId) ?? null;
    },

    async createCase(input) {
      const now = new Date().toISOString();
      const investigationCase = {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        caseType: input.caseType,
        title: input.title,
        status: input.status ?? "OPEN",
        priority: input.priority ?? "MEDIUM",
        subjectType: input.subjectType ?? null,
        subjectId: input.subjectId ?? null,
        scenarioId: input.scenarioId ?? null,
        claimIds: input.claimIds ?? [],
        exposureIds: input.exposureIds ?? [],
        owner: input.owner ?? null,
        disposition: input.disposition ?? null,
        controlOverride: input.controlOverride ?? null,
        notes: input.notes ?? [],
        createdBy: input.createdBy ?? null,
        createdAt: now,
        updatedAt: now
      };
      state.cases.push(investigationCase);
      appendAuditEvent(state, {
        tenantId: investigationCase.tenantId,
        actorId: investigationCase.createdBy,
        eventType: "CASE_CREATED",
        subjectType: "CASE",
        subjectId: investigationCase.id,
        payload: investigationCase
      });
      await persist(state);
      return investigationCase;
    },

    async updateCase(caseId, patch) {
      const investigationCase = state.cases.find((item) => item.id === caseId);
      if (!investigationCase) {
        return null;
      }
      Object.assign(investigationCase, {
        status: patch.status ?? investigationCase.status,
        priority: patch.priority ?? investigationCase.priority,
        owner: patch.owner ?? investigationCase.owner,
        disposition: patch.disposition ?? investigationCase.disposition,
        controlOverride: patch.controlOverride ?? investigationCase.controlOverride ?? null,
        notes: appendCaseNote(investigationCase.notes ?? [], patch.note, patch.actorId),
        updatedAt: new Date().toISOString()
      });
      appendAuditEvent(state, {
        tenantId: investigationCase.tenantId,
        actorId: patch.actorId ?? null,
        eventType: "CASE_UPDATED",
        subjectType: "CASE",
        subjectId: investigationCase.id,
        payload: patch
      });
      await persist(state);
      return investigationCase;
    },

    async listOntologyClaims(filter = {}) {
      const relationshipClaims = state.relationships.map(relationshipToOntologyClaim);
      const claimsByKey = new Map();
      for (const claim of [...relationshipClaims, ...state.ontologyClaims]) {
        claimsByKey.set(ontologyClaimKey(claim), claim);
      }
      return filterItems([...claimsByKey.values()], filterOntologyClaim(filter))
        .sort(compareCreatedAtDesc);
    },

    async upsertOntologyClaims(claims) {
      for (const claimInput of claims) {
        const claim = createOntologyClaim(claimInput);
        const index = state.ontologyClaims.findIndex(
          (item) => ontologyClaimKey(item) === ontologyClaimKey(claim)
        );
        if (index >= 0) {
          state.ontologyClaims[index] = { ...state.ontologyClaims[index], ...claim };
        } else {
          state.ontologyClaims.push(claim);
        }
      }
      await persist(state);
      return claims;
    },

    async listScenarios(filter = {}) {
      return filterItems(state.scenarios, filterScenario(filter)).sort(compareCreatedAtDesc);
    },

    async getScenarioResult(scenarioId) {
      return state.scenarioResults.find((item) => item.scenarioId === scenarioId) ?? null;
    },

    async createScenarioRun(input) {
      const scenario = {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        name: input.name,
        shockType: input.shockType,
        parameters: input.parameters,
        ruleVersion: input.ruleVersion,
        createdBy: input.createdBy ?? null,
        createdAt: new Date().toISOString()
      };
      const scenarioResult = {
        id: input.resultId ?? randomUUID(),
        scenarioId: scenario.id,
        result: input.result,
        createdAt: new Date().toISOString()
      };
      state.scenarios.push(scenario);
      state.scenarioResults.push(scenarioResult);
      appendAuditEvent(state, {
        tenantId: scenario.tenantId,
        actorId: scenario.createdBy,
        eventType: "SCENARIO_RUN_CREATED",
        subjectType: "SCENARIO",
        subjectId: scenario.id,
        payload: { scenario, resultSummary: summarizeScenarioResult(input.result) }
      });
      await persist(state);
      return { scenario, result: scenarioResult };
    },

    async listSourceRecords(filter = {}) {
      return filterItems(state.sourceRecords, filterSourceRecord(filter));
    },

    async listEvidence(filter = {}) {
      return filterItems(state.evidence, filterEvidence(filter));
    },

    async insertSourceRecords(sourceRecords) {
      for (const sourceRecord of sourceRecords) {
        const index = state.sourceRecords.findIndex((item) => item.id === sourceRecord.id);
        if (index >= 0) {
          state.sourceRecords[index] = { ...state.sourceRecords[index], ...sourceRecord };
        } else {
          state.sourceRecords.push(sourceRecord);
        }
      }
      await persist(state);
      return sourceRecords;
    },

    async upsertEvidence(evidenceRecords) {
      for (const evidence of evidenceRecords) {
        const index = state.evidence.findIndex((item) => item.id === evidence.id);
        if (index >= 0) {
          state.evidence[index] = { ...state.evidence[index], ...evidence };
        } else {
          state.evidence.push(evidence);
        }
      }
      await persist(state);
      return evidenceRecords;
    },

    async listInternalCounterparties(filter = {}) {
      return filterItems(state.counterparties, filterCounterparty(filter));
    },

    async listMatchCandidates(filter = {}) {
      return filterItems(state.matchCandidates, filterCandidate(filter));
    },

    async listAssertions(filter = {}) {
      return filterItems(state.assertions, filterAssertion(filter));
    },

    async listAuditEvents(filter = {}) {
      return filterItems(state.auditEvents, filterAuditEvent(filter)).map(cloneAuditEvent);
    },

    async ensureTenant(tenant) {
      const index = state.tenants.findIndex((item) => item.id === tenant.id);
      if (index >= 0) {
        state.tenants[index] = { ...state.tenants[index], ...tenant };
      } else {
        state.tenants.push(tenant);
      }
      await persist(state);
      return tenant;
    },

    async upsertLegalEntities(entities) {
      for (const entity of entities) {
        const index = state.entities.findIndex((item) => item.id === entity.id || item.lei === entity.lei);
        if (index >= 0) {
          state.entities[index] = { ...state.entities[index], ...entity };
        } else {
          state.entities.push(entity);
        }
      }
      await persist(state);
      return entities;
    },

    async upsertRelationships(relationships) {
      for (const relationship of relationships) {
        const index = state.relationships.findIndex((item) => item.id === relationship.id);
        if (index >= 0) {
          state.relationships[index] = { ...state.relationships[index], ...relationship };
        } else {
          state.relationships.push(relationship);
        }
      }
      const claims = relationships.map(relationshipToOntologyClaim);
      await this.upsertOntologyClaims(claims);
      await persist(state);
      return relationships;
    },

    async insertInternalCounterparties(counterparties) {
      for (const counterparty of counterparties) {
        const index = state.counterparties.findIndex(
          (item) =>
            item.tenantId === counterparty.tenantId &&
            item.sourceSystem === counterparty.sourceSystem &&
            item.sourceRecordId === counterparty.sourceRecordId
        );
        if (index >= 0) {
          state.counterparties[index] = { ...state.counterparties[index], ...counterparty };
        } else {
          state.counterparties.push(counterparty);
        }
      }
      await persist(state);
      return counterparties;
    },

    async insertExposures(exposures) {
      for (const exposure of exposures) {
        const index = state.exposures.findIndex(
          (item) =>
            item.tenantId === exposure.tenantId &&
            item.sourceSystem === exposure.sourceSystem &&
            item.sourceRecordId === exposure.sourceRecordId
        );
        if (index >= 0) {
          state.exposures[index] = { ...state.exposures[index], ...exposure };
        } else {
          state.exposures.push(exposure);
        }
      }
      await persist(state);
      return exposures;
    },

    async upsertMatchCandidates(candidates) {
      const blockedPairs = new Set(
        state.assertions
          .filter((assertion) => assertion.assertionType === "DO_NOT_MERGE")
          .map((assertion) => doNotMergeKey(assertion.payload))
      );
      const allowedCandidates = candidates.filter(
        (candidate) =>
          !blockedPairs.has(
            doNotMergeKey({
              internalCounterpartyId: candidate.internalCounterpartyId,
              candidateEntityId: candidate.candidateEntityId
            })
          )
      );

      for (const candidate of allowedCandidates) {
        const index = state.matchCandidates.findIndex(
          (item) =>
            item.tenantId === candidate.tenantId &&
            item.internalCounterpartyId === candidate.internalCounterpartyId &&
            item.candidateEntityId === candidate.candidateEntityId &&
            item.matchMethod === candidate.matchMethod
        );
        if (index >= 0) {
          state.matchCandidates[index] = { ...state.matchCandidates[index], ...candidate };
        } else {
          state.matchCandidates.push(candidate);
        }
      }
      await persist(state);
      return allowedCandidates;
    },

    async approveMatchCandidate(candidateId, options = {}) {
      const candidate = state.matchCandidates.find((item) => item.id === candidateId);
      if (!candidate) {
        return null;
      }
      if (await this.hasDoNotMergeAssertion(candidate.tenantId, candidate.internalCounterpartyId, candidate.candidateEntityId)) {
        throw new Error("candidate_blocked_by_do_not_merge");
      }
      candidate.status = "APPROVED";
      candidate.reviewedAt = new Date().toISOString();

      for (const counterparty of state.counterparties) {
        if (counterparty.id === candidate.internalCounterpartyId) {
          counterparty.status = "MATCHED";
        }
      }

      for (const exposure of state.exposures) {
        if (exposure.counterpartyId === candidate.internalCounterpartyId) {
          exposure.resolvedEntityId = candidate.candidateEntityId;
        }
      }

      appendAuditEvent(state, {
        tenantId: candidate.tenantId,
        actorId: options.actorId,
        eventType: "MATCH_CANDIDATE_APPROVED",
        subjectType: "MATCH_CANDIDATE",
        subjectId: candidate.id,
        payload: { candidate }
      });
      await this.upsertOntologyClaims([
        createOntologyClaim({
          id: deterministicUuid(`claim:match-approved:${candidate.id}`),
          tenantId: candidate.tenantId,
          subjectType: "INTERNAL_COUNTERPARTY",
          subjectId: candidate.internalCounterpartyId,
          predicate: OntologyPredicate.RESOLVED_TO,
          objectType: "LEGAL_ENTITY",
          objectId: candidate.candidateEntityId,
          assertionKind: OntologyClaimKind.ANALYST_CURATED,
          confidence: candidate.score,
          status: OntologyClaimStatus.ACTIVE,
          relatedResourceType: "MATCH_CANDIDATE",
          relatedResourceId: candidate.id,
          explanation: candidate.explanation ?? {},
          createdBy: options.actorId ?? null,
          reviewedBy: options.actorId ?? null
        })
      ]);

      await persist(state);
      return candidate;
    },

    async rejectMatchCandidate(candidateId, options = {}) {
      const candidate = state.matchCandidates.find((item) => item.id === candidateId);
      if (!candidate) {
        return null;
      }
      candidate.status = "REJECTED";
      candidate.reviewedAt = new Date().toISOString();
      appendAuditEvent(state, {
        tenantId: candidate.tenantId,
        actorId: options.actorId,
        eventType: "MATCH_CANDIDATE_REJECTED",
        subjectType: "MATCH_CANDIDATE",
        subjectId: candidate.id,
        payload: { candidate, reason: options.reason ?? null }
      });
      await persist(state);
      return candidate;
    },

    async createDoNotMergeAssertion(input) {
      const assertion = {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        subjectType: "MATCH",
        subjectId: input.internalCounterpartyId,
        assertionType: "DO_NOT_MERGE",
        payload: {
          internalCounterpartyId: input.internalCounterpartyId,
          candidateEntityId: input.candidateEntityId,
          reason: input.reason ?? null
        },
        assertedBy: input.actorId ?? null,
        reviewStatus: "APPROVED",
        createdAt: new Date().toISOString()
      };
      state.assertions.push(assertion);
      for (const candidate of state.matchCandidates) {
        if (
          candidate.internalCounterpartyId === input.internalCounterpartyId &&
          candidate.candidateEntityId === input.candidateEntityId &&
          candidate.status === "PROPOSED"
        ) {
          candidate.status = "REJECTED";
          candidate.reviewedAt = new Date().toISOString();
        }
      }
      appendAuditEvent(state, {
        tenantId: input.tenantId,
        actorId: input.actorId,
        eventType: "DO_NOT_MERGE_ASSERTED",
        subjectType: "MATCH",
        subjectId: input.internalCounterpartyId,
        payload: assertion.payload
      });
      await this.upsertOntologyClaims([
        createOntologyClaim({
          id: deterministicUuid(
            `claim:do-not-merge:${input.tenantId}:${input.internalCounterpartyId}:${input.candidateEntityId}`
          ),
          tenantId: input.tenantId,
          subjectType: "INTERNAL_COUNTERPARTY",
          subjectId: input.internalCounterpartyId,
          predicate: OntologyPredicate.DO_NOT_MERGE_WITH,
          objectType: "LEGAL_ENTITY",
          objectId: input.candidateEntityId,
          assertionKind: OntologyClaimKind.ANALYST_CURATED,
          confidence: 1,
          status: OntologyClaimStatus.ACTIVE,
          relatedResourceType: "ASSERTION",
          relatedResourceId: assertion.id,
          explanation: { reason: input.reason ?? null },
          createdBy: input.actorId ?? null,
          reviewedBy: input.actorId ?? null
        })
      ]);
      await persist(state);
      return assertion;
    },

    async hasDoNotMergeAssertion(tenantId, internalCounterpartyId, candidateEntityId) {
      return state.assertions.some(
        (assertion) =>
          assertion.tenantId === tenantId &&
          assertion.assertionType === "DO_NOT_MERGE" &&
          assertion.payload.internalCounterpartyId === internalCounterpartyId &&
          assertion.payload.candidateEntityId === candidateEntityId
      );
    },

    async close() {}
  };
}

async function readState(storePath) {
  try {
    const raw = await readFile(storePath, "utf8");
    return { ...emptyState(), ...JSON.parse(raw) };
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    const state = emptyState();
    await mkdir(dirname(storePath), { recursive: true });
    await writeFile(storePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    return state;
  }
}

function emptyState() {
  return {
    tenants: [],
    sourceRecords: [],
    evidence: [],
    entities: [],
    relationships: [],
    exposures: [],
    scenarios: [],
    scenarioResults: [],
    ontologyClaims: [],
    cases: [],
    importJobs: [],
    counterparties: [],
    matchCandidates: [],
    assertions: [],
    auditEvents: [],
    reportArtifacts: []
  };
}

export function createPostgresRepository({ databaseUrl }) {
  const pool = new Pool({ connectionString: databaseUrl });
  const appendAudit = (queryable, input) => appendPostgresAuditEvent(queryable, input);

  return {
    kind: "postgres",

    async listEntities() {
      const result = await pool.query(`
        select
          id,
          lei,
          legal_name as "legalName",
          jurisdiction,
          legal_form_code as "legalFormCode",
          entity_status as "entityStatus",
          created_at as "createdAt",
          updated_at as "updatedAt"
        from legal_entity
        order by legal_name
      `);
      return result.rows;
    },

    async getEntity(idOrLei) {
      const result = await pool.query(
        `
          select
            id,
            lei,
            legal_name as "legalName",
            jurisdiction,
            legal_form_code as "legalFormCode",
            entity_status as "entityStatus",
            created_at as "createdAt",
            updated_at as "updatedAt"
          from legal_entity
          where id::text = $1 or lei = $1
          limit 1
        `,
        [idOrLei]
      );
      return result.rows[0] ?? null;
    },

    async listEntityRelationships(entityId) {
      const result = await pool.query(
        `
          select
            id,
            source_entity_id as "sourceEntityId",
            target_entity_id as "targetEntityId",
            relationship_type as "relationshipType",
            ownership_percentage as "ownershipPercentage",
            confidence,
            status,
            valid_from as "validFrom",
            valid_to as "validTo",
            evidence_id as "evidenceId",
            source
          from entity_relationship
          where source_entity_id = $1 or target_entity_id = $1
          order by relationship_type
        `,
        [entityId]
      );
      return result.rows;
    },

    async listExposures(filter = {}) {
      const conditions = [];
      const values = [];
      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(`
        select
          id,
          tenant_id as "tenantId",
          source_system as "sourceSystem",
          source_record_id as "sourceRecordId",
          internal_counterparty_id as "counterpartyId",
          resolved_entity_id as "resolvedEntityId",
          instrument_id as "instrumentId",
          exposure_type as "exposureType",
          exposure_measure as "measure",
          amount::float8 as amount,
          currency,
          as_of_date as "asOfDate",
          evidence_id as "evidenceId"
        from exposure
        ${where}
        order by as_of_date desc, source_record_id
      `, values);
      return result.rows;
    },

    async listImportJobs(filter = {}) {
      const conditions = [];
      const values = [];
      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.status) {
        values.push(filter.status);
        conditions.push(`status = $${values.length}`);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            import_type as "importType",
            source_name as "sourceName",
            status,
            summary,
            errors,
            created_by as "createdBy",
            created_at as "createdAt",
            completed_at as "completedAt"
          from import_job
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async listDataQualityFindings(filter = {}) {
      const conditions = [];
      const values = [];
      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.status) {
        values.push(filter.status);
        conditions.push(`status = $${values.length}`);
      }
      if (filter.severity) {
        values.push(filter.severity);
        conditions.push(`severity = $${values.length}`);
      }
      if (filter.blocking !== undefined) {
        values.push(Boolean(filter.blocking));
        conditions.push(`blocking = $${values.length}`);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            rule_id as "ruleId",
            finding_type as "findingType",
            severity,
            blocking,
            subject_type as "subjectType",
            subject_id as "subjectId",
            title,
            message,
            evidence_ids as "evidenceIds",
            related_entity_ids as "relatedEntityIds",
            related_exposure_ids as "relatedExposureIds",
            related_claim_ids as "relatedClaimIds",
            related_import_job_id as "relatedImportJobId",
            status,
            payload,
            observed_at as "observedAt",
            created_at as "createdAt",
            updated_at as "updatedAt"
          from data_quality_finding
          ${where}
          order by
            case severity
              when 'CRITICAL' then 4
              when 'HIGH' then 3
              when 'WARNING' then 2
              else 1
            end desc,
            blocking desc,
            observed_at desc
        `,
        values
      );
      return result.rows;
    },

    async listReportArtifacts(filter = {}) {
      const conditions = [];
      const values = [];
      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.reportType) {
        values.push(filter.reportType);
        conditions.push(`report_type = $${values.length}`);
      }
      if (filter.schemaVersion) {
        values.push(filter.schemaVersion);
        conditions.push(`schema_version = $${values.length}`);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            report_type as "reportType",
            schema_version as "schemaVersion",
            title,
            content_hash as "contentHash",
            integrity,
            payload,
            created_by as "createdBy",
            created_at as "createdAt"
          from report_artifact
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async getReportArtifact(reportId) {
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            report_type as "reportType",
            schema_version as "schemaVersion",
            title,
            content_hash as "contentHash",
            integrity,
            payload,
            created_by as "createdBy",
            created_at as "createdAt"
          from report_artifact
          where id = $1
          limit 1
        `,
        [reportId]
      );
      return result.rows[0] ?? null;
    },

    async createReportArtifact(input) {
      const result = await pool.query(
        `
          insert into report_artifact (
            id,
            tenant_id,
            report_type,
            schema_version,
            title,
            content_hash,
            integrity,
            payload,
            created_by
          )
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          returning
            id,
            tenant_id as "tenantId",
            report_type as "reportType",
            schema_version as "schemaVersion",
            title,
            content_hash as "contentHash",
            integrity,
            payload,
            created_by as "createdBy",
            created_at as "createdAt"
        `,
        [
          input.id ?? randomUUID(),
          input.tenantId,
          input.reportType,
          input.schemaVersion,
          input.title,
          input.contentHash,
          input.integrity ?? null,
          input.payload,
          input.createdBy ?? null
        ]
      );
      const reportArtifact = result.rows[0];
      await appendAudit(pool, {
        tenantId: reportArtifact.tenantId,
        actorId: reportArtifact.createdBy,
        eventType: "REPORT_ARTIFACT_CREATED",
        subjectType: "REPORT_ARTIFACT",
        subjectId: reportArtifact.id,
        payload: {
          reportType: reportArtifact.reportType,
          schemaVersion: reportArtifact.schemaVersion,
          contentHash: reportArtifact.contentHash
        }
      });
      return reportArtifact;
    },

    async replaceDataQualityFindings({ tenantId, findings = [] } = {}) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("delete from data_quality_finding where tenant_id = $1", [tenantId]);
        for (const finding of findings) {
          await client.query(
            `
              insert into data_quality_finding (
                id,
                tenant_id,
                rule_id,
                finding_type,
                severity,
                blocking,
                subject_type,
                subject_id,
                title,
                message,
                evidence_ids,
                related_entity_ids,
                related_exposure_ids,
                related_claim_ids,
                related_import_job_id,
                status,
                payload,
                observed_at
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
            `,
            [
              finding.id,
              finding.tenantId ?? tenantId,
              finding.ruleId,
              finding.findingType,
              finding.severity,
              finding.blocking,
              finding.subjectType,
              finding.subjectId,
              finding.title,
              finding.message,
              finding.evidenceIds ?? [],
              finding.relatedEntityIds ?? [],
              finding.relatedExposureIds ?? [],
              finding.relatedClaimIds ?? [],
              finding.relatedImportJobId ?? null,
              finding.status ?? "OPEN",
              finding.payload ?? {},
              finding.observedAt ?? new Date().toISOString()
            ]
          );
        }
        await appendAudit(client, {
          tenantId,
          actorId: null,
          eventType: "DATA_QUALITY_CHECKS_REPLACED",
          subjectType: "DATA_QUALITY",
          subjectId: deterministicUuid(`data-quality:${tenantId ?? "reference"}`),
          payload: summarizeFindingReplacement(findings)
        });
        await client.query("commit");
        return findings;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async createImportJob(input) {
      const result = await pool.query(
        `
          insert into import_job (
            id,
            tenant_id,
            import_type,
            source_name,
            status,
            summary,
            errors,
            created_by,
            completed_at
          )
          values ($1, $2, $3, $4, $5, $6, $7, $8, case when $5 = 'PENDING' then null else now() end)
          returning
            id,
            tenant_id as "tenantId",
            import_type as "importType",
            source_name as "sourceName",
            status,
            summary,
            errors,
            created_by as "createdBy",
            created_at as "createdAt",
            completed_at as "completedAt"
        `,
        [
          input.id ?? randomUUID(),
          input.tenantId,
          input.importType,
          input.sourceName,
          input.status ?? "PENDING",
          input.summary ?? {},
          input.errors ?? [],
          input.createdBy ?? null
        ]
      );
      const importJob = result.rows[0];
      await appendAudit(pool, {
        tenantId: importJob.tenantId,
        actorId: importJob.createdBy,
        eventType: "IMPORT_JOB_CREATED",
        subjectType: "IMPORT_JOB",
        subjectId: importJob.id,
        payload: importJob
      });
      return importJob;
    },

    async updateImportJob(importJobId, patch) {
      const result = await pool.query(
        `
          update import_job
          set
            status = coalesce($2, status),
            summary = coalesce($3, summary),
            errors = coalesce($4, errors),
            completed_at = case
              when $2 is not null and $2 <> 'PENDING' then now()
              else completed_at
            end
          where id = $1
          returning
            id,
            tenant_id as "tenantId",
            import_type as "importType",
            source_name as "sourceName",
            status,
            summary,
            errors,
            created_by as "createdBy",
            created_at as "createdAt",
            completed_at as "completedAt"
        `,
        [
          importJobId,
          patch.status ?? null,
          patch.summary ?? null,
          patch.errors ?? null
        ]
      );
      return result.rows[0] ?? null;
    },

    async listCases(filter = {}) {
      const conditions = [];
      const values = [];
      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.status) {
        values.push(filter.status);
        conditions.push(`status = $${values.length}`);
      }
      if (filter.caseType) {
        values.push(filter.caseType);
        conditions.push(`case_type = $${values.length}`);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            case_type as "caseType",
            title,
            status,
            priority,
            subject_type as "subjectType",
            subject_id as "subjectId",
            scenario_id as "scenarioId",
            claim_ids as "claimIds",
            exposure_ids as "exposureIds",
            owner,
            disposition,
            control_override as "controlOverride",
            notes,
            created_by as "createdBy",
            created_at as "createdAt",
            updated_at as "updatedAt"
          from investigation_case
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async getCase(caseId) {
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            case_type as "caseType",
            title,
            status,
            priority,
            subject_type as "subjectType",
            subject_id as "subjectId",
            scenario_id as "scenarioId",
            claim_ids as "claimIds",
            exposure_ids as "exposureIds",
            owner,
            disposition,
            control_override as "controlOverride",
            notes,
            created_by as "createdBy",
            created_at as "createdAt",
            updated_at as "updatedAt"
          from investigation_case
          where id = $1
          limit 1
        `,
        [caseId]
      );
      return result.rows[0] ?? null;
    },

    async createCase(input) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await client.query(
          `
            insert into investigation_case (
              id,
              tenant_id,
              case_type,
              title,
              status,
              priority,
              subject_type,
              subject_id,
              scenario_id,
              claim_ids,
              exposure_ids,
              owner,
              disposition,
              control_override,
              notes,
              created_by
            )
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            returning
              id,
              tenant_id as "tenantId",
              case_type as "caseType",
              title,
              status,
              priority,
              subject_type as "subjectType",
              subject_id as "subjectId",
              scenario_id as "scenarioId",
              claim_ids as "claimIds",
              exposure_ids as "exposureIds",
              owner,
              disposition,
              control_override as "controlOverride",
              notes,
              created_by as "createdBy",
              created_at as "createdAt",
              updated_at as "updatedAt"
          `,
          [
            input.id ?? randomUUID(),
            input.tenantId,
            input.caseType,
            input.title,
            input.status ?? "OPEN",
            input.priority ?? "MEDIUM",
            input.subjectType ?? null,
            input.subjectId ?? null,
            input.scenarioId ?? null,
            input.claimIds ?? [],
            input.exposureIds ?? [],
            input.owner ?? null,
            input.disposition ?? null,
            input.controlOverride ?? null,
            input.notes ?? [],
            input.createdBy ?? null
          ]
        );
        const investigationCase = result.rows[0];
        await appendAudit(client, {
          tenantId: investigationCase.tenantId,
          actorId: investigationCase.createdBy,
          eventType: "CASE_CREATED",
          subjectType: "CASE",
          subjectId: investigationCase.id,
          payload: investigationCase
        });
        await client.query("commit");
        return investigationCase;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async updateCase(caseId, patch) {
      const result = await pool.query(
        `
          update investigation_case
          set
            status = coalesce($2, status),
            priority = coalesce($3, priority),
            owner = coalesce($4, owner),
            disposition = coalesce($5, disposition),
            control_override = coalesce($6, control_override),
            notes = case
              when $7::jsonb is null then notes
              else notes || $7::jsonb
            end,
            updated_at = now()
          where id = $1
          returning
            id,
            tenant_id as "tenantId",
            case_type as "caseType",
            title,
            status,
            priority,
            subject_type as "subjectType",
            subject_id as "subjectId",
            scenario_id as "scenarioId",
            claim_ids as "claimIds",
            exposure_ids as "exposureIds",
            owner,
            disposition,
            control_override as "controlOverride",
            notes,
            created_by as "createdBy",
            created_at as "createdAt",
            updated_at as "updatedAt"
        `,
        [
          caseId,
          patch.status ?? null,
          patch.priority ?? null,
          patch.owner ?? null,
          patch.disposition ?? null,
          patch.controlOverride ?? null,
          patch.note
            ? JSON.stringify([createCaseNote(patch.note, patch.actorId)])
            : null
        ]
      );
      const investigationCase = result.rows[0] ?? null;
      if (investigationCase) {
        await appendAudit(pool, {
          tenantId: investigationCase.tenantId,
          actorId: patch.actorId ?? null,
          eventType: "CASE_UPDATED",
          subjectType: "CASE",
          subjectId: investigationCase.id,
          payload: patch
        });
      }
      return investigationCase;
    },

    async listOntologyClaims(filter = {}) {
      const claimConditions = [];
      const claimValues = [];
      addOntologyClaimFilterConditions(filter, claimConditions, claimValues);
      const claimWhere =
        claimConditions.length > 0 ? `where ${claimConditions.join(" and ")}` : "";
      const persistedClaims = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            subject_type as "subjectType",
            subject_id::text as "subjectId",
            predicate,
            object_type as "objectType",
            object_id::text as "objectId",
            assertion_kind as "assertionKind",
            confidence::float8 as confidence,
            status,
            valid_from as "validFrom",
            valid_to as "validTo",
            evidence_id as "evidenceId",
            source_record_id as "sourceRecordId",
            rule_id as "ruleId",
            related_resource_type as "relatedResourceType",
            related_resource_id as "relatedResourceId",
            explanation,
            created_by as "createdBy",
            reviewed_by as "reviewedBy",
            created_at as "createdAt",
            updated_at as "updatedAt"
          from ontology_claim
          ${claimWhere}
          order by created_at desc
        `,
        claimValues
      );

      const relationshipClaims = await pool.query(
        `
          select
            source_entity_id::text as "subjectId",
            relationship_type as "relationshipType",
            target_entity_id::text as "objectId",
            confidence::float8 as confidence,
            case
              when status in ('APPROVED', 'ACTIVE') then 'ACTIVE'
              when status = 'REJECTED' then 'REJECTED'
              when status = 'SUPERSEDED' then 'SUPERSEDED'
              else 'ACTIVE'
            end as status,
            valid_from as "validFrom",
            valid_to as "validTo",
            evidence_id as "evidenceId",
            source,
            id::text as "relatedResourceId",
            created_at as "createdAt"
          from entity_relationship
        `
      );
      const dynamicClaims = relationshipClaims.rows
        .map(rowToRelationshipOntologyClaim)
        .filter(filterOntologyClaim(filter));
      const claimsByKey = new Map();
      for (const claim of [...dynamicClaims, ...persistedClaims.rows]) {
        claimsByKey.set(ontologyClaimKey(claim), claim);
      }
      return [...claimsByKey.values()].sort(compareCreatedAtDesc);
    },

    async upsertOntologyClaims(claims) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const upserted = [];
        for (const claimInput of claims) {
          const claim = createOntologyClaim(claimInput);
          const result = await client.query(
            `
              insert into ontology_claim (
                id,
                tenant_id,
                subject_type,
                subject_id,
                predicate,
                object_type,
                object_id,
                assertion_kind,
                confidence,
                status,
                valid_from,
                valid_to,
                evidence_id,
                source_record_id,
                rule_id,
                related_resource_type,
                related_resource_id,
                explanation,
                created_by,
                reviewed_by
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
              on conflict (related_resource_type, related_resource_id, predicate)
              do update set
                tenant_id = excluded.tenant_id,
                subject_type = excluded.subject_type,
                subject_id = excluded.subject_id,
                object_type = excluded.object_type,
                object_id = excluded.object_id,
                assertion_kind = excluded.assertion_kind,
                confidence = excluded.confidence,
                status = excluded.status,
                valid_from = excluded.valid_from,
                valid_to = excluded.valid_to,
                evidence_id = excluded.evidence_id,
                source_record_id = excluded.source_record_id,
                rule_id = excluded.rule_id,
                explanation = excluded.explanation,
                reviewed_by = excluded.reviewed_by,
                updated_at = now()
              returning
                id,
                tenant_id as "tenantId",
                subject_type as "subjectType",
                subject_id::text as "subjectId",
                predicate,
                object_type as "objectType",
                object_id::text as "objectId",
                assertion_kind as "assertionKind",
                confidence::float8 as confidence,
                status,
                valid_from as "validFrom",
                valid_to as "validTo",
                evidence_id as "evidenceId",
                source_record_id as "sourceRecordId",
                rule_id as "ruleId",
                related_resource_type as "relatedResourceType",
                related_resource_id as "relatedResourceId",
                explanation,
                created_by as "createdBy",
                reviewed_by as "reviewedBy",
                created_at as "createdAt",
                updated_at as "updatedAt"
            `,
            [
              claim.id,
              claim.tenantId,
              claim.subjectType,
              claim.subjectId,
              claim.predicate,
              claim.objectType,
              claim.objectId,
              claim.assertionKind,
              claim.confidence,
              claim.status,
              claim.validFrom,
              claim.validTo,
              claim.evidenceId,
              claim.sourceRecordId,
              claim.ruleId,
              claim.relatedResourceType,
              claim.relatedResourceId,
              claim.explanation,
              claim.createdBy,
              claim.reviewedBy
            ]
          );
          upserted.push(result.rows[0]);
        }
        await client.query("commit");
        return upserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async listScenarios(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            name,
            shock_type as "shockType",
            parameters,
            rule_version as "ruleVersion",
            created_by as "createdBy",
            created_at as "createdAt"
          from scenario
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async getScenarioResult(scenarioId) {
      const result = await pool.query(
        `
          select
            id,
            scenario_id as "scenarioId",
            exposure_impact as result,
            created_at as "createdAt"
          from scenario_result
          where scenario_id = $1
          order by created_at desc
          limit 1
        `,
        [scenarioId]
      );
      return result.rows[0] ?? null;
    },

    async createScenarioRun(input) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const scenarioId = input.id ?? randomUUID();
        const resultId = input.resultId ?? randomUUID();
        const scenarioResult = await client.query(
          `
            insert into scenario (
              id,
              tenant_id,
              name,
              shock_type,
              parameters,
              rule_version,
              created_by
            )
            values ($1, $2, $3, $4, $5, $6, $7)
            returning
              id,
              tenant_id as "tenantId",
              name,
              shock_type as "shockType",
              parameters,
              rule_version as "ruleVersion",
              created_by as "createdBy",
              created_at as "createdAt"
          `,
          [
            scenarioId,
            input.tenantId,
            input.name,
            input.shockType,
            input.parameters,
            input.ruleVersion,
            input.createdBy ?? null
          ]
        );
        const resultResult = await client.query(
          `
            insert into scenario_result (
              id,
              scenario_id,
              impact_type,
              confidence,
              propagation_path,
              exposure_impact
            )
            values ($1, $2, 'SUMMARY', $3, $4, $5)
            returning
              id,
              scenario_id as "scenarioId",
              exposure_impact as result,
              created_at as "createdAt"
          `,
          [
            resultId,
            scenarioId,
            input.result?.paths?.length > 0 ? 0.96 : 1,
            input.result?.paths ?? [],
            input.result
          ]
        );
        await appendAudit(client, {
          tenantId: input.tenantId,
          actorId: input.createdBy ?? null,
          eventType: "SCENARIO_RUN_CREATED",
          subjectType: "SCENARIO",
          subjectId: scenarioId,
          payload: { scenario: scenarioResult.rows[0], resultSummary: summarizeScenarioResult(input.result) }
        });
        await client.query("commit");
        return { scenario: scenarioResult.rows[0], result: resultResult.rows[0] };
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async listSourceRecords(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.externalRecordId) {
        values.push(filter.externalRecordId);
        conditions.push(`external_record_id = $${values.length}`);
      }
      if (filter.ids?.length > 0) {
        values.push(filter.ids);
        conditions.push(`id = any($${values.length})`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            source_name as "sourceName",
            source_type as "sourceType",
            external_record_id as "externalRecordId",
            raw_payload as "rawPayload",
            observed_at as "observedAt",
            ingested_at as "ingestedAt",
            payload_hash as "payloadHash"
          from source_record
          ${where}
          order by ingested_at desc
        `,
        values
      );
      return result.rows;
    },

    async listEvidence(filter = {}) {
      const conditions = [];
      const values = [];
      const anyConditions = [];

      if (filter.ids?.length > 0) {
        values.push(filter.ids);
        anyConditions.push(`id = any($${values.length})`);
      }
      if (filter.sourceRecordIds?.length > 0) {
        values.push(filter.sourceRecordIds);
        anyConditions.push(`source_record_id = any($${values.length})`);
      }
      if (anyConditions.length > 0) {
        conditions.push(`(${anyConditions.join(" or ")})`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            source_record_id as "sourceRecordId",
            source_name as "sourceName",
            source_uri as "sourceUri",
            extract_hash as "extractHash",
            observed_at as "observedAt",
            ingested_at as "ingestedAt",
            reliability_score as "reliabilityScore"
          from evidence
          ${where}
          order by ingested_at desc
        `,
        values
      );
      return result.rows;
    },

    async insertSourceRecords(sourceRecords) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const inserted = [];
        for (const sourceRecord of sourceRecords) {
          const result = await client.query(
            `
              insert into source_record (
                id,
                tenant_id,
                source_name,
                source_type,
                external_record_id,
                raw_payload,
                observed_at,
                payload_hash
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8)
              on conflict (id)
              do update set
                tenant_id = excluded.tenant_id,
                source_name = excluded.source_name,
                source_type = excluded.source_type,
                external_record_id = excluded.external_record_id,
                raw_payload = excluded.raw_payload,
                observed_at = excluded.observed_at,
                payload_hash = excluded.payload_hash
              returning
                id,
                tenant_id as "tenantId",
                source_name as "sourceName",
                source_type as "sourceType",
                external_record_id as "externalRecordId",
                raw_payload as "rawPayload",
                observed_at as "observedAt",
                ingested_at as "ingestedAt",
                payload_hash as "payloadHash"
            `,
            [
              sourceRecord.id,
              sourceRecord.tenantId ?? null,
              sourceRecord.sourceName,
              sourceRecord.sourceType,
              sourceRecord.externalRecordId,
              sourceRecord.rawPayload,
              sourceRecord.observedAt ?? null,
              sourceRecord.payloadHash ?? null
            ]
          );
          inserted.push(result.rows[0]);
        }
        await client.query("commit");
        return inserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async upsertEvidence(evidenceRecords) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const upserted = [];
        for (const evidence of evidenceRecords) {
          const result = await client.query(
            `
              insert into evidence (
                id,
                source_record_id,
                source_name,
                source_uri,
                extract_hash,
                observed_at,
                reliability_score
              )
              values ($1, $2, $3, $4, $5, $6, $7)
              on conflict (id)
              do update set
                source_record_id = excluded.source_record_id,
                source_name = excluded.source_name,
                source_uri = excluded.source_uri,
                extract_hash = excluded.extract_hash,
                observed_at = excluded.observed_at,
                reliability_score = excluded.reliability_score
              returning
                id,
                source_record_id as "sourceRecordId",
                source_name as "sourceName",
                source_uri as "sourceUri",
                extract_hash as "extractHash",
                observed_at as "observedAt",
                ingested_at as "ingestedAt",
                reliability_score as "reliabilityScore"
            `,
            [
              evidence.id,
              evidence.sourceRecordId,
              evidence.sourceName,
              evidence.sourceUri ?? null,
              evidence.extractHash ?? null,
              evidence.observedAt ?? null,
              evidence.reliabilityScore ?? null
            ]
          );
          upserted.push(result.rows[0]);
        }
        await client.query("commit");
        return upserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async listInternalCounterparties(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.statuses?.length > 0) {
        values.push(filter.statuses);
        conditions.push(`status = any($${values.length})`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            source_system as "sourceSystem",
            source_record_id as "sourceRecordId",
            display_name as "displayName",
            country,
            address,
            provided_lei as "providedLei",
            status,
            created_at as "createdAt",
            updated_at as "updatedAt"
          from internal_counterparty
          ${where}
          order by display_name
        `,
        values
      );
      return result.rows;
    },

    async listMatchCandidates(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.internalCounterpartyId) {
        values.push(filter.internalCounterpartyId);
        conditions.push(`internal_counterparty_id = $${values.length}`);
      }
      if (filter.statuses?.length > 0) {
        values.push(filter.statuses);
        conditions.push(`status = any($${values.length})`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            internal_counterparty_id as "internalCounterpartyId",
            candidate_entity_id as "candidateEntityId",
            match_method as "matchMethod",
            score::float8 as score,
            explanation,
            status,
            created_at as "createdAt",
            reviewed_at as "reviewedAt"
          from entity_match_candidate
          ${where}
          order by score desc, created_at desc
        `,
        values
      );
      return result.rows;
    },

    async listAssertions(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.subjectType) {
        values.push(filter.subjectType);
        conditions.push(`subject_type = $${values.length}`);
      }
      if (filter.subjectId) {
        values.push(filter.subjectId);
        conditions.push(`subject_id = $${values.length}`);
      }
      if (filter.assertionType) {
        values.push(filter.assertionType);
        conditions.push(`assertion_type = $${values.length}`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            subject_type as "subjectType",
            subject_id as "subjectId",
            assertion_type as "assertionType",
            payload,
            asserted_by as "assertedBy",
            review_status as "reviewStatus",
            evidence_id as "evidenceId",
            created_at as "createdAt"
          from assertion
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async listAuditEvents(filter = {}) {
      const conditions = [];
      const values = [];

      if (filter.tenantId) {
        values.push(filter.tenantId);
        conditions.push(`tenant_id = $${values.length}`);
      }
      if (filter.subjectType) {
        values.push(filter.subjectType);
        conditions.push(`subject_type = $${values.length}`);
      }
      if (filter.subjectId) {
        values.push(filter.subjectId);
        conditions.push(`subject_id = $${values.length}`);
      }

      const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
      const result = await pool.query(
        `
          select
            id,
            tenant_id as "tenantId",
            actor_id as "actorId",
            event_type as "eventType",
            subject_type as "subjectType",
            subject_id as "subjectId",
            payload,
            previous_hash as "previousHash",
            event_hash as "eventHash",
            created_at as "createdAt"
          from audit_event
          ${where}
          order by created_at desc
        `,
        values
      );
      return result.rows;
    },

    async ensureTenant(tenant) {
      const result = await pool.query(
        `
          insert into tenant (id, name)
          values ($1, $2)
          on conflict (id) do update set name = excluded.name
          returning id, name, created_at as "createdAt"
        `,
        [tenant.id, tenant.name]
      );
      return result.rows[0];
    },

    async upsertLegalEntities(entities) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const upserted = [];
        for (const entity of entities) {
          const result = await client.query(
            `
              insert into legal_entity (
                id,
                lei,
                legal_name,
                jurisdiction,
                legal_form_code,
                entity_status
              )
              values ($1, $2, $3, $4, $5, $6)
              on conflict (id)
              do update set
                lei = excluded.lei,
                legal_name = excluded.legal_name,
                jurisdiction = excluded.jurisdiction,
                legal_form_code = excluded.legal_form_code,
                entity_status = excluded.entity_status,
                updated_at = now()
              returning
                id,
                lei,
                legal_name as "legalName",
                jurisdiction,
                legal_form_code as "legalFormCode",
                entity_status as "entityStatus",
                created_at as "createdAt",
                updated_at as "updatedAt"
            `,
            [
              entity.id,
              entity.lei,
              entity.legalName,
              entity.jurisdiction,
              entity.legalFormCode,
              entity.entityStatus
            ]
          );
          upserted.push(result.rows[0]);
        }
        await client.query("commit");
        return upserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async upsertRelationships(relationships) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const upserted = [];
        for (const relationship of relationships) {
          const result = await client.query(
            `
              insert into entity_relationship (
                id,
                source_entity_id,
                target_entity_id,
                relationship_type,
                ownership_percentage,
                confidence,
                status,
                valid_from,
                valid_to,
                evidence_id,
                source
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
              on conflict (id)
              do update set
                source_entity_id = excluded.source_entity_id,
                target_entity_id = excluded.target_entity_id,
                relationship_type = excluded.relationship_type,
                ownership_percentage = excluded.ownership_percentage,
                confidence = excluded.confidence,
                status = excluded.status,
                valid_from = excluded.valid_from,
                valid_to = excluded.valid_to,
                evidence_id = excluded.evidence_id,
                source = excluded.source
              returning
                id,
                source_entity_id as "sourceEntityId",
                target_entity_id as "targetEntityId",
                relationship_type as "relationshipType",
                ownership_percentage as "ownershipPercentage",
                confidence,
                status,
                valid_from as "validFrom",
                valid_to as "validTo",
                evidence_id as "evidenceId",
                source
            `,
            [
              relationship.id,
              relationship.sourceEntityId,
              relationship.targetEntityId,
              relationship.relationshipType,
              relationship.ownershipPercentage,
              relationship.confidence,
              relationship.status,
              relationship.validFrom,
              relationship.validTo,
              relationship.evidenceId,
              relationship.source
            ]
          );
          upserted.push(result.rows[0]);
        }
        for (const claimInput of upserted.map(relationshipToOntologyClaim)) {
          const claim = createOntologyClaim(claimInput);
          await client.query(
            `
              insert into ontology_claim (
                id,
                tenant_id,
                subject_type,
                subject_id,
                predicate,
                object_type,
                object_id,
                assertion_kind,
                confidence,
                status,
                valid_from,
                valid_to,
                evidence_id,
                source_record_id,
                rule_id,
                related_resource_type,
                related_resource_id,
                explanation,
                created_by,
                reviewed_by
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
              on conflict (related_resource_type, related_resource_id, predicate)
              do update set
                subject_type = excluded.subject_type,
                subject_id = excluded.subject_id,
                object_type = excluded.object_type,
                object_id = excluded.object_id,
                assertion_kind = excluded.assertion_kind,
                confidence = excluded.confidence,
                status = excluded.status,
                valid_from = excluded.valid_from,
                valid_to = excluded.valid_to,
                evidence_id = excluded.evidence_id,
                explanation = excluded.explanation,
                updated_at = now()
            `,
            [
              claim.id,
              claim.tenantId,
              claim.subjectType,
              claim.subjectId,
              claim.predicate,
              claim.objectType,
              claim.objectId,
              claim.assertionKind,
              claim.confidence,
              claim.status,
              claim.validFrom,
              claim.validTo,
              claim.evidenceId,
              claim.sourceRecordId,
              claim.ruleId,
              claim.relatedResourceType,
              claim.relatedResourceId,
              claim.explanation,
              claim.createdBy,
              claim.reviewedBy
            ]
          );
        }
        await client.query("commit");
        return upserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async insertInternalCounterparties(counterparties) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const inserted = [];
        for (const counterparty of counterparties) {
          const result = await client.query(
            `
              insert into internal_counterparty (
                id,
                tenant_id,
                source_system,
                source_record_id,
                display_name,
                country,
                address,
                provided_lei,
                status
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
              on conflict (tenant_id, source_system, source_record_id)
              do update set
                display_name = excluded.display_name,
                country = excluded.country,
                address = excluded.address,
                provided_lei = excluded.provided_lei,
                status = excluded.status,
                updated_at = now()
              returning *
            `,
            [
              counterparty.id,
              counterparty.tenantId,
              counterparty.sourceSystem,
              counterparty.sourceRecordId,
              counterparty.displayName,
              counterparty.country,
              counterparty.address,
              counterparty.providedLei,
              counterparty.status
            ]
          );
          inserted.push(result.rows[0]);
        }
        await client.query("commit");
        return inserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async insertExposures(exposures) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const inserted = [];
        for (const exposure of exposures) {
          const result = await client.query(
            `
              insert into exposure (
                id,
                tenant_id,
                source_system,
                source_record_id,
                internal_counterparty_id,
                resolved_entity_id,
                instrument_id,
                exposure_type,
                exposure_measure,
                amount,
                currency,
                as_of_date,
                evidence_id
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
              on conflict (tenant_id, source_system, source_record_id)
              do update set
                internal_counterparty_id = excluded.internal_counterparty_id,
                resolved_entity_id = excluded.resolved_entity_id,
                instrument_id = excluded.instrument_id,
                exposure_type = excluded.exposure_type,
                exposure_measure = excluded.exposure_measure,
                amount = excluded.amount,
                currency = excluded.currency,
                as_of_date = excluded.as_of_date,
                evidence_id = excluded.evidence_id
              returning *
            `,
            [
              exposure.id,
              exposure.tenantId,
              exposure.sourceSystem,
              exposure.sourceRecordId,
              exposure.counterpartyId,
              exposure.resolvedEntityId,
              exposure.instrumentId,
              exposure.exposureType,
              exposure.measure,
              exposure.amount,
              exposure.currency,
              exposure.asOfDate,
              exposure.evidenceId
            ]
          );
          inserted.push(result.rows[0]);
        }
        await client.query("commit");
        return inserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async upsertMatchCandidates(candidates) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const upserted = [];
        for (const candidate of candidates) {
          const blocked = await hasDoNotMergeAssertionInClient(client, {
            tenantId: candidate.tenantId,
            internalCounterpartyId: candidate.internalCounterpartyId,
            candidateEntityId: candidate.candidateEntityId
          });
          if (blocked) {
            continue;
          }

          const result = await client.query(
            `
              insert into entity_match_candidate (
                id,
                tenant_id,
                internal_counterparty_id,
                candidate_entity_id,
                match_method,
                score,
                explanation,
                status
              )
              values ($1, $2, $3, $4, $5, $6, $7, $8)
              on conflict (
                tenant_id,
                internal_counterparty_id,
                candidate_entity_id,
                match_method
              )
              do update set
                score = excluded.score,
                explanation = excluded.explanation,
                status = excluded.status
              returning
                id,
                tenant_id as "tenantId",
                internal_counterparty_id as "internalCounterpartyId",
                candidate_entity_id as "candidateEntityId",
                match_method as "matchMethod",
                score::float8 as score,
                explanation,
                status,
                created_at as "createdAt",
                reviewed_at as "reviewedAt"
            `,
            [
              candidate.id,
              candidate.tenantId,
              candidate.internalCounterpartyId,
              candidate.candidateEntityId,
              candidate.matchMethod,
              candidate.score,
              candidate.explanation,
              candidate.status
            ]
          );
          upserted.push(result.rows[0]);
        }
        await client.query("commit");
        return upserted;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async approveMatchCandidate(candidateId) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const candidateResult = await client.query(
          `
            update entity_match_candidate
            set status = 'APPROVED', reviewed_at = now()
            where id = $1
            returning
              id,
              tenant_id as "tenantId",
              internal_counterparty_id as "internalCounterpartyId",
              candidate_entity_id as "candidateEntityId",
              match_method as "matchMethod",
              score::float8 as score,
              explanation,
              status,
              created_at as "createdAt",
              reviewed_at as "reviewedAt"
          `,
          [candidateId]
        );
        const candidate = candidateResult.rows[0];
        if (!candidate) {
          await client.query("rollback");
          return null;
        }
        const blocked = await hasDoNotMergeAssertionInClient(client, {
          tenantId: candidate.tenantId,
          internalCounterpartyId: candidate.internalCounterpartyId,
          candidateEntityId: candidate.candidateEntityId
        });
        if (blocked) {
          await client.query("rollback");
          throw new Error("candidate_blocked_by_do_not_merge");
        }

        await client.query(
          `
            update internal_counterparty
            set status = 'MATCHED', updated_at = now()
            where id = $1
          `,
          [candidate.internalCounterpartyId]
        );
        await client.query(
          `
            update exposure
            set resolved_entity_id = $1
            where internal_counterparty_id = $2
          `,
          [candidate.candidateEntityId, candidate.internalCounterpartyId]
        );
        await appendAudit(client, {
          tenantId: candidate.tenantId,
          actorId: null,
          eventType: "MATCH_CANDIDATE_APPROVED",
          subjectType: "MATCH_CANDIDATE",
          subjectId: candidate.id,
          payload: { candidate }
        });
        await upsertOntologyClaimInClient(
          client,
          createOntologyClaim({
            id: deterministicUuid(`claim:match-approved:${candidate.id}`),
            tenantId: candidate.tenantId,
            subjectType: "INTERNAL_COUNTERPARTY",
            subjectId: candidate.internalCounterpartyId,
            predicate: OntologyPredicate.RESOLVED_TO,
            objectType: "LEGAL_ENTITY",
            objectId: candidate.candidateEntityId,
            assertionKind: OntologyClaimKind.ANALYST_CURATED,
            confidence: candidate.score,
            status: OntologyClaimStatus.ACTIVE,
            relatedResourceType: "MATCH_CANDIDATE",
            relatedResourceId: candidate.id,
            explanation: candidate.explanation ?? {},
            createdBy: null,
            reviewedBy: null
          })
        );

        await client.query("commit");
        return candidate;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async rejectMatchCandidate(candidateId) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await client.query(
        `
          update entity_match_candidate
          set status = 'REJECTED', reviewed_at = now()
          where id = $1
          returning
            id,
            tenant_id as "tenantId",
            internal_counterparty_id as "internalCounterpartyId",
            candidate_entity_id as "candidateEntityId",
            match_method as "matchMethod",
            score::float8 as score,
            explanation,
            status,
            created_at as "createdAt",
            reviewed_at as "reviewedAt"
        `,
        [candidateId]
      );
        const candidate = result.rows[0] ?? null;
        if (candidate) {
          await appendAudit(client, {
            tenantId: candidate.tenantId,
            actorId: null,
            eventType: "MATCH_CANDIDATE_REJECTED",
            subjectType: "MATCH_CANDIDATE",
            subjectId: candidate.id,
            payload: { candidate }
          });
        }
        await client.query("commit");
        return candidate;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async createDoNotMergeAssertion(input) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const payload = {
          internalCounterpartyId: input.internalCounterpartyId,
          candidateEntityId: input.candidateEntityId,
          reason: input.reason ?? null
        };
        const assertionResult = await client.query(
          `
            insert into assertion (
              id,
              tenant_id,
              subject_type,
              subject_id,
              assertion_type,
              payload,
              asserted_by,
              review_status
            )
            values ($1, $2, 'MATCH', $3, 'DO_NOT_MERGE', $4, $5, 'APPROVED')
            returning
              id,
              tenant_id as "tenantId",
              subject_type as "subjectType",
              subject_id as "subjectId",
              assertion_type as "assertionType",
              payload,
              asserted_by as "assertedBy",
              review_status as "reviewStatus",
              evidence_id as "evidenceId",
              created_at as "createdAt"
          `,
          [
            input.id ?? randomUUID(),
            input.tenantId,
            input.internalCounterpartyId,
            payload,
            input.actorId ?? null
          ]
        );
        await client.query(
          `
            update entity_match_candidate
            set status = 'REJECTED', reviewed_at = now()
            where tenant_id = $1
              and internal_counterparty_id = $2
              and candidate_entity_id = $3
              and status = 'PROPOSED'
          `,
          [input.tenantId, input.internalCounterpartyId, input.candidateEntityId]
        );
        await appendAudit(client, {
          tenantId: input.tenantId,
          actorId: input.actorId ?? null,
          eventType: "DO_NOT_MERGE_ASSERTED",
          subjectType: "MATCH",
          subjectId: input.internalCounterpartyId,
          payload
        });
        await upsertOntologyClaimInClient(
          client,
          createOntologyClaim({
            id: deterministicUuid(
              `claim:do-not-merge:${input.tenantId}:${input.internalCounterpartyId}:${input.candidateEntityId}`
            ),
            tenantId: input.tenantId,
            subjectType: "INTERNAL_COUNTERPARTY",
            subjectId: input.internalCounterpartyId,
            predicate: OntologyPredicate.DO_NOT_MERGE_WITH,
            objectType: "LEGAL_ENTITY",
            objectId: input.candidateEntityId,
            assertionKind: OntologyClaimKind.ANALYST_CURATED,
            confidence: 1,
            status: OntologyClaimStatus.ACTIVE,
            relatedResourceType: "ASSERTION",
            relatedResourceId: assertionResult.rows[0].id,
            explanation: { reason: input.reason ?? null },
            createdBy: input.actorId ?? null,
            reviewedBy: input.actorId ?? null
          })
        );
        await client.query("commit");
        return assertionResult.rows[0];
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },

    async hasDoNotMergeAssertion(tenantId, internalCounterpartyId, candidateEntityId) {
      const result = await pool.query(
        `
          select 1
          from assertion
          where tenant_id = $1
            and assertion_type = 'DO_NOT_MERGE'
            and payload->>'internalCounterpartyId' = $2
            and payload->>'candidateEntityId' = $3
          limit 1
        `,
        [tenantId, internalCounterpartyId, candidateEntityId]
      );
      return result.rowCount > 0;
    },

    async close() {
      await pool.end();
    }
  };
}

function filterItems(items, predicate) {
  return items.filter(predicate);
}

function filterCounterparty(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.statuses?.length > 0 && !filter.statuses.includes(item.status)) {
      return false;
    }
    return true;
  };
}

function filterExposure(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    return true;
  };
}

function filterCandidate(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (
      filter.internalCounterpartyId &&
      item.internalCounterpartyId !== filter.internalCounterpartyId
    ) {
      return false;
    }
    if (filter.statuses?.length > 0 && !filter.statuses.includes(item.status)) {
      return false;
    }
    return true;
  };
}

function filterScenario(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    return true;
  };
}

function filterImportJob(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.status && item.status !== filter.status) {
      return false;
    }
    if (filter.importType && item.importType !== filter.importType) {
      return false;
    }
    return true;
  };
}

function filterDataQualityFinding(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.status && item.status !== filter.status) {
      return false;
    }
    if (filter.severity && item.severity !== filter.severity) {
      return false;
    }
    if (filter.blocking !== undefined && item.blocking !== Boolean(filter.blocking)) {
      return false;
    }
    if (filter.subjectType && item.subjectType !== filter.subjectType) {
      return false;
    }
    if (filter.subjectId && item.subjectId !== filter.subjectId) {
      return false;
    }
    return true;
  };
}

function filterReportArtifact(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.reportType && item.reportType !== filter.reportType) {
      return false;
    }
    if (filter.schemaVersion && item.schemaVersion !== filter.schemaVersion) {
      return false;
    }
    return true;
  };
}

function filterCase(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.status && item.status !== filter.status) {
      return false;
    }
    if (filter.caseType && item.caseType !== filter.caseType) {
      return false;
    }
    if (filter.subjectType && item.subjectType !== filter.subjectType) {
      return false;
    }
    if (filter.subjectId && item.subjectId !== filter.subjectId) {
      return false;
    }
    if (filter.scenarioId && item.scenarioId !== filter.scenarioId) {
      return false;
    }
    return true;
  };
}

function appendCaseNote(notes, note, actorId) {
  if (!note) {
    return notes;
  }
  return [...notes, createCaseNote(note, actorId)];
}

function createCaseNote(note, actorId) {
  return {
    id: randomUUID(),
    body: note,
    actorId: actorId ?? null,
    createdAt: new Date().toISOString()
  };
}

function filterOntologyClaim(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.subjectType && item.subjectType !== filter.subjectType) {
      return false;
    }
    if (filter.subjectId && item.subjectId !== filter.subjectId) {
      return false;
    }
    if (filter.objectType && item.objectType !== filter.objectType) {
      return false;
    }
    if (filter.objectId && item.objectId !== filter.objectId) {
      return false;
    }
    if (filter.entityId && item.subjectId !== filter.entityId && item.objectId !== filter.entityId) {
      return false;
    }
    if (filter.predicate && item.predicate !== filter.predicate) {
      return false;
    }
    if (filter.status && item.status !== filter.status) {
      return false;
    }
    if (filter.relatedResourceType && item.relatedResourceType !== filter.relatedResourceType) {
      return false;
    }
    if (filter.relatedResourceId && item.relatedResourceId !== filter.relatedResourceId) {
      return false;
    }
    return true;
  };
}

function addOntologyClaimFilterConditions(filter, conditions, values) {
  if (filter.tenantId) {
    values.push(filter.tenantId);
    conditions.push(`tenant_id = $${values.length}`);
  }
  if (filter.subjectType) {
    values.push(filter.subjectType);
    conditions.push(`subject_type = $${values.length}`);
  }
  if (filter.subjectId) {
    values.push(filter.subjectId);
    conditions.push(`subject_id = $${values.length}`);
  }
  if (filter.objectType) {
    values.push(filter.objectType);
    conditions.push(`object_type = $${values.length}`);
  }
  if (filter.objectId) {
    values.push(filter.objectId);
    conditions.push(`object_id = $${values.length}`);
  }
  if (filter.entityId) {
    values.push(filter.entityId);
    conditions.push(`(subject_id = $${values.length} or object_id = $${values.length})`);
  }
  if (filter.predicate) {
    values.push(filter.predicate);
    conditions.push(`predicate = $${values.length}`);
  }
  if (filter.status) {
    values.push(filter.status);
    conditions.push(`status = $${values.length}`);
  }
  if (filter.relatedResourceType) {
    values.push(filter.relatedResourceType);
    conditions.push(`related_resource_type = $${values.length}`);
  }
  if (filter.relatedResourceId) {
    values.push(filter.relatedResourceId);
    conditions.push(`related_resource_id = $${values.length}`);
  }
}

function compareCreatedAtDesc(left, right) {
  return new Date(right.createdAt ?? 0).getTime() - new Date(left.createdAt ?? 0).getTime();
}

function compareFindingPriority(left, right) {
  const severityRank = {
    CRITICAL: 4,
    HIGH: 3,
    WARNING: 2,
    INFO: 1
  };
  return (
    (severityRank[right.severity] ?? 0) - (severityRank[left.severity] ?? 0) ||
    Number(right.blocking) - Number(left.blocking) ||
    new Date(right.observedAt ?? 0).getTime() - new Date(left.observedAt ?? 0).getTime()
  );
}

function summarizeFindingReplacement(findings) {
  return {
    total: findings.length,
    blocking: findings.filter((finding) => finding.blocking).length,
    highOrCritical: findings.filter((finding) =>
      ["HIGH", "CRITICAL"].includes(finding.severity)
    ).length
  };
}

function filterSourceRecord(filter) {
  return (item) => {
    if (filter.externalRecordId && item.externalRecordId !== filter.externalRecordId) {
      return false;
    }
    if (filter.ids?.length > 0 && !filter.ids.includes(item.id)) {
      return false;
    }
    return true;
  };
}

function filterEvidence(filter) {
  return (item) => {
    const hasIdFilter = filter.ids?.length > 0;
    const hasSourceRecordFilter = filter.sourceRecordIds?.length > 0;
    if (!hasIdFilter && !hasSourceRecordFilter) {
      return true;
    }
    return (
      (hasIdFilter && filter.ids.includes(item.id)) ||
      (hasSourceRecordFilter && filter.sourceRecordIds.includes(item.sourceRecordId))
    );
  };
}

function filterAssertion(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.subjectType && item.subjectType !== filter.subjectType) {
      return false;
    }
    if (filter.subjectId && item.subjectId !== filter.subjectId) {
      return false;
    }
    if (filter.assertionType && item.assertionType !== filter.assertionType) {
      return false;
    }
    return true;
  };
}

function filterAuditEvent(filter) {
  return (item) => {
    if (filter.tenantId && item.tenantId !== filter.tenantId) {
      return false;
    }
    if (filter.subjectType && item.subjectType !== filter.subjectType) {
      return false;
    }
    if (filter.subjectId && item.subjectId !== filter.subjectId) {
      return false;
    }
    return true;
  };
}

async function appendPostgresAuditEvent(queryable, input) {
  const previous = await queryable.query(
    `
      select event_hash as "eventHash"
      from audit_event
      where tenant_id = $1
      order by created_at desc, id desc
      limit 1
    `,
    [input.tenantId]
  );
  const event = createAuditEvent({
    tenantId: input.tenantId,
    actorId: input.actorId ?? null,
    eventType: input.eventType,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    payload: cloneJson(input.payload ?? {}),
    previousHash: previous.rows[0]?.eventHash ?? null
  });

  await queryable.query(
    `
      insert into audit_event (
        id,
        tenant_id,
        actor_id,
        event_type,
        subject_type,
        subject_id,
        payload,
        previous_hash,
        event_hash,
        created_at
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `,
    [
      event.id,
      event.tenantId,
      event.actorId,
      event.eventType,
      event.subjectType,
      event.subjectId,
      event.payload,
      event.previousHash,
      event.eventHash,
      event.createdAt
    ]
  );
  return event;
}

function createAuditEvent(input) {
  const event = {
    id: input.id ?? randomUUID(),
    tenantId: input.tenantId,
    actorId: input.actorId ?? null,
    eventType: input.eventType,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    payload: cloneJson(input.payload ?? {}),
    createdAt: input.createdAt ?? new Date().toISOString(),
    previousHash: input.previousHash ?? null
  };
  return {
    ...event,
    eventHash: auditEventHash(event)
  };
}

function appendAuditEvent(state, input) {
  const previousHash = state.auditEvents
    .filter((event) => event.tenantId === input.tenantId)
    .at(-1)?.eventHash ?? null;
  const event = createAuditEvent({ ...input, previousHash });
  state.auditEvents.push(event);
  return event;
}

function cloneAuditEvent(event) {
  return {
    ...event,
    payload: cloneJson(event.payload ?? {})
  };
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function auditEventHash(event) {
  return createHash("sha256")
    .update(stableJson({
      id: event.id,
      tenantId: event.tenantId,
      actorId: event.actorId,
      eventType: event.eventType,
      subjectType: event.subjectType,
      subjectId: event.subjectId,
      payload: event.payload,
      createdAt: event.createdAt,
      previousHash: event.previousHash
    }))
    .digest("hex");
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

function doNotMergeKey(payload) {
  return `${payload.internalCounterpartyId}:${payload.candidateEntityId}`;
}

function ontologyClaimKey(claim) {
  if (claim.relatedResourceType && claim.relatedResourceId) {
    return `${claim.relatedResourceType}:${claim.relatedResourceId}:${claim.predicate}`;
  }
  return `${claim.subjectType}:${claim.subjectId}:${claim.predicate}:${claim.objectType}:${claim.objectId}`;
}

function relationshipToOntologyClaim(relationship) {
  return createOntologyClaim({
    id: deterministicUuid(`claim:entity-relationship:${relationship.id}:${relationship.relationshipType}`),
    tenantId: null,
    subjectType: "LEGAL_ENTITY",
    subjectId: relationship.sourceEntityId,
    predicate: relationshipTypeToPredicate(relationship.relationshipType),
    objectType: "LEGAL_ENTITY",
    objectId: relationship.targetEntityId,
    assertionKind: OntologyClaimKind.OBSERVED,
    confidence: relationship.confidence,
    status: relationshipStatusToClaimStatus(relationship.status),
    validFrom: relationship.validFrom,
    validTo: relationship.validTo,
    evidenceId: relationship.evidenceId,
    relatedResourceType: "ENTITY_RELATIONSHIP",
    relatedResourceId: relationship.id,
    explanation: {
      source: relationship.source,
      relationshipType: relationship.relationshipType,
      ownershipPercentage: relationship.ownershipPercentage ?? null
    },
    createdAt: relationship.createdAt ?? new Date().toISOString()
  });
}

function rowToRelationshipOntologyClaim(row) {
  return relationshipToOntologyClaim({
    id: row.relatedResourceId,
    sourceEntityId: row.subjectId,
    targetEntityId: row.objectId,
    relationshipType: row.relationshipType,
    confidence: row.confidence,
    status: row.status,
    validFrom: row.validFrom,
    validTo: row.validTo,
    evidenceId: row.evidenceId,
    source: row.source,
    createdAt: row.createdAt
  });
}

function relationshipTypeToPredicate(relationshipType) {
  const mapping = {
    DIRECT_ACCOUNTING_PARENT: OntologyPredicate.DIRECTLY_CONSOLIDATED_BY,
    ULTIMATE_ACCOUNTING_PARENT: OntologyPredicate.ULTIMATELY_CONSOLIDATED_BY,
    INTERNATIONAL_BRANCH_OF: OntologyPredicate.INTERNATIONAL_BRANCH_OF,
    FUND_MANAGED_BY: OntologyPredicate.FUND_MANAGED_BY,
    SUB_FUND_OF: OntologyPredicate.SUB_FUND_OF,
    FEEDER_TO: OntologyPredicate.FEEDER_TO
  };
  return mapping[relationshipType] ?? relationshipType;
}

function relationshipStatusToClaimStatus(status) {
  if (status === "REJECTED") {
    return OntologyClaimStatus.REJECTED;
  }
  if (status === "SUPERSEDED") {
    return OntologyClaimStatus.SUPERSEDED;
  }
  return OntologyClaimStatus.ACTIVE;
}

function deterministicUuid(value) {
  const hash = createHash("sha256").update(value).digest("hex");
  const chars = hash.slice(0, 32).split("");
  chars[12] = "5";
  chars[16] = ((parseInt(chars[16], 16) & 0x3) | 0x8).toString(16);
  return `${chars.slice(0, 8).join("")}-${chars.slice(8, 12).join("")}-${chars
    .slice(12, 16)
    .join("")}-${chars.slice(16, 20).join("")}-${chars.slice(20, 32).join("")}`;
}

function summarizeScenarioResult(result) {
  return {
    impactedEntities: result?.impactedEntities?.length ?? 0,
    impactedExposureAmount: result?.impactedExposureAmount ?? 0,
    paths: result?.paths?.length ?? 0
  };
}

async function hasDoNotMergeAssertionInClient(client, input) {
  const result = await client.query(
    `
      select 1
      from assertion
      where tenant_id = $1
        and assertion_type = 'DO_NOT_MERGE'
        and payload->>'internalCounterpartyId' = $2
        and payload->>'candidateEntityId' = $3
      limit 1
    `,
    [input.tenantId, input.internalCounterpartyId, input.candidateEntityId]
  );
  return result.rowCount > 0;
}

async function upsertOntologyClaimInClient(client, claim) {
  await client.query(
    `
      insert into ontology_claim (
        id,
        tenant_id,
        subject_type,
        subject_id,
        predicate,
        object_type,
        object_id,
        assertion_kind,
        confidence,
        status,
        valid_from,
        valid_to,
        evidence_id,
        source_record_id,
        rule_id,
        related_resource_type,
        related_resource_id,
        explanation,
        created_by,
        reviewed_by
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
      on conflict (related_resource_type, related_resource_id, predicate)
      do update set
        tenant_id = excluded.tenant_id,
        subject_type = excluded.subject_type,
        subject_id = excluded.subject_id,
        object_type = excluded.object_type,
        object_id = excluded.object_id,
        assertion_kind = excluded.assertion_kind,
        confidence = excluded.confidence,
        status = excluded.status,
        valid_from = excluded.valid_from,
        valid_to = excluded.valid_to,
        evidence_id = excluded.evidence_id,
        source_record_id = excluded.source_record_id,
        rule_id = excluded.rule_id,
        explanation = excluded.explanation,
        reviewed_by = excluded.reviewed_by,
        updated_at = now()
    `,
    [
      claim.id,
      claim.tenantId,
      claim.subjectType,
      claim.subjectId,
      claim.predicate,
      claim.objectType,
      claim.objectId,
      claim.assertionKind,
      claim.confidence,
      claim.status,
      claim.validFrom,
      claim.validTo,
      claim.evidenceId,
      claim.sourceRecordId,
      claim.ruleId,
      claim.relatedResourceType,
      claim.relatedResourceId,
      claim.explanation,
      claim.createdBy,
      claim.reviewedBy
    ]
  );
}

export async function summarizeExposure(repository, entityId, options = {}) {
  const [relationships, exposures] = await Promise.all([
    repository.listEntityRelationships(entityId),
    repository.listExposures({ tenantId: options.tenantId })
  ]);
  const direct = exposures.filter((item) => item.resolvedEntityId === entityId);
  const directTotal = direct.reduce((sum, item) => sum + Number(item.amount), 0);
  const childEntityIds = relationships
    .filter((item) => item.targetEntityId === entityId)
    .map((item) => item.sourceEntityId);
  const indirect = exposures.filter((item) => childEntityIds.includes(item.resolvedEntityId));
  const indirectTotal = indirect.reduce((sum, item) => sum + Number(item.amount), 0);

  return {
    entityId,
    directTotal,
    indirectTotal,
    total: directTotal + indirectTotal,
    currencyNote: "Amounts are not FX-normalized yet.",
    sourceExposureIds: [...direct, ...indirect].map((item) => item.id)
  };
}

export async function aggregateExposures(repository, groupBy = "entity", options = {}) {
  const aggregationRuleVersion = "exposure-aggregation/v1";
  const fxPolicy = normalizeFxPolicy(options.fxPolicy ?? options);
  const policyId = fxPolicy.policyId ?? "raw-source-exposure-aggregation";
  const policyVersion = fxPolicy.policyVersion ?? "exposure-aggregation-policy/v1";
  const [relationships, exposures] = await Promise.all([
    groupBy === "ultimate_parent" ? allRelationshipsForAggregation(repository) : Promise.resolve([]),
    repository.listExposures({ tenantId: options.tenantId })
  ]);
  const evidence = await repository.listEvidence({
    ids: uniqueSorted(exposures.map((exposure) => exposure.evidenceId))
  });
  const sourceRecords = await repository.listSourceRecords({
    ids: uniqueSorted(evidence.map((item) => item.sourceRecordId))
  });
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const sourceRecordById = new Map(sourceRecords.map((item) => [item.id, item]));

  const rows = new Map();
  for (const exposure of exposures) {
    const groupEntityId =
      groupBy === "ultimate_parent"
        ? findUltimateParentId(relationships, exposure.resolvedEntityId) ?? exposure.resolvedEntityId
        : exposure.resolvedEntityId ?? "UNRESOLVED";
    const current =
      rows.get(groupEntityId) ??
      {
        groupEntityId,
        amount: 0,
        exposureIds: [],
        currencies: [],
        amountByCurrency: {},
        asOfDates: [],
        asOfDateRange: { min: null, max: null },
        evidenceIds: [],
        normalized: Boolean(fxPolicy.normalized),
        baseCurrency: fxPolicy.baseCurrency,
        fxPolicy,
        currencyNote: fxPolicy.policyId
          ? `Amounts use FX policy ${fxPolicy.policyId} ${fxPolicy.policyVersion ?? ""}`.trim()
          : "Amounts are raw source values and are not FX-normalized.",
        aggregationRuleVersion,
        groupBy,
        policyId,
        policyVersion,
        limitations: [
          fxPolicy.policyId
            ? "FX policy metadata is attached; verify rate coverage before using normalized totals."
            : "Amounts are summed as raw source values and are not FX-normalized.",
          "No netting, collateral, guarantees, or legally enforceable offsets are applied.",
          "Ultimate-parent grouping follows available ULTIMATE_ACCOUNTING_PARENT relationships only."
        ]
      };
    current.amount += Number(exposure.amount);
    current.exposureIds.push(exposure.id);
    current.currencies = uniqueSorted([...current.currencies, exposure.currency]);
    current.amountByCurrency[exposure.currency] =
      (current.amountByCurrency[exposure.currency] ?? 0) + Number(exposure.amount);
    current.asOfDates = uniqueSorted([...current.asOfDates, exposure.asOfDate]);
    current.asOfDateRange = dateRange(current.asOfDates);
    current.evidenceIds = uniqueSorted([...current.evidenceIds, exposure.evidenceId]);
    rows.set(groupEntityId, current);
  }

  return [...rows.values()].map((row) => ({
    ...row,
    evidenceSummary: summarizeAggregationEvidence(row.evidenceIds, evidenceById, sourceRecordById)
  }));
}

function summarizeAggregationEvidence(evidenceIds, evidenceById, sourceRecordById) {
  const found = evidenceIds.map((id) => evidenceById.get(id)).filter(Boolean);
  const sourceRecords = found
    .map((item) => sourceRecordById.get(item.sourceRecordId))
    .filter(Boolean);
  const reliabilityScores = found
    .map((item) => Number(item.reliabilityScore))
    .filter((value) => Number.isFinite(value));
  const observedAtValues = uniqueSorted([
    ...found.map((item) => item.observedAt),
    ...sourceRecords.map((item) => item.observedAt)
  ]);

  return {
    requestedEvidenceCount: evidenceIds.length,
    foundEvidenceCount: found.length,
    missingEvidenceIds: evidenceIds.filter((id) => !evidenceById.has(id)),
    sourceNames: uniqueSorted(found.map((item) => item.sourceName)),
    sourceRecordIds: uniqueSorted(sourceRecords.map((item) => item.id)),
    minReliabilityScore:
      reliabilityScores.length > 0 ? Math.min(...reliabilityScores) : null,
    averageReliabilityScore:
      reliabilityScores.length > 0
        ? reliabilityScores.reduce((sum, value) => sum + value, 0) / reliabilityScores.length
        : null,
    observedAtRange: dateRange(observedAtValues)
  };
}

function normalizeFxPolicy(input = {}) {
  const policyId = input.fxPolicyId ?? input.policyId ?? null;
  if (!policyId) {
    return {
      policyId: null,
      policyVersion: null,
      baseCurrency: null,
      rateSource: null,
      rateSetId: null,
      normalized: false
    };
  }
  return {
    policyId,
    policyVersion: input.fxPolicyVersion ?? input.policyVersion ?? "fx-policy/v1",
    baseCurrency: input.baseCurrency ?? "EUR",
    rateSource: input.rateSource ?? null,
    rateSetId: input.rateSetId ?? null,
    normalized: Boolean(input.normalized)
  };
}

async function allRelationshipsForAggregation(repository) {
  if (repository.kind === "memory") {
    const entities = await repository.listEntities();
    const relationshipSets = await Promise.all(
      entities.map((entity) => repository.listEntityRelationships(entity.id))
    );
    return uniqueRelationships(relationshipSets.flat());
  }

  const entities = await repository.listEntities();
  const relationshipSets = await Promise.all(
    entities.map((entity) => repository.listEntityRelationships(entity.id))
  );
  return uniqueRelationships(relationshipSets.flat());
}

function uniqueRelationships(relationships) {
  return [...new Map(relationships.map((item) => [item.id, item])).values()];
}

function findUltimateParentId(relationships, entityId) {
  return relationships.find(
    (item) =>
      item.sourceEntityId === entityId && item.relationshipType === "ULTIMATE_ACCOUNTING_PARENT"
  )?.targetEntityId;
}

function dateRange(values) {
  const dates = values.filter(Boolean).sort();
  return {
    min: dates[0] ?? null,
    max: dates[dates.length - 1] ?? null
  };
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort();
}
