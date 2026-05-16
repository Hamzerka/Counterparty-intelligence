import { createHash } from "node:crypto";

export const DataQualitySeverity = Object.freeze({
  INFO: "INFO",
  WARNING: "WARNING",
  HIGH: "HIGH",
  CRITICAL: "CRITICAL"
});

export const DataQualityStatus = Object.freeze({
  OPEN: "OPEN",
  ACKNOWLEDGED: "ACKNOWLEDGED",
  RESOLVED: "RESOLVED"
});

export const DEFAULT_DATA_QUALITY_POLICY = Object.freeze({
  policyId: "default-risk-controls",
  policyVersion: "dq-policy/v1",
  highValueThreshold: 1_000_000,
  exposureTypeThresholds: Object.freeze({}),
  claimConfidenceThreshold: 0.8,
  sourceFreshnessDays: 90,
  exposureFreshnessDays: 7,
  fxPolicyId: null,
  fxPolicyVersion: null,
  fxRateSource: null,
  fxRateSetId: null
});

const RULES = Object.freeze({
  UNRESOLVED_EXPOSURE: "dq/unresolved-exposure/v1",
  COUNTERPARTY_REVIEW_REQUIRED: "dq/counterparty-review-required/v1",
  PROVIDED_LEI_NOT_FOUND: "dq/provided-lei-not-found/v1",
  INVALID_LEI: "dq/invalid-lei/v1",
  LOW_CONFIDENCE_CLAIM: "dq/low-confidence-claim/v1",
  IMPORT_FAILED: "dq/import-failed/v1",
  MISSING_EVIDENCE_CLAIM: "dq/missing-evidence-claim/v1",
  SOURCE_STALE: "dq/source-stale/v1",
  DUPLICATE_EXPOSURE: "dq/duplicate-exposure/v1",
  STALE_EXPOSURE_AS_OF: "dq/stale-exposure-asof/v1",
  MIXED_CURRENCY_AGGREGATION: "dq/mixed-currency-aggregation/v1",
  MISSING_FX_POLICY: "dq/missing-fx-policy/v1",
  LEI_REGISTRATION_STATUS: "dq/lei-registration-status/v1",
  INACTIVE_LEGAL_ENTITY: "dq/inactive-legal-entity/v1",
  EXPIRED_RELATIONSHIP: "dq/expired-relationship/v1"
});

