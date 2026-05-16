import assert from "node:assert/strict";
import { createExposure } from "../packages/domain/src/index.mjs";
import {
  aggregateExposures,
  createRepository,
  createMemoryRepository,
  verifyAuditEventChain
} from "../packages/persistence/src/index.mjs";
import {
  runConservativeFuzzyNameResolution,
  runExactLeiResolution
} from "../packages/entity-resolution/src/index.mjs";
import {
  buildScenarioReport,
  runEntityShockScenario
} from "../packages/scenario/src/index.mjs";
import {
  runDataQualityChecks,
  summarizeDataQualityFindings
} from "../packages/data-quality/src/index.mjs";

const tenantId = "00000000-0000-4000-8000-000000000001";
const entityBankId = "10000000-0000-4000-8000-000000000001";
const entityParentId = "10000000-0000-4000-8000-000000000002";
const entitySupplierId = "10000000-0000-4000-8000-000000000003";
const entityUltimateId = "10000000-0000-4000-8000-000000000004";
const cpMatchedId = "20000000-0000-4000-8000-000000000001";
const cpReviewId = "20000000-0000-4000-8000-000000000002";
const cpBadLeiId = "20000000-0000-4000-8000-000000000003";

const tests = [];

test("data quality checks create auditable blockers for unresolved high-value exposure", async () => {
  const repository = createMemoryRepository(createCriticalFixtures());

  const result = await runDataQualityChecks(repository, {
    tenantId,
    highValueThreshold: 1_000_000,
    claimConfidenceThreshold: 0.8,
    observedAt: "2026-04-30T00:00:00.000Z"
  });

  const summary = summarizeDataQualityFindings(result.findings);
  const unresolvedFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/unresolved-exposure/v1"
  );
  const failedImportFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/import-failed/v1"
  );
  const invalidLeiFinding = result.findings.find(
    (finding) =>
      finding.ruleId === "dq/invalid-lei/v1" &&
      finding.subjectType === "INTERNAL_COUNTERPARTY"
  );

  assert.equal(summary.decisionReady, false);
  assert.equal(summary.blocking, 6);
  assert.equal(unresolvedFinding.blocking, true);
  assert.equal(unresolvedFinding.severity, "HIGH");
  assert.deepEqual(unresolvedFinding.relatedExposureIds, [
    "30000000-0000-4000-8000-000000000002"
  ]);
  assert.equal(failedImportFinding.blocking, true);
  assert.equal(invalidLeiFinding.blocking, true);
  assert.equal(unresolvedFinding.policyVersion, "dq-policy/v1");
  assert.equal(unresolvedFinding.ruleVersion, "data-quality-controls/v1");
});

test("data quality policy controls materiality thresholds and is attached to findings", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000050",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-050",
        counterpartyId: cpReviewId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 750_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const lowThreshold = await runDataQualityChecks(repository, {
    tenantId,
    policy: {
      policyId: "tenant-risk-policy",
      policyVersion: "tenant-risk-policy/v2",
      highValueThreshold: 500_000
    },
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  const highThreshold = await runDataQualityChecks(repository, {
    tenantId,
    policy: {
      policyId: "tenant-risk-policy",
      policyVersion: "tenant-risk-policy/v3",
      highValueThreshold: 1_000_000
    },
    observedAt: "2026-04-30T00:00:00.000Z"
  });

  const lowFinding = lowThreshold.findings.find(
    (finding) => finding.ruleId === "dq/unresolved-exposure/v1"
  );
  const highFinding = highThreshold.findings.find(
    (finding) => finding.ruleId === "dq/unresolved-exposure/v1"
  );

  assert.equal(lowFinding.blocking, true);
  assert.equal(lowFinding.policyId, "tenant-risk-policy");
  assert.equal(lowFinding.policyVersion, "tenant-risk-policy/v2");
  assert.equal(highFinding.blocking, false);
  assert.equal(highFinding.severity, "WARNING");
});

test("data quality policy supports exposure-type-specific materiality thresholds", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000051",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-051",
        counterpartyId: cpReviewId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 750_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    policy: {
      policyId: "tenant-risk-policy",
      policyVersion: "tenant-risk-policy/v4",
      highValueThreshold: 1_000_000,
      exposureTypeThresholds: {
        deposit: 500_000
      }
    },
    observedAt: "2026-04-30T00:00:00.000Z"
  });

  const unresolvedFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/unresolved-exposure/v1"
  );

  assert.equal(result.policy.exposureTypeThresholds.DEPOSIT, 500_000);
  assert.equal(unresolvedFinding.blocking, true);
  assert.equal(unresolvedFinding.payload.exposureType, "DEPOSIT");
  assert.equal(unresolvedFinding.payload.threshold, 500_000);
});

