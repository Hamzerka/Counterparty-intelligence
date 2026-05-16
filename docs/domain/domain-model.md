# Domain Model

## Core Concepts

### Legal Entity

A legally recognized organization, fund, government body, branch, or other entity that may be identified by an LEI or another registration identifier.

### Internal Counterparty

A client-specific source-system record representing a counterparty, supplier, customer, issuer, borrower, bank, vendor, or related party. It may map to one or more candidate legal entities before review.

### Identifier

A typed identifier associated with a legal entity or source record, such as LEI, registration number, tax ID, BIC, ISIN issuer reference, or internal counterparty ID.

### Entity Relationship

A typed relationship between two entities. Relationship types include accounting parent, ownership, control, issuer, guarantor, obligor, supplier, fund manager, and same-as links.

### Exposure

A quantified amount or dependency that the client has to a counterparty, issuer, instrument, supplier, customer, jurisdiction, or group.

### Evidence

The source-backed support for a fact, relationship, match, assertion, or scenario result.

### Assertion

A human- or system-created claim about an entity, relationship, identifier, or match. Assertions are versioned and reviewable.

## First-Class Model Elements

- Legal entities
- Internal counterparties
- Identifiers
- Source records
- Entity relationships
- Exposures
- Instruments
- Evidence
- Assertions
- Review cases
- Scenarios
- Scenario results

## Derived Model Elements

- ultimate risk group
- exposure by parent
- exposure by country
- concentration breach
- scenario impact score
- inferred propagation path
- resolved entity match

Derived elements must always retain lineage to their source facts, rule version, and calculation timestamp.

## Relationship Types

Initial relationship taxonomy:

- `SAME_AS`
- `HAS_ALIAS`
- `HAS_IDENTIFIER`
- `DIRECT_ACCOUNTING_PARENT`
- `ULTIMATE_ACCOUNTING_PARENT`
- `OWNS`
- `CONTROLS`
- `ISSUES`
- `GUARANTEES`
- `OBLIGOR_ON`
- `COUNTERPARTY_TO`
- `SUPPLIES`
- `MANAGES`
- `SUB_FUND_OF`
- `REGISTERED_IN`
- `OPERATES_IN`
- `SANCTIONED_BY`
- `RESTRICTED_UNDER`

## Domain Diagram

```mermaid
erDiagram
    LEGAL_ENTITY ||--o{ IDENTIFIER : has
    LEGAL_ENTITY ||--o{ ENTITY_RELATIONSHIP : source
    LEGAL_ENTITY ||--o{ ENTITY_RELATIONSHIP : target
    LEGAL_ENTITY ||--o{ EXPOSURE : referenced_by
    LEGAL_ENTITY ||--o{ ASSERTION : subject
    EXPOSURE }o--|| SOURCE_RECORD : derived_from
    ENTITY_RELATIONSHIP }o--|| EVIDENCE : supported_by
    ASSERTION }o--|| EVIDENCE : supported_by
    INSTRUMENT ||--o{ EXPOSURE : creates
    LEGAL_ENTITY ||--o{ INSTRUMENT : issues
    SCENARIO ||--o{ SCENARIO_RESULT : produces
    SCENARIO_RESULT }o--|| LEGAL_ENTITY : impacts
```

