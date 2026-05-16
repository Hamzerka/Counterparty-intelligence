# System Architecture

## Architecture Principles

- Keep domain model, application services, analytics, APIs, storage, and UI separate.
- Store source facts separately from curated assertions and derived conclusions.
- Prefer explainable deterministic rules for high-risk workflows.
- Use probabilistic matching to propose candidates, not silently mutate canonical truth.
- Version rules, schemas, scenarios, and derived outputs.
- Treat lineage and auditability as product features, not logging afterthoughts.

## Logical Modules

```mermaid
flowchart TD
    A[External Reference Data] --> B[Ingestion Layer]
    C[Client Internal Data] --> B
    B --> D[Raw Object Store]
    B --> E[Normalization Services]
    E --> F[Entity Resolution Service]
    E --> G[Reference Data Service]
    F --> H[Canonical Entity Store]
    G --> H
    H --> I[Relationship Graph Service]
    H --> J[Exposure Service]
    I --> K[Graph Store]
    J --> L[Exposure Warehouse]
    K --> M[Analytics Engine]
    L --> M
    M --> N[Scenario Engine]
    M --> O[Concentration Engine]
    N --> P[Lineage and Evidence Service]
    O --> P
    P --> Q[API Gateway]
    Q --> R[Web Application]
    S[Review Workflow] --> F
    S --> I
    S --> P
```

## Services

- `ingestion-service`: connector execution, file intake, schema validation, raw source capture
- `reference-data-service`: LEI, legal forms, sanctions/reference datasets
- `entity-service`: canonical legal entities, identifiers, aliases
- `entity-resolution-service`: matching, candidate scoring, merge assertions
- `relationship-graph-service`: ownership, control, issuer, guarantee, and obligation relationships
- `exposure-service`: internal exposure records and exposure normalization
- `analytics-service`: concentration calculations and rollups
- `scenario-service`: shock definitions, propagation, impact calculation
- `evidence-service`: lineage, source records, evidence records, audit queries
- `review-service`: analyst queues, approvals, rejections, overrides
- `api-gateway`: client-facing product APIs

## Storage

Recommended initial storage:

- PostgreSQL for canonical operational data, source metadata, review workflows, and audit trails
- Object storage for raw files, source snapshots, and evidence artifacts
- OpenSearch for entity search and fuzzy candidate lookup
- A graph database or graph projection for relationship traversal
- Analytical tables or warehouse for large exposure aggregation

For the earliest build, PostgreSQL can hold both canonical entities and relationship edges. A dedicated graph store should be introduced when traversal and scenario complexity justify it.

## Batch vs Near Real Time

Batch:

- GLEIF reference refresh
- exposure file ingestion
- concentration recalculation
- data quality checks

Near real time:

- analyst match approval
- scenario execution
- urgent sanctions/reference list update impact
- entity profile refresh

## Shock Propagation

Shock propagation should be implemented as graph traversal plus a versioned rule set.

Rule dimensions:

- starting scope: entity, parent, issuer, country, sector, sanctions program
- relationship types: parent, ownership, control, issuer, guarantee, obligation, supplier
- traversal direction
- maximum depth
- confidence threshold
- exposure measure
- aggregation policy
- scenario timestamp

Scenario results must distinguish:

- direct impact
- indirect impact
- inferred impact
- analyst-confirmed impact