test("data quality checks flag stale sources and duplicate exposures", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    sourceRecords: [
      {
        id: "70000000-0000-4000-8000-000000000001",
        tenantId: null,
        sourceName: "GLEIF Level 1",
        sourceType: "REFERENCE_DATA",
        externalRecordId: "529900T8BM49AURSDO55",
        rawPayload: {},
        observedAt: "2026-01-01T00:00:00.000Z",
        ingestedAt: "2026-01-01T00:00:00.000Z"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000010",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-010",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 5_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000011",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-011",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 5_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    highValueThreshold: 1_000_000,
    sourceFreshnessDays: 30,
    observedAt: "2026-04-30T00:00:00.000Z"
  });

  const duplicateFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/duplicate-exposure/v1"
  );
  const staleFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/source-stale/v1"
  );

  assert.equal(duplicateFinding.blocking, true);
  assert.deepEqual(duplicateFinding.relatedExposureIds, [
    "30000000-0000-4000-8000-000000000010",
    "30000000-0000-4000-8000-000000000011"
  ]);
  assert.equal(staleFinding.severity, "WARNING");
  assert.equal(staleFinding.blocking, false);
  assert.equal(staleFinding.payload.ageDays, 119);
});

test("ultimate-parent exposure aggregation rolls child exposure to parent", async () => {
  const repository = createMemoryRepository(createCriticalFixtures());

  const rows = await aggregateExposures(repository, "ultimate_parent");
  const parentRow = rows.find((row) => row.groupEntityId === entityParentId);

  assert.equal(parentRow.amount, 25_000_000);
  assert.deepEqual(parentRow.exposureIds, ["30000000-0000-4000-8000-000000000001"]);
  assert.deepEqual(parentRow.currencies, ["EUR"]);
  assert.deepEqual(parentRow.asOfDateRange, { min: "2026-04-30", max: "2026-04-30" });
  assert.equal(parentRow.normalized, false);
  assert.equal(parentRow.aggregationRuleVersion, "exposure-aggregation/v1");
  assert.equal(parentRow.policyId, "raw-source-exposure-aggregation");
  assert.equal(parentRow.policyVersion, "exposure-aggregation-policy/v1");
  assert.equal(parentRow.evidenceSummary.requestedEvidenceCount, 1);
  assert.equal(parentRow.evidenceSummary.foundEvidenceCount, 1);
  assert.equal(parentRow.evidenceSummary.minReliabilityScore, 0.92);
});

test("exposure aggregation carries FX policy metadata when supplied", async () => {
  const repository = createMemoryRepository(createCriticalFixtures());

  const rows = await aggregateExposures(repository, "entity", {
    fxPolicyId: "ecb-spot-rates",
    fxPolicyVersion: "fx-policy/v2",
    baseCurrency: "EUR",
    rateSource: "ECB",
    rateSetId: "ECB-2026-04-30",
    normalized: false
  });
  const bankRow = rows.find((row) => row.groupEntityId === entityBankId);

  assert.equal(bankRow.policyId, "ecb-spot-rates");
  assert.equal(bankRow.policyVersion, "fx-policy/v2");
  assert.equal(bankRow.baseCurrency, "EUR");
  assert.equal(bankRow.fxPolicy.rateSource, "ECB");
  assert.equal(bankRow.fxPolicy.rateSetId, "ECB-2026-04-30");
  assert.equal(bankRow.normalized, false);
});

