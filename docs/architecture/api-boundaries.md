# API Boundaries

The API should expose business resources, not storage internals. Services can evolve behind these contracts.

## Entity APIs

```http
GET /entities/{entityId}
GET /entities/{entityId}/profile
GET /entities/{entityId}/identifiers
GET /entities/{entityId}/relationships
GET /entities/{entityId}/exposures
GET /entities/{entityId}/exposure-summary
GET /entities/search?q={query}&jurisdiction={country}
```

Responsibilities:

- return canonical entity profiles
- expose identifiers and aliases
- expose direct and derived relationships
- support explainable relationship paths
- support entity search and candidate lookup

## Entity Resolution APIs

```http
POST /entity-resolution/jobs
GET /entity-resolution/jobs/{jobId}
GET /entity-resolution/candidates?sourceRecordId={sourceRecordId}
POST /entity-resolution/candidates/{candidateId}/approve
POST /entity-resolution/candidates/{candidateId}/reject
POST /entity-resolution/assertions/do-not-merge
```

Responsibilities:

- start matching jobs
- expose candidate matches
- capture analyst decisions
- prevent known false-positive merges
- update downstream exposure rollups after approval

## Exposure APIs

```http
POST /exposure-imports
GET /exposure-imports/{importId}
GET /exposures?entityId={entityId}&asOf={date}
GET /exposures/aggregations?groupBy=entity|direct_parent|ultimate_parent|jurisdiction&asOf={date}
GET /exposures/{exposureId}/lineage
```

Responsibilities:

- import exposure files
- query source exposures
- aggregate by accepted relationship paths
- preserve source-level drill-down

## Relationship APIs

```http
GET /relationships/{relationshipId}
GET /relationships/paths?from={entityId}&to={entityId}
POST /relationships
POST /relationships/{relationshipId}/approve
POST /relationships/{relationshipId}/reject
```

Responsibilities:

- expose graph edges
- expose graph paths
- allow analyst-curated relationships
- separate source facts from approved assertions

## Scenario APIs

```http
POST /scenarios
GET /scenarios/{scenarioId}
POST /scenarios/{scenarioId}/run
GET /scenarios/{scenarioId}/results
GET /scenarios/{scenarioId}/paths?entityId={entityId}
GET /scenarios/{scenarioId}/exposure-impact
```

Responsibilities:

- define shock scenarios
- execute propagation rules
- return impacted entities and exposure
- explain propagation paths and rule versions

## Evidence and Audit APIs

```http
GET /evidence/{evidenceId}
GET /source-records/{sourceRecordId}
GET /audit/events?subjectType={type}&subjectId={id}
GET /lineage?resultId={resultId}
```

Responsibilities:

- retrieve evidence artifacts
- trace facts to source records
- provide audit logs
- support reproducibility of historical decisions
