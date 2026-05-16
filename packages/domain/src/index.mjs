export const EntityStatus = Object.freeze({
  ACTIVE: "ACTIVE",
  INACTIVE: "INACTIVE",
  MERGED: "MERGED",
  RETIRED: "RETIRED",
  UNKNOWN: "UNKNOWN"
});

export const RelationshipType = Object.freeze({
  SAME_AS: "SAME_AS",
  HAS_ALIAS: "HAS_ALIAS",
  HAS_IDENTIFIER: "HAS_IDENTIFIER",
  DIRECT_ACCOUNTING_PARENT: "DIRECT_ACCOUNTING_PARENT",
  ULTIMATE_ACCOUNTING_PARENT: "ULTIMATE_ACCOUNTING_PARENT",
  INTERNATIONAL_BRANCH_OF: "INTERNATIONAL_BRANCH_OF",
  FUND_MANAGED_BY: "FUND_MANAGED_BY",
  FEEDER_TO: "FEEDER_TO",
  OWNS: "OWNS",
  CONTROLS: "CONTROLS",
  ISSUES: "ISSUES",
  GUARANTEES: "GUARANTEES",
  OBLIGOR_ON: "OBLIGOR_ON",
  COUNTERPARTY_TO: "COUNTERPARTY_TO",
  SUPPLIES: "SUPPLIES",
  MANAGES: "MANAGES",
  SUB_FUND_OF: "SUB_FUND_OF",
  REGISTERED_IN: "REGISTERED_IN",
  OPERATES_IN: "OPERATES_IN",
  SANCTIONED_BY: "SANCTIONED_BY",
  RESTRICTED_UNDER: "RESTRICTED_UNDER"
});

export const ExposureType = Object.freeze({
  DEPOSIT: "DEPOSIT",
  LOAN: "LOAN",
  SECURITY: "SECURITY",
  DERIVATIVE: "DERIVATIVE",
  PAYABLE: "PAYABLE",
  RECEIVABLE: "RECEIVABLE",
  PROCUREMENT: "PROCUREMENT",
  OTHER: "OTHER"
});

export const ExposureMeasure = Object.freeze({
  NOTIONAL: "NOTIONAL",
  MARKET_VALUE: "MARKET_VALUE",
  EAD: "EAD",
  COMMITTED: "COMMITTED",
  OUTSTANDING: "OUTSTANDING",
  ANNUAL_SPEND: "ANNUAL_SPEND",
  OTHER: "OTHER"
});

export const ReviewStatus = Object.freeze({
  PENDING: "PENDING",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  SUPERSEDED: "SUPERSEDED"
});

export const OntologyClaimKind = Object.freeze({
  OBSERVED: "OBSERVED",
  DERIVED: "DERIVED",
  ANALYST_CURATED: "ANALYST_CURATED",
  SYSTEM_PROPOSED: "SYSTEM_PROPOSED"
});

export const OntologyClaimStatus = Object.freeze({
  ACTIVE: "ACTIVE",
  DISPUTED: "DISPUTED",
  SUPERSEDED: "SUPERSEDED",
  REJECTED: "REJECTED"
});

export const OntologyPredicate = Object.freeze({
  DIRECTLY_CONSOLIDATED_BY: "DIRECTLY_CONSOLIDATED_BY",
  ULTIMATELY_CONSOLIDATED_BY: "ULTIMATELY_CONSOLIDATED_BY",
  INTERNATIONAL_BRANCH_OF: "INTERNATIONAL_BRANCH_OF",
  FUND_MANAGED_BY: "FUND_MANAGED_BY",
  SUB_FUND_OF: "SUB_FUND_OF",
  FEEDER_TO: "FEEDER_TO",
  RESOLVED_TO: "RESOLVED_TO",
  DO_NOT_MERGE_WITH: "DO_NOT_MERGE_WITH",
  IMPACT_PROPAGATED_TO: "IMPACT_PROPAGATED_TO"
});

export function createLegalEntity(input) {
  requireFields(input, ["id", "legalName"]);

  return {
    id: input.id,
    lei: input.lei ?? null,
    legalName: input.legalName,
    jurisdiction: input.jurisdiction ?? null,
    legalFormCode: input.legalFormCode ?? null,
    entityStatus: input.entityStatus ?? EntityStatus.UNKNOWN,
    createdAt: input.createdAt ?? new Date().toISOString(),
    updatedAt: input.updatedAt ?? new Date().toISOString()
  };
}

export function createEntityRelationship(input) {
  requireFields(input, ["id", "sourceEntityId", "targetEntityId", "relationshipType", "source"]);

  return {
    id: input.id,
    sourceEntityId: input.sourceEntityId,
    targetEntityId: input.targetEntityId,
    relationshipType: input.relationshipType,
    ownershipPercentage: input.ownershipPercentage ?? null,
    confidence: input.confidence ?? null,
    status: input.status ?? ReviewStatus.PENDING,
    validFrom: input.validFrom ?? null,
    validTo: input.validTo ?? null,
    evidenceId: input.evidenceId ?? null,
    source: input.source
  };
}

export function createExposure(input) {
  requireFields(input, [
    "id",
    "tenantId",
    "sourceSystem",
    "sourceRecordId",
    "exposureType",
    "measure",
    "amount",
    "currency",
    "asOfDate"
  ]);

  return {
    id: input.id,
    tenantId: input.tenantId,
    sourceSystem: input.sourceSystem,
    sourceRecordId: input.sourceRecordId,
    counterpartyId: input.counterpartyId ?? null,
    resolvedEntityId: input.resolvedEntityId ?? null,
    instrumentId: input.instrumentId ?? null,
    exposureType: input.exposureType,
    measure: input.measure,
    amount: Number(input.amount),
    currency: input.currency,
    asOfDate: input.asOfDate,
    evidenceId: input.evidenceId ?? null
  };
}

export function createOntologyClaim(input) {
  requireFields(input, [
    "id",
    "subjectType",
    "subjectId",
    "predicate",
    "objectType",
    "objectId",
    "assertionKind",
    "status"
  ]);

  return {
    id: input.id,
    tenantId: input.tenantId ?? null,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    predicate: input.predicate,
    objectType: input.objectType,
    objectId: input.objectId,
    assertionKind: input.assertionKind,
    confidence: input.confidence ?? null,
    status: input.status,
    validFrom: input.validFrom ?? null,
    validTo: input.validTo ?? null,
    evidenceId: input.evidenceId ?? null,
    sourceRecordId: input.sourceRecordId ?? null,
    ruleId: input.ruleId ?? null,
    relatedResourceType: input.relatedResourceType ?? null,
    relatedResourceId: input.relatedResourceId ?? null,
    explanation: input.explanation ?? {},
    createdBy: input.createdBy ?? null,
    reviewedBy: input.reviewedBy ?? null,
    createdAt: input.createdAt ?? new Date().toISOString(),
    updatedAt: input.updatedAt ?? new Date().toISOString()
  };
}

export function requireFields(input, fields) {
  for (const field of fields) {
    if (input[field] === undefined || input[field] === null || input[field] === "") {
      throw new Error(`Missing required field: ${field}`);
    }
  }
}