test("data quality checks block mixed-currency aggregation without FX policy", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000020",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-020",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 25_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000021",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-021",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityParentId,
        exposureType: "RECEIVABLE",
        measure: "OUTSTANDING",
        amount: 4_000_000,
        currency: "GBP",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    highValueThreshold: 1_000_000,
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  const mixedCurrency = result.findings.find(
    (finding) => finding.ruleId === "dq/mixed-currency-aggregation/v1"
  );
  const missingFx = result.findings.find(
    (finding) => finding.ruleId === "dq/missing-fx-policy/v1"
  );

  assert.equal(mixedCurrency.blocking, false);
  assert.equal(missingFx.blocking, true);
  assert.deepEqual(missingFx.payload.currencies, ["EUR", "GBP"]);
  assert.deepEqual(missingFx.relatedExposureIds, [
    "30000000-0000-4000-8000-000000000020",
    "30000000-0000-4000-8000-000000000021"
  ]);

  const withFxPolicy = await runDataQualityChecks(repository, {
    tenantId,
    highValueThreshold: 1_000_000,
    policy: {
      fxPolicyId: "ecb-spot-rates",
      fxPolicyVersion: "fx-policy/v2",
      fxRateSource: "ECB",
      fxRateSetId: "ECB-2026-04-30"
    },
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  assert.equal(
    withFxPolicy.findings.some((finding) => finding.ruleId === "dq/missing-fx-policy/v1"),
    false
  );
  assert.equal(withFxPolicy.policy.fxPolicyVersion, "fx-policy/v2");
});

test("data quality checks flag stale exposure as-of dates", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000030",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-030",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 500_000,
        currency: "EUR",
        asOfDate: "2026-04-01"
      })
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    exposureFreshnessDays: 7,
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  const staleExposure = result.findings.find(
    (finding) => finding.ruleId === "dq/stale-exposure-asof/v1"
  );

  assert.equal(staleExposure.blocking, false);
  assert.equal(staleExposure.payload.ageDays, 29);
  assert.deepEqual(staleExposure.relatedExposureIds, [
    "30000000-0000-4000-8000-000000000030"
  ]);
});

