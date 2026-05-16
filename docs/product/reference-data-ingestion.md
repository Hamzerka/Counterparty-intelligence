# Reference Data Ingestion

## Current Scope

The first reference-data pipeline ingests local GLEIF-style CSV files:

- Level 1 legal entity reference data
- Level 2 relationship records

It produces canonical `LegalEntity`, `EntityRelationship`, `SourceRecord`, and `Evidence` records.
These records are visible in the entity profile view and through `GET /entities/{entityId}/profile`.

## Commands

```bash
npm run dev:reset
npm run gleif:sample
npm run ingest:sample
```

or:

```bash
npm run dev:seed
```

## Input Files

Sample files:

- `data/reference/gleif-level1-sample.csv`
- `data/reference/gleif-level2-relationships-sample.csv`

The ingester accepts common GLEIF-style column names for:

- `LEI`
- `Entity.LegalName`
- `Entity.LegalAddress.Country`
- `Entity.LegalForm.EntityLegalFormCode`
- `Entity.EntityStatus`
- `Relationship.StartNode.NodeID`
- `Relationship.EndNode.NodeID`
- `Relationship.RelationshipType`
- `Relationship.RelationshipStatus`

## Relationship Mapping

GLEIF relationship records are mapped into the product ontology:

| GLEIF relationship | Product relationship |
| --- | --- |
| `IS_DIRECTLY_CONSOLIDATED_BY` | `DIRECT_ACCOUNTING_PARENT` |
| `IS_ULTIMATELY_CONSOLIDATED_BY` | `ULTIMATE_ACCOUNTING_PARENT` |
| `IS_INTERNATIONAL_BRANCH_OF` | `INTERNATIONAL_BRANCH_OF` |
| `IS_FUND-MANAGED_BY` | `FUND_MANAGED_BY` |
| `IS_SUBFUND_OF` | `SUB_FUND_OF` |
| `IS_FEEDER_TO` | `FEEDER_TO` |

## Design Notes

This is local-file first by design. The production connector should later add scheduled download, checksum validation, archive retention, source freshness checks, and schema validation against official GLEIF specifications.
