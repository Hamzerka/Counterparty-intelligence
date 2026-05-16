# Repo Structure

Target structure once implementation begins:

```text
counterparty-intel/
  apps/
    web/
    api-gateway/
  services/
    entity-service/
    entity-resolution-service/
    relationship-graph-service/
    exposure-service/
    scenario-service/
    evidence-service/
    review-service/
  pipelines/
    gleif-ingestion/
    client-ingestion/
    sanctions-ingestion/
    securities-ingestion/
  packages/
    domain-model/
    api-contracts/
    ontology/
    auth/
    observability/
    test-fixtures/
  infra/
    docker/
    terraform/
    helm/
  docs/
    architecture/
    domain/
    product/
    runbooks/
```

## Initial Engineering Milestones

1. Repository scaffold and local development environment
2. Postgres schema for canonical entities, relationships, exposures, evidence, assertions
3. GLEIF sample ingestion pipeline
4. Internal counterparty and exposure CSV ingestion
5. Deterministic LEI matching
6. Fuzzy candidate generation
7. Analyst review API
8. Exposure aggregation by entity and parent
9. Scenario API for entity shock propagation
10. Minimal web UI for entity profile, review queue, exposure rollup, and scenario result