test("data quality checks flag inactive entities and non-issued LEI registration", async () => {
  const inactiveEntityId = "10000000-0000-4000-8000-000000000004";
  const inactiveCounterpartyId = "20000000-0000-4000-8000-000000000004";
  const repository = createMemoryRepository(createCriticalFixtures({
    entities: [
      {
        id: inactiveEntityId,
        lei: "5493001KJTIIGC8Y1R12",
        legalName: "Northstar Manufacturing Ltd",
        jurisdiction: "GB",
        entityStatus: "INACTIVE"
      }
    ],
    sourceRecords: [
      {
        id: "70000000-0000-4000-8000-000000000002",
        tenantId: null,
        sourceName: "GLEIF Level 1",
        sourceType: "REFERENCE_DATA",
        externalRecordId: "5493001KJTIIGC8Y1R12",
        rawPayload: {
          "Registration.RegistrationStatus": "LAPSED"
        },
        observedAt: "2026-04-29T00:00:00.000Z",
        ingestedAt: "2026-04-29T00:00:00.000Z"
      }
    ],
    counterparties: [
      {
        id: inactiveCounterpartyId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-004",
        displayName: "Northstar Manufacturing Ltd",
        country: "GB",
        providedLei: "5493001KJTIIGC8Y1R12",
        status: "MATCHED"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000040",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-040",
        counterpartyId: inactiveCounterpartyId,
        resolvedEntityId: inactiveEntityId,
        exposureType: "RECEIVABLE",
        measure: "OUTSTANDING",
        amount: 3_000_000,
        currency: "GBP",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    highValueThreshold: 1_000_000,
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  const inactiveFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/inactive-legal-entity/v1"
  );
  const registrationFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/lei-registration-status/v1"
  );

  assert.equal(inactiveFinding.blocking, true);
  assert.equal(registrationFinding.blocking, true);
  assert.equal(registrationFinding.payload.registrationStatus, "LAPSED");
  assert.deepEqual(registrationFinding.relatedExposureIds, [
    "30000000-0000-4000-8000-000000000040"
  ]);
});

test("data quality checks block expired relationships used for propagation", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    relationships: [
      {
        id: "40000000-0000-4000-8000-000000000099",
        sourceEntityId: entityBankId,
        targetEntityId: entityParentId,
        relationshipType: "ULTIMATE_ACCOUNTING_PARENT",
        confidence: 1,
        status: "ACTIVE",
        validFrom: "2025-01-01",
        validTo: "2026-01-01",
        evidenceId: "50000000-0000-4000-8000-000000000001",
        source: "GLEIF"
      }
    ],
    importJobs: []
  }));

  const result = await runDataQualityChecks(repository, {
    tenantId,
    observedAt: "2026-04-30T00:00:00.000Z"
  });
  const expiredFinding = result.findings.find(
    (finding) => finding.ruleId === "dq/expired-relationship/v1"
  );

  assert.equal(expiredFinding.blocking, true);
  assert.equal(expiredFinding.subjectId, "40000000-0000-4000-8000-000000000099");
  assert.deepEqual(expiredFinding.relatedEntityIds, [entityBankId, entityParentId]);
});

test("exact LEI approval resolves exposure and records ontology claim", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    counterparties: [
      {
        id: cpMatchedId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-001",
        displayName: "Example Bank AG",
        country: "DE",
        providedLei: "529900T8BM49AURSDO55",
        status: "REVIEW_REQUIRED"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000004",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-004",
        counterpartyId: cpMatchedId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 10_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runExactLeiResolution(repository, { tenantId });
  const candidates = await repository.listMatchCandidates({ tenantId });
  await repository.approveMatchCandidate(candidates[0].id, { actorId: null });
  const exposures = await repository.listExposures();
  const claims = await repository.listOntologyClaims({
    relatedResourceType: "MATCH_CANDIDATE",
    relatedResourceId: candidates[0].id
  });

  assert.equal(result.candidatesCreated, 1);
  assert.equal(candidates[0].explanation.explanationVersion, "match-explanation/v1");
  assert.equal(candidates[0].explanation.signals.find((signal) => signal.field === "LEI").result, "MATCH");
  assert.equal(candidates[0].explanation.decisionControls.some((control) => control.includes("RESOLVED_TO")), true);
  assert.equal(exposures[0].resolvedEntityId, entityBankId);
  assert.equal(claims[0].predicate, "RESOLVED_TO");
  assert.equal(claims[0].confidence, 1);
  assert.equal(claims[0].explanation.explanationVersion, "match-explanation/v1");
});

test("fuzzy matching stays conservative across jurisdiction mismatch", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    counterparties: [
      {
        id: cpReviewId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-002",
        displayName: "Example Bank AG",
        country: "GB",
        providedLei: null,
        status: "REVIEW_REQUIRED"
      }
    ],
    exposures: [],
    importJobs: []
  }));

  const result = await runConservativeFuzzyNameResolution(repository, {
    tenantId,
    minimumScore: 0.9
  });

  assert.equal(result.candidatesCreated, 0);
  assert.equal(result.skipped[0].reason, "no_candidate_above_threshold");
});

