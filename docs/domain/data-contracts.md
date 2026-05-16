# Data Contracts

These contracts define the first stable boundary between ingestion, domain services, analytics, and UI.

## LegalEntity

```json
{
  "id": "uuid",
  "lei": "string|null",
  "legalName": "string",
  "jurisdiction": "ISO-3166-1 alpha-2|null",
  "legalFormCode": "string|null",
  "entityStatus": "ACTIVE|INACTIVE|MERGED|RETIRED|UNKNOWN",
  "createdAt": "datetime",
  "updatedAt": "datetime"
}
```

## Identifier

```json
{
  "id": "uuid",
  "entityId": "uuid|null",
  "sourceRecordId": "uuid|null",
  "type": "LEI|REGISTRATION_NUMBER|TAX_ID|BIC|ISIN|INTERNAL_COUNTERPARTY_ID|OTHER",
  "value": "string",
  "issuingAuthority": "string|null",
  "confidence": 0.0,
  "validFrom": "date|null",
  "validTo": "date|null",
  "evidenceId": "uuid|null"
}
```

## InternalCounterparty

```json
{
  "id": "uuid",
  "tenantId": "uuid",
  "sourceSystem": "string",
  "sourceRecordId": "string",
  "displayName": "string",
  "country": "ISO-3166-1 alpha-2|null",
  "address": "string|null",
  "providedLei": "string|null",
  "status": "UNRESOLVED|MATCHED|REVIEW_REQUIRED|REJECTED",
  "createdAt": "datetime",
  "updatedAt": "datetime"
}
```

## EntityRelationship

```json
{
  "id": "uuid",
  "sourceEntityId": "uuid",
  "targetEntityId": "uuid",
  "relationshipType": "string",
  "ownershipPercentage": 0.0,
  "confidence": 0.0,
  "status": "PROPOSED|APPROVED|REJECTED|SUPERSEDED",
  "validFrom": "date|null",
  "validTo": "date|null",
  "evidenceId": "uuid|null",
  "source": "GLEIF|CLIENT|ANALYST|VENDOR|DERIVED"
}
```

## Exposure

```json
{
  "id": "uuid",
  "tenantId": "uuid",
  "sourceSystem": "string",
  "sourceRecordId": "string",
  "counterpartyId": "uuid|null",
  "resolvedEntityId": "uuid|null",
  "instrumentId": "uuid|null",
  "exposureType": "DEPOSIT|LOAN|SECURITY|DERIVATIVE|PAYABLE|RECEIVABLE|PROCUREMENT|OTHER",
  "measure": "NOTIONAL|MARKET_VALUE|EAD|COMMITTED|OUTSTANDING|ANNUAL_SPEND|OTHER",
  "amount": 0.0,
  "currency": "ISO-4217",
  "asOfDate": "date",
  "evidenceId": "uuid|null"
}
```

## Evidence

```json
{
  "id": "uuid",
  "sourceName": "string",
  "sourceType": "REFERENCE_DATA|CLIENT_SYSTEM|FILE_UPLOAD|ANALYST|DOCUMENT|DERIVED",
  "sourceUri": "string|null",
  "sourceRecordId": "string|null",
  "observedAt": "datetime",
  "ingestedAt": "datetime",
  "extractHash": "string|null",
  "reliabilityScore": 0.0
}
```

## Assertion

```json
{
  "id": "uuid",
  "tenantId": "uuid",
  "subjectType": "ENTITY|RELATIONSHIP|IDENTIFIER|MATCH|EXPOSURE",
  "subjectId": "uuid",
  "assertionType": "APPROVE|REJECT|OVERRIDE|DO_NOT_MERGE|SAME_AS|COMMENT",
  "payload": {},
  "assertedBy": "uuid",
  "reviewStatus": "PENDING|APPROVED|REJECTED|SUPERSEDED",
  "evidenceId": "uuid|null",
  "createdAt": "datetime"
}
```

## Scenario

```json
{
  "id": "uuid",
  "tenantId": "uuid",
  "name": "string",
  "shockType": "ENTITY|COUNTRY|SECTOR|ISSUER|SANCTIONS_PROGRAM|CUSTOM",
  "parameters": {
    "startEntityIds": ["uuid"],
    "relationshipTypes": ["DIRECT_ACCOUNTING_PARENT", "ULTIMATE_ACCOUNTING_PARENT", "OWNS", "CONTROLS"],
    "maxDepth": 3,
    "confidenceThreshold": 0.75,
    "exposureMeasure": "EAD"
  },
  "createdBy": "uuid",
  "createdAt": "datetime"
}
```

