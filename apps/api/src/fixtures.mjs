import {
  ExposureMeasure,
  ExposureType,
  RelationshipType,
  createEntityRelationship,
  createExposure,
  createLegalEntity
} from "../../../packages/domain/src/index.mjs";

export const tenantId = "00000000-0000-4000-8000-000000000001";

export const counterparties = [
  {
    id: "40000000-0000-4000-8000-000000000001",
    tenantId,
    sourceSystem: "treasury",
    sourceRecordId: "CP-001",
    displayName: "Example Bank AG",
    country: "DE",
    address: "Taunusanlage 12, Frankfurt",
    providedLei: "529900T8BM49AURSDO55",
    status: "REVIEW_REQUIRED"
  },
  {
    id: "40000000-0000-4000-8000-000000000002",
    tenantId,
    sourceSystem: "treasury",
    sourceRecordId: "CP-002",
    displayName: "Northstar Manufacturing Ltd",
    country: "GB",
    address: "10 King William Street, London",
    providedLei: "5493001KJTIIGC8Y1R12",
    status: "REVIEW_REQUIRED"
  },
  {
    id: "40000000-0000-4000-8000-000000000003",
    tenantId,
    sourceSystem: "treasury",
    sourceRecordId: "CP-003",
    displayName: "Example Bank Frankfurt Branch",
    country: "DE",
    address: "Frankfurt am Main",
    providedLei: null,
    status: "REVIEW_REQUIRED"
  },
  {
    id: "40000000-0000-4000-8000-000000000004",
    tenantId,
    sourceSystem: "treasury",
    sourceRecordId: "CP-004",
    displayName: "Northstar Manufactring Ltd",
    country: "GB",
    address: "10 King William Street, London",
    providedLei: null,
    status: "REVIEW_REQUIRED"
  }
];

export const entities = [
  createLegalEntity({
    id: "10000000-0000-4000-8000-000000000001",
    lei: "529900T8BM49AURSDO55",
    legalName: "Example Bank AG",
    jurisdiction: "DE",
    legalFormCode: "6QQB",
    entityStatus: "ACTIVE"
  }),
  createLegalEntity({
    id: "10000000-0000-4000-8000-000000000002",
    lei: "213800D1EI4B9WTWWD28",
    legalName: "Example Bank Holding SE",
    jurisdiction: "DE",
    legalFormCode: "SE",
    entityStatus: "ACTIVE"
  }),
  createLegalEntity({
    id: "10000000-0000-4000-8000-000000000003",
    lei: "5493001KJTIIGC8Y1R12",
    legalName: "Northstar Manufacturing Ltd",
    jurisdiction: "GB",
    legalFormCode: "H0PO",
    entityStatus: "ACTIVE"
  })
];

export const relationships = [
  createEntityRelationship({
    id: "20000000-0000-4000-8000-000000000001",
    sourceEntityId: entities[0].id,
    targetEntityId: entities[1].id,
    relationshipType: RelationshipType.DIRECT_ACCOUNTING_PARENT,
    confidence: 0.98,
    status: "APPROVED",
    source: "GLEIF"
  }),
  createEntityRelationship({
    id: "20000000-0000-4000-8000-000000000002",
    sourceEntityId: entities[0].id,
    targetEntityId: entities[1].id,
    relationshipType: RelationshipType.ULTIMATE_ACCOUNTING_PARENT,
    confidence: 0.98,
    status: "APPROVED",
    source: "GLEIF"
  })
];

export const exposures = [
  createExposure({
    id: "30000000-0000-4000-8000-000000000001",
    tenantId,
    sourceSystem: "sample",
    sourceRecordId: "EXP-001",
    counterpartyId: counterparties[0].id,
    resolvedEntityId: entities[0].id,
    exposureType: ExposureType.DEPOSIT,
    measure: ExposureMeasure.OUTSTANDING,
    amount: 25000000,
    currency: "EUR",
    asOfDate: "2026-04-29"
  }),
  createExposure({
    id: "30000000-0000-4000-8000-000000000002",
    tenantId,
    sourceSystem: "sample",
    sourceRecordId: "EXP-002",
    counterpartyId: counterparties[1].id,
    resolvedEntityId: entities[2].id,
    exposureType: ExposureType.RECEIVABLE,
    measure: ExposureMeasure.OUTSTANDING,
    amount: 4250000,
    currency: "GBP",
    asOfDate: "2026-04-29"
  })
];