test("fuzzy matching explains score, jurisdiction, and human controls", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    counterparties: [
      {
        id: cpReviewId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-002",
        displayName: "Example Bank",
        country: "DE",
        providedLei: null,
        status: "REVIEW_REQUIRED"
      }
    ],
    exposures: [],
    importJobs: []
  }));

  const result = await runConservativeFuzzyNameResolution(repository, {
    tenantId,
    minimumScore: 0.9
  });
  const candidates = await repository.listMatchCandidates({ tenantId });
  const explanation = candidates[0].explanation;

  assert.equal(result.candidatesCreated, 1);
  assert.equal(explanation.explanationVersion, "match-explanation/v1");
  assert.equal(explanation.signals.find((signal) => signal.field === "NORMALIZED_NAME").result, "MATCH");
  assert.equal(explanation.signals.find((signal) => signal.field === "JURISDICTION").result, "MATCH");
  assert.equal(explanation.missingAttributes.includes("counterparty.providedLei"), true);
  assert.equal(explanation.decisionControls.some((control) => control.includes("human approval")), true);
});

test("production repository refuses local JSON fallback", async () => {
  await assert.rejects(
    () => createRepository({ nodeEnv: "production" }),
    /DATABASE_URL is required/
  );
  await assert.rejects(
    () => createRepository({ requireDatabase: true }),
    /DATABASE_URL is required/
  );
});

test("audit events are append-only and hash chained", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({ importJobs: [] }));

  const createdCase = await repository.createCase({
    tenantId,
    caseType: "GENERAL_REVIEW",
    title: "Audit integrity review",
    createdBy: "analyst-1"
  });
  await repository.updateCase(createdCase.id, {
    status: "IN_REVIEW",
    actorId: "analyst-1",
    note: "Audit chain should record this update."
  });

  const auditEvents = await repository.listAuditEvents({
    tenantId,
    subjectType: "CASE",
    subjectId: createdCase.id
  });

  assert.equal(auditEvents.length, 2);
  assert.equal(auditEvents[0].previousHash, null);
  assert.match(auditEvents[0].eventHash, /^[a-f0-9]{64}$/);
  assert.equal(auditEvents[1].previousHash, auditEvents[0].eventHash);

  auditEvents[0].payload.title = "tampered outside repository";
  const reread = await repository.listAuditEvents({
    tenantId,
    subjectType: "CASE",
    subjectId: createdCase.id
  });
  assert.equal(reread[0].payload.title, "Audit integrity review");

  const verification = verifyAuditEventChain(reread);
  assert.equal(verification.verified, true);
  assert.equal(verification.totalEvents, 2);
  assert.equal(verification.verifiedEvents, 2);
});

test("audit chain verification detects tampered payloads", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({ importJobs: [] }));

  const createdCase = await repository.createCase({
    tenantId,
    caseType: "GENERAL_REVIEW",
    title: "Tamper detection review",
    createdBy: "analyst-1"
  });
  await repository.updateCase(createdCase.id, {
    status: "IN_REVIEW",
    actorId: "analyst-1",
    note: "Create second event."
  });

  const auditEvents = await repository.listAuditEvents({ tenantId });
  auditEvents[0].payload.title = "Changed after hashing";
  const verification = verifyAuditEventChain(auditEvents);

  assert.equal(verification.verified, false);
  assert.equal(verification.failures.some((failure) => failure.code === "hash_mismatch"), true);
});