export async function runDataQualityChecks(repository, options = {}) {
  const tenantId = options.tenantId ?? null;
  const policy = resolveDataQualityPolicy(options);
  const highValueThreshold = policy.highValueThreshold;
  const exposureTypeThresholds = policy.exposureTypeThresholds;
  const claimConfidenceThreshold = policy.claimConfidenceThreshold;
  const sourceFreshnessDays = policy.sourceFreshnessDays;
  const exposureFreshnessDays = policy.exposureFreshnessDays;
  const fxPolicyId = policy.fxPolicyId;
  const fxPolicyVersion = policy.fxPolicyVersion;
  const fxRateSource = policy.fxRateSource;
  const fxRateSetId = policy.fxRateSetId;
  const observedAt = options.observedAt ?? new Date().toISOString();

  const [
    entities,
    exposures,
    counterparties,
    claims,
    importJobs,
    sourceRecords
  ] = await Promise.all([
    repository.listEntities(),
    repository.listExposures(),
    repository.listInternalCounterparties(tenantId ? { tenantId } : {}),
    repository.listOntologyClaims(tenantId ? { tenantId } : {}),
    repository.listImportJobs(tenantId ? { tenantId } : {}),
    repository.listSourceRecords({})
  ]);

  const entitiesByLei = new Map(
    entities
      .filter((entity) => entity.lei)
      .map((entity) => [normalizeLei(entity.lei), entity])
  );
  const relationshipSets = await Promise.all(
    entities.map((entity) => repository.listEntityRelationships(entity.id))
  );
  const relationships = uniqueById(relationshipSets.flat());
  const exposuresByCounterpartyId = groupBy(exposures, (exposure) => exposure.counterpartyId);
  const exposuresByEntityId = groupBy(exposures, (exposure) => exposure.resolvedEntityId);
  const ultimateParentGroups = buildUltimateParentExposureGroups(exposures, relationships);

  const findings = [
    ...findUnresolvedExposures(exposures, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findStaleExposureAsOf(exposures, { tenantId, exposureFreshnessDays, observedAt }),
    ...findCounterpartiesNeedingReview(counterparties, { tenantId, observedAt }),
    ...findProvidedLeiNotFound(counterparties, exposuresByCounterpartyId, entitiesByLei, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findInvalidLeiValues(entities, counterparties, exposuresByCounterpartyId, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findProblematicLeiRegistrationStatuses(sourceRecords, entitiesByLei, exposuresByEntityId, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findInactiveLegalEntities(entities, exposuresByEntityId, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findExpiredRelationships(relationships, { tenantId, observedAt }),
    ...findMixedCurrencyAggregations(ultimateParentGroups, {
      tenantId,
      highValueThreshold,
      observedAt
    }),
    ...findMissingFxPolicy(ultimateParentGroups, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      fxPolicyId,
      fxPolicyVersion,
      fxRateSource,
      fxRateSetId,
      observedAt
    }),
    ...findDuplicateExposures(exposures, {
      tenantId,
      highValueThreshold,
      exposureTypeThresholds,
      observedAt
    }),
    ...findStaleSourceRecords(sourceRecords, { tenantId, sourceFreshnessDays, observedAt }),
    ...findLowConfidenceClaims(claims, { tenantId, claimConfidenceThreshold, observedAt }),
    ...findFailedImports(importJobs, { tenantId, observedAt }),
    ...findClaimsMissingEvidence(claims, { tenantId, observedAt })
  ]
    .map((finding) => ({
      ...finding,
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      ruleVersion: "data-quality-controls/v1"
    }))
    .sort(compareFindings);

  return {
    summary: summarizeDataQualityFindings(findings),
    findings,
    ruleVersion: "data-quality-controls/v1",
    policy,
    observedAt
  };
}

export function resolveDataQualityPolicy(options = {}) {
  const input = options.policy ?? {};
  return {
    policyId: input.policyId ?? options.policyId ?? DEFAULT_DATA_QUALITY_POLICY.policyId,
    policyVersion:
      input.policyVersion ?? options.policyVersion ?? DEFAULT_DATA_QUALITY_POLICY.policyVersion,
    highValueThreshold: Number(
      input.highValueThreshold ??
        options.highValueThreshold ??
        DEFAULT_DATA_QUALITY_POLICY.highValueThreshold
    ),
    exposureTypeThresholds: normalizeExposureTypeThresholds(
      input.exposureTypeThresholds ??
        options.exposureTypeThresholds ??
        DEFAULT_DATA_QUALITY_POLICY.exposureTypeThresholds
    ),
    claimConfidenceThreshold: Number(
      input.claimConfidenceThreshold ??
        options.claimConfidenceThreshold ??
        DEFAULT_DATA_QUALITY_POLICY.claimConfidenceThreshold
    ),
    sourceFreshnessDays: Number(
      input.sourceFreshnessDays ??
        options.sourceFreshnessDays ??
        DEFAULT_DATA_QUALITY_POLICY.sourceFreshnessDays
    ),
    exposureFreshnessDays: Number(
      input.exposureFreshnessDays ??
        options.exposureFreshnessDays ??
        DEFAULT_DATA_QUALITY_POLICY.exposureFreshnessDays
    ),
    fxPolicyId: input.fxPolicyId ?? options.fxPolicyId ?? DEFAULT_DATA_QUALITY_POLICY.fxPolicyId,
    fxPolicyVersion:
      input.fxPolicyVersion ??
      options.fxPolicyVersion ??
      DEFAULT_DATA_QUALITY_POLICY.fxPolicyVersion,
    fxRateSource:
      input.fxRateSource ?? options.fxRateSource ?? DEFAULT_DATA_QUALITY_POLICY.fxRateSource,
    fxRateSetId:
      input.fxRateSetId ?? options.fxRateSetId ?? DEFAULT_DATA_QUALITY_POLICY.fxRateSetId
  };
}

export function summarizeDataQualityFindings(findings) {
  const summary = {
    total: findings.length,
    blocking: 0,
    critical: 0,
    high: 0,
    warning: 0,
    info: 0
  };
  for (const finding of findings) {
    if (finding.blocking) {
      summary.blocking += 1;
    }
    if (finding.severity === DataQualitySeverity.CRITICAL) {
      summary.critical += 1;
    } else if (finding.severity === DataQualitySeverity.HIGH) {
      summary.high += 1;
    } else if (finding.severity === DataQualitySeverity.WARNING) {
      summary.warning += 1;
    } else {
      summary.info += 1;
    }
  }
  summary.decisionReady = summary.blocking === 0 && summary.critical === 0;
  return summary;
}

export function selectFindingsForCase(findings, investigationCase) {
  const exposureIds = new Set(investigationCase.exposureIds ?? []);
  const claimIds = new Set(investigationCase.claimIds ?? []);
  return findings.filter((finding) => {
    if (investigationCase.subjectId && finding.subjectId === investigationCase.subjectId) {
      return true;
    }
    if ((finding.relatedExposureIds ?? []).some((id) => exposureIds.has(id))) {
      return true;
    }
    if ((finding.relatedClaimIds ?? []).some((id) => claimIds.has(id))) {
      return true;
    }
    if (investigationCase.scenarioId && finding.subjectId === investigationCase.scenarioId) {
      return true;
    }
    return false;
  });
}

export function selectFindingsForScenarioReport(findings, scenarioReport) {
  const exposureIds = new Set(
    (scenarioReport?.exposureDetails ?? []).map((exposure) => exposure.id)
  );
  const claimIds = new Set(
    (scenarioReport?.paths ?? [])
      .map((path) => path.claim?.id)
      .filter(Boolean)
  );
  return findings.filter((finding) => {
    if ((finding.relatedExposureIds ?? []).some((id) => exposureIds.has(id))) {
      return true;
    }
    return (finding.relatedClaimIds ?? []).some((id) => claimIds.has(id));
  });
}

function findUnresolvedExposures(exposures, context) {
  return exposures
    .filter((exposure) => exposureMatchesTenant(exposure, context.tenantId))
    .filter((exposure) => !exposure.resolvedEntityId)
    .map((exposure) => {
      const amount = Number(exposure.amount ?? 0);
      const threshold = thresholdForExposure(exposure, context);
      const highValue = amount >= threshold;
      return createFinding({
        tenantId: exposure.tenantId ?? context.tenantId,
        ruleId: RULES.UNRESOLVED_EXPOSURE,
        findingType: "EXPOSURE_ATTRIBUTION",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "EXPOSURE",
        subjectId: exposure.id,
        title: highValue ? "High-value exposure is unresolved" : "Exposure is unresolved",
        message:
          "This exposure has no resolved legal entity. Aggregation and shock analysis cannot reliably attribute it.",
        relatedExposureIds: [exposure.id],
        observedAt: context.observedAt,
        payload: {
          amount,
          currency: exposure.currency ?? null,
          exposureType: exposure.exposureType ?? null,
          threshold,
          sourceSystem: exposure.sourceSystem ?? null,
          sourceRecordId: exposure.sourceRecordId ?? null
        }
      });
    });
}

function findStaleExposureAsOf(exposures, context) {
  const now = new Date(context.observedAt);
  return exposures
    .filter((exposure) => exposureMatchesTenant(exposure, context.tenantId))
    .map((exposure) => ({
      exposure,
      ageDays: ageInDays(exposure.asOfDate, now)
    }))
    .filter((item) => item.ageDays !== null && item.ageDays > context.exposureFreshnessDays)
    .map(({ exposure, ageDays }) =>
      createFinding({
        tenantId: exposure.tenantId ?? context.tenantId,
        ruleId: RULES.STALE_EXPOSURE_AS_OF,
        findingType: "EXPOSURE_FRESHNESS",
        severity: DataQualitySeverity.WARNING,
        blocking: false,
        subjectType: "EXPOSURE",
        subjectId: exposure.id,
        title: "Exposure as-of date is stale",
        message:
          "The exposure record is older than the configured freshness threshold. Review current position data before relying on aggregation or scenario results.",
        relatedExposureIds: [exposure.id],
        observedAt: context.observedAt,
        payload: {
          asOfDate: exposure.asOfDate,
          ageDays,
          thresholdDays: context.exposureFreshnessDays,
          amount: Number(exposure.amount ?? 0),
          currency: exposure.currency ?? null
        }
      })
    );
}

function findCounterpartiesNeedingReview(counterparties, context) {
  return counterparties
    .filter((counterparty) => counterpartyMatchesTenant(counterparty, context.tenantId))
    .filter((counterparty) => counterparty.status === "REVIEW_REQUIRED")
    .map((counterparty) =>
      createFinding({
        tenantId: counterparty.tenantId ?? context.tenantId,
        ruleId: RULES.COUNTERPARTY_REVIEW_REQUIRED,
        findingType: "ENTITY_RESOLUTION_REVIEW",
        severity: DataQualitySeverity.WARNING,
        blocking: false,
        subjectType: "INTERNAL_COUNTERPARTY",
        subjectId: counterparty.id,
        title: "Counterparty requires resolution review",
        message:
          "The internal counterparty is not matched to a legal entity. Exposure attribution may be incomplete.",
        observedAt: context.observedAt,
        payload: {
          displayName: counterparty.displayName,
          country: counterparty.country ?? null,
          providedLei: counterparty.providedLei ?? null
        }
      })
    );
}

function findProvidedLeiNotFound(counterparties, exposuresByCounterpartyId, entitiesByLei, context) {
  return counterparties
    .filter((counterparty) => counterpartyMatchesTenant(counterparty, context.tenantId))
    .filter((counterparty) => counterparty.providedLei && !entitiesByLei.has(normalizeLei(counterparty.providedLei)))
    .map((counterparty) => {
      const relatedExposures = exposuresByCounterpartyId.get(counterparty.id) ?? [];
      const highValue = relatedExposures.some((exposure) => isHighValueExposure(exposure, context));
      return createFinding({
        tenantId: counterparty.tenantId ?? context.tenantId,
        ruleId: RULES.PROVIDED_LEI_NOT_FOUND,
        findingType: "REFERENCE_IDENTIFIER",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "INTERNAL_COUNTERPARTY",
        subjectId: counterparty.id,
        title: "Provided LEI was not found in reference entities",
        message:
          "The source system provided an LEI that is not loaded in the reference entity set. Confirm the LEI, source freshness, and ingestion completeness.",
        relatedExposureIds: relatedExposures.map((exposure) => exposure.id),
        observedAt: context.observedAt,
        payload: {
          displayName: counterparty.displayName,
          providedLei: counterparty.providedLei,
          exposureAmount: relatedExposures.reduce(
            (sum, exposure) => sum + Number(exposure.amount ?? 0),
            0
          ),
          materialityThresholds: summarizeMaterialityThresholds(relatedExposures, context)
        }
      });
    });
}

function findInvalidLeiValues(entities, counterparties, exposuresByCounterpartyId, context) {
  const entityFindings = entities
    .filter((entity) => entity.lei)
    .filter((entity) => !isValidLei(entity.lei))
    .map((entity) =>
      createFinding({
        tenantId: null,
        ruleId: RULES.INVALID_LEI,
        findingType: "REFERENCE_IDENTIFIER",
        severity: DataQualitySeverity.HIGH,
        blocking: true,
        subjectType: "LEGAL_ENTITY",
        subjectId: entity.id,
        title: "Reference entity has invalid LEI",
        message:
          "The legal entity has an LEI that fails ISO 17442 format or checksum validation. Reference data should be corrected before relying on this identifier.",
        relatedEntityIds: [entity.id],
        observedAt: context.observedAt,
        payload: {
          lei: entity.lei,
          legalName: entity.legalName ?? null
        }
      })
    );

  const counterpartyFindings = counterparties
    .filter((counterparty) => counterpartyMatchesTenant(counterparty, context.tenantId))
    .filter((counterparty) => counterparty.providedLei)
    .filter((counterparty) => !isValidLei(counterparty.providedLei))
    .map((counterparty) => {
      const relatedExposures = exposuresByCounterpartyId.get(counterparty.id) ?? [];
      const highValue = relatedExposures.some((exposure) => isHighValueExposure(exposure, context));
      return createFinding({
        tenantId: counterparty.tenantId ?? context.tenantId,
        ruleId: RULES.INVALID_LEI,
        findingType: "REFERENCE_IDENTIFIER",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "INTERNAL_COUNTERPARTY",
        subjectId: counterparty.id,
        title: "Counterparty provided invalid LEI",
        message:
          "The source-provided LEI fails ISO 17442 format or checksum validation. Do not use it for automatic exposure attribution.",
        relatedExposureIds: relatedExposures.map((exposure) => exposure.id),
        observedAt: context.observedAt,
        payload: {
          providedLei: counterparty.providedLei,
          displayName: counterparty.displayName ?? null,
          exposureAmount: relatedExposures.reduce(
            (sum, exposure) => sum + Number(exposure.amount ?? 0),
            0
          ),
          materialityThresholds: summarizeMaterialityThresholds(relatedExposures, context)
        }
      });
    });

  return [...entityFindings, ...counterpartyFindings];
}

function findProblematicLeiRegistrationStatuses(sourceRecords, entitiesByLei, exposuresByEntityId, context) {
  return sourceRecords
    .filter((record) => !context.tenantId || !record.tenantId || record.tenantId === context.tenantId)
    .filter((record) => normalizeSourceName(record.sourceName).includes("gleif level 1"))
    .map((record) => ({
      record,
      lei: normalizeLei(record.externalRecordId),
      registrationStatus: extractRegistrationStatus(record.rawPayload)
    }))
    .filter((item) => item.lei && item.registrationStatus && item.registrationStatus !== "ISSUED")
    .map(({ record, lei, registrationStatus }) => {
      const entity = entitiesByLei.get(lei);
      const relatedExposures = entity ? exposuresByEntityId.get(entity.id) ?? [] : [];
      const highValue = relatedExposures.some(
        (exposure) =>
          exposureMatchesTenant(exposure, context.tenantId) &&
          isHighValueExposure(exposure, context)
      );
      return createFinding({
        tenantId: record.tenantId ?? context.tenantId,
        ruleId: RULES.LEI_REGISTRATION_STATUS,
        findingType: "REFERENCE_IDENTIFIER",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: entity ? "LEGAL_ENTITY" : "SOURCE_RECORD",
        subjectId: entity?.id ?? record.id,
        title: "LEI registration status is not issued",
        message:
          "The latest loaded GLEIF Level 1 record does not show an ISSUED LEI registration status. Confirm identifier validity before relying on this entity.",
        relatedEntityIds: entity ? [entity.id] : [],
        relatedExposureIds: relatedExposures.map((exposure) => exposure.id),
        observedAt: context.observedAt,
        payload: {
          lei,
          registrationStatus,
          sourceRecordId: record.id,
          externalRecordId: record.externalRecordId ?? null,
          exposureAmount: relatedExposures.reduce(
            (sum, exposure) => sum + Number(exposure.amount ?? 0),
            0
          ),
          materialityThresholds: summarizeMaterialityThresholds(relatedExposures, context)
        }
      });
    });
}

function findInactiveLegalEntities(entities, exposuresByEntityId, context) {
  return entities
    .filter((entity) => entity.entityStatus && entity.entityStatus !== "ACTIVE")
    .map((entity) => {
      const relatedExposures = (exposuresByEntityId.get(entity.id) ?? []).filter((exposure) =>
        exposureMatchesTenant(exposure, context.tenantId)
      );
      const highValue = relatedExposures.some((exposure) => isHighValueExposure(exposure, context));
      return createFinding({
        tenantId: context.tenantId,
        ruleId: RULES.INACTIVE_LEGAL_ENTITY,
        findingType: "REFERENCE_ENTITY_STATUS",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "LEGAL_ENTITY",
        subjectId: entity.id,
        title: "Legal entity is not active",
        message:
          "The legal entity status is not ACTIVE. Review entity lifecycle status before relying on exposure attribution or propagation paths.",
        relatedEntityIds: [entity.id],
        relatedExposureIds: relatedExposures.map((exposure) => exposure.id),
        observedAt: context.observedAt,
        payload: {
          lei: entity.lei ?? null,
          legalName: entity.legalName,
          entityStatus: entity.entityStatus,
          exposureAmount: relatedExposures.reduce(
            (sum, exposure) => sum + Number(exposure.amount ?? 0),
            0
          ),
          materialityThresholds: summarizeMaterialityThresholds(relatedExposures, context)
        }
      });
    });
}

function findExpiredRelationships(relationships, context) {
  const now = new Date(context.observedAt);
  return relationships
    .filter((relationship) => relationship.validTo)
    .filter((relationship) => {
      const validTo = new Date(relationship.validTo);
      return !Number.isNaN(validTo.getTime()) && validTo.getTime() < now.getTime();
    })
    .map((relationship) =>
      createFinding({
        tenantId: context.tenantId,
        ruleId: RULES.EXPIRED_RELATIONSHIP,
        findingType: "RELATIONSHIP_VALIDITY",
        severity: DataQualitySeverity.HIGH,
        blocking: true,
        subjectType: "ENTITY_RELATIONSHIP",
        subjectId: relationship.id,
        title: "Relationship validity period has expired",
        message:
          "The relationship has a valid-to date before the check date. It should not support current ownership propagation without review.",
        evidenceIds: relationship.evidenceId ? [relationship.evidenceId] : [],
        relatedEntityIds: [relationship.sourceEntityId, relationship.targetEntityId],
        observedAt: context.observedAt,
        payload: {
          relationshipType: relationship.relationshipType,
          sourceEntityId: relationship.sourceEntityId,
          targetEntityId: relationship.targetEntityId,
          validFrom: relationship.validFrom ?? null,
          validTo: relationship.validTo,
          status: relationship.status ?? null
        }
      })
    );
}

function findDuplicateExposures(exposures, context) {
  const groups = groupBy(
    exposures.filter((exposure) => exposureMatchesTenant(exposure, context.tenantId)),
    duplicateExposureKey
  );
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => {
      const amount = group.reduce((sum, exposure) => sum + Number(exposure.amount ?? 0), 0);
      const threshold = thresholdForExposureGroup(group, context);
      const highValue = amount >= threshold;
      const first = group[0];
      return createFinding({
        tenantId: first.tenantId ?? context.tenantId,
        ruleId: RULES.DUPLICATE_EXPOSURE,
        findingType: "EXPOSURE_QUALITY",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "EXPOSURE_GROUP",
        subjectId: deterministicUuid(`duplicate-exposure:${duplicateExposureKey(first)}`),
        title: "Potential duplicate exposure records",
        message:
          "Multiple exposure records share the same counterparty/entity, measure, amount, currency, and as-of date. Confirm these are distinct obligations before aggregation.",
        relatedExposureIds: group.map((exposure) => exposure.id),
        observedAt: context.observedAt,
        payload: {
          duplicateKey: duplicateExposureKey(first),
          recordCount: group.length,
          combinedAmount: amount,
          threshold,
          exposureType: first.exposureType ?? null
        }
      });
    });
}

function findStaleSourceRecords(sourceRecords, context) {
  const now = new Date(context.observedAt);
  return sourceRecords
    .filter((record) => !context.tenantId || !record.tenantId || record.tenantId === context.tenantId)
    .map((record) => ({
      record,
      ageDays: ageInDays(record.observedAt ?? record.ingestedAt, now)
    }))
    .filter((item) => item.ageDays !== null && item.ageDays > context.sourceFreshnessDays)
    .map(({ record, ageDays }) =>
      createFinding({
        tenantId: record.tenantId ?? context.tenantId,
        ruleId: RULES.SOURCE_STALE,
        findingType: "SOURCE_FRESHNESS",
        severity: DataQualitySeverity.WARNING,
        blocking: false,
        subjectType: "SOURCE_RECORD",
        subjectId: record.id,
        title: "Source record is stale",
        message:
          "The source record is older than the configured freshness threshold. Review source refresh status before relying on derived outputs.",
        observedAt: context.observedAt,
        payload: {
          sourceName: record.sourceName,
          sourceType: record.sourceType ?? null,
          externalRecordId: record.externalRecordId ?? null,
          sourceObservedAt: record.observedAt ?? null,
          ageDays,
          thresholdDays: context.sourceFreshnessDays
        }
      })
    );
}

function findMixedCurrencyAggregations(groups, context) {
  return groups
    .filter((group) => groupMatchesTenant(group, context.tenantId))
    .filter((group) => group.currencies.length > 1)
    .map((group) =>
      createFinding({
        tenantId: group.tenantId ?? context.tenantId,
        ruleId: RULES.MIXED_CURRENCY_AGGREGATION,
        findingType: "EXPOSURE_AGGREGATION",
        severity: DataQualitySeverity.WARNING,
        blocking: false,
        subjectType: "EXPOSURE_GROUP",
        subjectId: group.groupEntityId,
        title: "Exposure group contains mixed currencies",
        message:
          "This exposure group contains multiple currencies. The raw total is not an FX-normalized value.",
        relatedEntityIds: group.groupEntityId === "UNRESOLVED" ? [] : [group.groupEntityId],
        relatedExposureIds: group.exposureIds,
        observedAt: context.observedAt,
        payload: {
          currencies: group.currencies,
          amountByCurrency: group.amountByCurrency,
          asOfDateRange: group.asOfDateRange
        }
      })
    );
}

function findMissingFxPolicy(groups, context) {
  if (context.fxPolicyId) {
    return [];
  }
  return groups
    .filter((group) => groupMatchesTenant(group, context.tenantId))
    .filter((group) => group.currencies.length > 1)
    .map((group) => {
      const threshold = thresholdForExposureGroup(group.exposures ?? [], context);
      const highValue = group.amount >= threshold;
      return createFinding({
        tenantId: group.tenantId ?? context.tenantId,
        ruleId: RULES.MISSING_FX_POLICY,
        findingType: "EXPOSURE_AGGREGATION",
        severity: highValue ? DataQualitySeverity.HIGH : DataQualitySeverity.WARNING,
        blocking: highValue,
        subjectType: "EXPOSURE_GROUP",
        subjectId: group.groupEntityId,
        title: "Mixed-currency exposure group has no FX policy",
        message:
          "The group contains multiple currencies and no FX policy is configured. Do not rely on the combined raw amount as a decision-grade exposure total.",
        relatedEntityIds: group.groupEntityId === "UNRESOLVED" ? [] : [group.groupEntityId],
        relatedExposureIds: group.exposureIds,
        observedAt: context.observedAt,
        payload: {
          currencies: group.currencies,
          exposureTypes: group.exposureTypes,
          amountByCurrency: group.amountByCurrency,
          rawCombinedAmount: group.amount,
          threshold,
          fxPolicyId: null,
          fxPolicyVersion: context.fxPolicyVersion ?? null,
          fxRateSource: context.fxRateSource ?? null,
          fxRateSetId: context.fxRateSetId ?? null
        }
      });
    });
}

function findLowConfidenceClaims(claims, context) {
  return claims
    .filter((claim) => claimMatchesTenant(claim, context.tenantId))
    .filter((claim) => claim.confidence !== null && claim.confidence !== undefined)
    .filter((claim) => Number(claim.confidence) < context.claimConfidenceThreshold)
    .map((claim) =>
      createFinding({
        tenantId: claim.tenantId ?? context.tenantId,
        ruleId: RULES.LOW_CONFIDENCE_CLAIM,
        findingType: "ONTOLOGY_CONFIDENCE",
        severity: DataQualitySeverity.WARNING,
        blocking: false,
        subjectType: "ONTOLOGY_CLAIM",
        subjectId: claim.id,
        title: "Ontology claim confidence is below review threshold",
        message:
          "This claim participates in explainability but is below the configured confidence threshold.",
        evidenceIds: claim.evidenceId ? [claim.evidenceId] : [],
        relatedClaimIds: [claim.id],
        observedAt: context.observedAt,
        payload: {
          predicate: claim.predicate,
          confidence: claim.confidence,
          threshold: context.claimConfidenceThreshold,
          assertionKind: claim.assertionKind
        }
      })
    );
}

function findFailedImports(importJobs, context) {
  return importJobs
    .filter((job) => jobMatchesTenant(job, context.tenantId))
    .filter((job) => job.status === "FAILED")
    .map((job) =>
      createFinding({
        tenantId: job.tenantId ?? context.tenantId,
        ruleId: RULES.IMPORT_FAILED,
        findingType: "INGESTION_CONTROL",
        severity: DataQualitySeverity.HIGH,
        blocking: true,
        subjectType: "IMPORT_JOB",
        subjectId: job.id,
        title: "Import job failed validation",
        message:
          "A source import failed. Downstream exposure and entity coverage may be incomplete until the job is corrected.",
        relatedImportJobId: job.id,
        observedAt: context.observedAt,
        payload: {
          sourceName: job.sourceName,
          importType: job.importType,
          errorCount: job.errors?.length ?? 0
        }
      })
    );
}

function findClaimsMissingEvidence(claims, context) {
  return claims
    .filter((claim) => claimMatchesTenant(claim, context.tenantId))
    .filter((claim) => claim.status === "ACTIVE")
    .filter((claim) => claim.assertionKind === "OBSERVED")
    .filter((claim) => !claim.evidenceId && !claim.sourceRecordId)
    .map((claim) =>
      createFinding({
        tenantId: claim.tenantId ?? context.tenantId,
        ruleId: RULES.MISSING_EVIDENCE_CLAIM,
        findingType: "ONTOLOGY_EVIDENCE",
        severity: DataQualitySeverity.HIGH,
        blocking: true,
        subjectType: "ONTOLOGY_CLAIM",
        subjectId: claim.id,
        title: "Observed ontology claim has no evidence link",
        message:
          "An observed claim lacks an evidence or source record link. It should not support a high-stakes decision until lineage is restored.",
        relatedClaimIds: [claim.id],
        observedAt: context.observedAt,
        payload: {
          predicate: claim.predicate,
          relatedResourceType: claim.relatedResourceType ?? null,
          relatedResourceId: claim.relatedResourceId ?? null
        }
      })
    );
}

function createFinding(input) {
  const id = deterministicUuid(
    [
      "data-quality",
      input.tenantId ?? "reference",
      input.ruleId,
      input.subjectType,
      input.subjectId
    ].join(":")
  );
  return {
    id,
    tenantId: input.tenantId ?? null,
    ruleId: input.ruleId,
    findingType: input.findingType,
    severity: input.severity,
    blocking: Boolean(input.blocking),
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    title: input.title,
    message: input.message,
    evidenceIds: input.evidenceIds ?? [],
    relatedEntityIds: input.relatedEntityIds ?? [],
    relatedExposureIds: input.relatedExposureIds ?? [],
    relatedClaimIds: input.relatedClaimIds ?? [],
    relatedImportJobId: input.relatedImportJobId ?? null,
    status: input.status ?? DataQualityStatus.OPEN,
    observedAt: input.observedAt,
    payload: input.payload ?? {}
  };
}

function compareFindings(left, right) {
  const severityRank = {
    CRITICAL: 4,
    HIGH: 3,
    WARNING: 2,
    INFO: 1
  };
  return (
    (severityRank[right.severity] ?? 0) - (severityRank[left.severity] ?? 0) ||
    Number(right.blocking) - Number(left.blocking) ||
    left.ruleId.localeCompare(right.ruleId)
  );
}

function exposureMatchesTenant(exposure, tenantId) {
  return !tenantId || exposure.tenantId === tenantId;
}

function counterpartyMatchesTenant(counterparty, tenantId) {
  return !tenantId || counterparty.tenantId === tenantId;
}

function claimMatchesTenant(claim, tenantId) {
  return !tenantId || !claim.tenantId || claim.tenantId === tenantId;
}

function jobMatchesTenant(job, tenantId) {
  return !tenantId || job.tenantId === tenantId;
}

function groupMatchesTenant(group, tenantId) {
  return !tenantId || group.tenantIds.includes(tenantId);
}

function normalizeExposureTypeThresholds(input = {}) {
  return Object.fromEntries(
    Object.entries(input ?? {})
      .filter(([, value]) => Number.isFinite(Number(value)))
      .map(([key, value]) => [normalizeExposureType(key), Number(value)])
  );
}

function thresholdForExposure(exposure, context) {
  const exposureType = normalizeExposureType(exposure?.exposureType);
  return context.exposureTypeThresholds?.[exposureType] ?? context.highValueThreshold;
}

function thresholdForExposureGroup(exposures, context) {
  const thresholds = exposures.map((exposure) => thresholdForExposure(exposure, context));
  return thresholds.length > 0 ? Math.min(...thresholds) : context.highValueThreshold;
}

function isHighValueExposure(exposure, context) {
  return Number(exposure?.amount ?? 0) >= thresholdForExposure(exposure, context);
}

function summarizeMaterialityThresholds(exposures, context) {
  const rows = new Map();
  for (const exposure of exposures) {
    const exposureType = normalizeExposureType(exposure.exposureType);
    rows.set(exposureType, thresholdForExposure(exposure, context));
  }
  return Object.fromEntries([...rows.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function normalizeExposureType(value) {
  return String(value ?? "UNKNOWN").trim().toUpperCase();
}

function buildUltimateParentExposureGroups(exposures, relationships) {
  const rows = new Map();
  for (const exposure of exposures) {
    const groupEntityId =
      findUltimateParentId(relationships, exposure.resolvedEntityId) ??
      exposure.resolvedEntityId ??
      "UNRESOLVED";
    const current =
      rows.get(groupEntityId) ??
      {
        groupEntityId,
        tenantId: exposure.tenantId ?? null,
        tenantIds: [],
        amount: 0,
        amountByCurrency: {},
        currencies: [],
        exposureTypes: [],
        asOfDates: [],
        asOfDateRange: { min: null, max: null },
        exposureIds: [],
        exposures: []
      };
    current.amount += Number(exposure.amount ?? 0);
    current.amountByCurrency[exposure.currency] =
      (current.amountByCurrency[exposure.currency] ?? 0) + Number(exposure.amount ?? 0);
    current.currencies = uniqueSorted([...current.currencies, exposure.currency]);
    current.exposureTypes = uniqueSorted([...current.exposureTypes, exposure.exposureType]);
    current.asOfDates = uniqueSorted([...current.asOfDates, exposure.asOfDate]);
    current.asOfDateRange = dateRange(current.asOfDates);
    current.exposureIds.push(exposure.id);
    current.exposures.push(exposure);
    current.tenantIds = uniqueSorted([...current.tenantIds, exposure.tenantId]);
    rows.set(groupEntityId, current);
  }
  return [...rows.values()];
}

function findUltimateParentId(relationships, entityId) {
  return relationships.find(
    (item) =>
      item.sourceEntityId === entityId && item.relationshipType === "ULTIMATE_ACCOUNTING_PARENT"
  )?.targetEntityId;
}

function duplicateExposureKey(exposure) {
  return [
    exposure.tenantId ?? "",
    exposure.counterpartyId ?? exposure.resolvedEntityId ?? "UNRESOLVED",
    exposure.exposureType ?? "",
    exposure.measure ?? "",
    Number(exposure.amount ?? 0),
    exposure.currency ?? "",
    exposure.asOfDate ?? ""
  ].join("|");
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

function uniqueById(items) {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

function ageInDays(value, now) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) {
    return null;
  }
  return Math.floor((now.getTime() - date.getTime()) / 86_400_000);
}

function groupBy(items, keyFn) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) {
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function normalizeLei(value) {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeSourceName(value) {
  return String(value ?? "").trim().toLowerCase();
}

function extractRegistrationStatus(rawPayload) {
  const payload = rawPayload ?? {};
  return normalizeStatus(
    payload["Registration.RegistrationStatus"] ??
      payload.Registration?.RegistrationStatus ??
      payload.registrationStatus ??
      payload.RegistrationStatus
  );
}

function normalizeStatus(value) {
  return String(value ?? "").trim().toUpperCase();
}

function isValidLei(value) {
  const lei = normalizeLei(value);
  if (!/^[A-Z0-9]{20}$/.test(lei)) {
    return false;
  }
  return mod97(leiToNumericString(lei)) === 1;
}

function leiToNumericString(lei) {
  return [...lei]
    .map((char) => {
      if (/[0-9]/.test(char)) {
        return char;
      }
      return String(char.charCodeAt(0) - 55);
    })
    .join("");
}

function mod97(value) {
  let remainder = 0;
  for (const char of value) {
    remainder = (remainder * 10 + Number(char)) % 97;
  }
  return remainder;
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