test("entity shock scenario propagates over multi-hop ownership with evidence", async () => {
  const repository = createMemoryRepository(createCriticalFixtures({
    entities: [
      {
        id: entityBankId,
        lei: "529900T8BM49AURSDO55",
        legalName: "Example Bank AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      },
      {
        id: entityParentId,
        lei: "213800D1EI4B9WTWWD28",
        legalName: "Example Bank Holding AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      },
      {
        id: entityUltimateId,
        lei: "5493001KJTIIGC8Y1R12",
        legalName: "Northstar Manufacturing Ltd",
        jurisdiction: "GB",
        entityStatus: "ACTIVE"
      }
    ],
    relationships: [
      {
        id: "40000000-0000-4000-8000-000000000101",
        sourceEntityId: entityBankId,
        targetEntityId: entityParentId,
        relationshipType: "DIRECT_ACCOUNTING_PARENT",
        confidence: 0.96,
        status: "ACTIVE",
        evidenceId: "50000000-0000-4000-8000-000000000101",
        source: "GLEIF"
      },
      {
        id: "40000000-0000-4000-8000-000000000102",
        sourceEntityId: entityParentId,
        targetEntityId: entityUltimateId,
        relationshipType: "DIRECT_ACCOUNTING_PARENT",
        confidence: 0.95,
        status: "ACTIVE",
        evidenceId: "50000000-0000-4000-8000-000000000102",
        source: "GLEIF"
      }
    ],
    evidence: [
      {
        id: "50000000-0000-4000-8000-000000000101",
        sourceRecordId: null,
        sourceName: "GLEIF Level 2 Relationship Record",
        reliabilityScore: 0.96,
        observedAt: "2026-04-30T00:00:00.000Z"
      },
      {
        id: "50000000-0000-4000-8000-000000000102",
        sourceRecordId: null,
        sourceName: "GLEIF Level 2 Relationship Record",
        reliabilityScore: 0.95,
        observedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000101",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-101",
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 10_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000102",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-102",
        resolvedEntityId: entityUltimateId,
        exposureType: "RECEIVABLE",
        measure: "OUTSTANDING",
        amount: 2_000_000,
        currency: "GBP",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: []
  }));

  const result = await runEntityShockScenario(repository, {
    name: "Multi-hop ownership shock",
    shockType: "ENTITY",
    parameters: {
      startEntityIds: [entityBankId],
      relationshipTypes: ["DIRECT_ACCOUNTING_PARENT"],
      direction: "OUTBOUND",
      maxDepth: 2,
      confidenceThreshold: 0.9
    }
  });
  const report = await buildScenarioReport(repository, result);

  assert.equal(result.ruleVersion, "scenario-rules/v1");
  assert.equal(result.impactedEntities.length, 3);
  assert.equal(result.paths.length, 2);
  assert.equal(result.paths.find((path) => path.toEntityId === entityUltimateId).depth, 2);
  assert.equal(result.impactedExposureAmount, 12_000_000);
  assert.deepEqual(result.impactedExposureIds, [
    "30000000-0000-4000-8000-000000000101",
    "30000000-0000-4000-8000-000000000102"
  ]);
  assert.equal(report.ruleVersion, "scenario-rules/v1");
  assert.equal(result.policyId, "scenario-policy/default");
  assert.equal(result.policyVersion, "scenario-policy/v1");
  assert.equal(report.reportVersion, "scenario-report/v1");
  assert.equal(report.policyVersion, "scenario-policy/v1");
  assert.equal(report.evidenceSummary.requestedCount, 2);
  assert.equal(report.evidenceSummary.foundCount, 2);
  assert.equal(report.paths.find((path) => path.depth === 2).steps.length, 2);
  assert.equal(report.decisionContext.questionAnswered.includes("selected entity shock"), true);
  assert.equal(report.decisionContext.traversalBasis.direction, "OUTBOUND");
  assert.equal(report.decisionContext.exposureBasis.exposureCount, 2);
  assert.equal(report.decisionContext.exposureBasis.amountTreatment, "mixed_currency_not_normalized");
  assert.equal(report.pathNarratives.length, 2);
  assert.equal(report.pathNarratives.find((path) => path.depth === 2).stepCount, 2);
  assert.equal(report.pathNarratives.every((path) => path.evidenceStatus === "FOUND"), true);
});

function createCriticalFixtures(overrides = {}) {
  return {
    tenants: [{ id: tenantId, name: "Default Tenant" }],
    entities: [
      {
        id: entityBankId,
        lei: "529900T8BM49AURSDO55",
        legalName: "Example Bank AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      },
      {
        id: entityParentId,
        lei: "213800D1EI4B9WTWWD28",
        legalName: "Example Bank Holding AG",
        jurisdiction: "DE",
        entityStatus: "ACTIVE"
      },
      {
        id: entitySupplierId,
        lei: "5493001KJTIIGC8Y1R12",
        legalName: "Northstar Manufacturing Ltd",
        jurisdiction: "GB",
        entityStatus: "ACTIVE"
      }
    ],
    relationships: [
      {
        id: "40000000-0000-4000-8000-000000000001",
        sourceEntityId: entityBankId,
        targetEntityId: entityParentId,
        relationshipType: "ULTIMATE_ACCOUNTING_PARENT",
        confidence: 1,
        status: "ACTIVE",
        evidenceId: "50000000-0000-4000-8000-000000000001",
        source: "GLEIF"
      }
    ],
    evidence: [
      {
        id: "50000000-0000-4000-8000-000000000001",
        sourceRecordId: null,
        sourceName: "GLEIF",
        reliabilityScore: 0.95,
        observedAt: "2026-04-30T00:00:00.000Z"
      },
      {
        id: "50000000-0000-4000-8000-000000000002",
        sourceRecordId: "70000000-0000-4000-8000-000000000001",
        sourceName: "Treasury exposure extract",
        reliabilityScore: 0.92,
        observedAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    sourceRecords: [
      {
        id: "70000000-0000-4000-8000-000000000001",
        tenantId,
        sourceName: "Treasury exposure extract",
        sourceType: "CLIENT_EXPOSURE",
        externalRecordId: "EXP-001",
        rawPayload: {},
        observedAt: "2026-04-30T00:00:00.000Z",
        ingestedAt: "2026-04-30T00:00:00.000Z",
        payloadHash: "hash-exp-001"
      }
    ],
    counterparties: [
      {
        id: cpMatchedId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-001",
        displayName: "Example Bank AG",
        country: "DE",
        providedLei: "529900T8BM49AURSDO55",
        status: "MATCHED"
      },
      {
        id: cpReviewId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-002",
        displayName: "Example Bank Frankfurt Branch",
        country: "DE",
        providedLei: null,
        status: "REVIEW_REQUIRED"
      },
      {
        id: cpBadLeiId,
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "CP-003",
        displayName: "Unknown Counterparty Ltd",
        country: "GB",
        providedLei: "00000000000000000000",
        status: "REVIEW_REQUIRED"
      }
    ],
    exposures: [
      createExposure({
        id: "30000000-0000-4000-8000-000000000001",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-001",
        counterpartyId: cpMatchedId,
        resolvedEntityId: entityBankId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 25_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30",
        evidenceId: "50000000-0000-4000-8000-000000000002"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000002",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-002",
        counterpartyId: cpReviewId,
        exposureType: "DEPOSIT",
        measure: "OUTSTANDING",
        amount: 6_000_000,
        currency: "EUR",
        asOfDate: "2026-04-30"
      }),
      createExposure({
        id: "30000000-0000-4000-8000-000000000003",
        tenantId,
        sourceSystem: "treasury",
        sourceRecordId: "EXP-003",
        counterpartyId: cpBadLeiId,
        exposureType: "RECEIVABLE",
        measure: "OUTSTANDING",
        amount: 2_000_000,
        currency: "GBP",
        asOfDate: "2026-04-30"
      })
    ],
    importJobs: [
      {
        id: "60000000-0000-4000-8000-000000000001",
        tenantId,
        importType: "CLIENT_COUNTERPARTY_EXPOSURE_CSV",
        sourceName: "client-upload",
        status: "FAILED",
        summary: { errorCount: 1 },
        errors: [{ row: 2, message: "Amount must be numeric" }],
        createdAt: "2026-04-30T00:00:00.000Z"
      }
    ],
    ...overrides
  };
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
