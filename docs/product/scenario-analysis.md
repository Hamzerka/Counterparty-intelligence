# Scenario Analysis

## Current Scope

The first scenario engine supports entity shock propagation over the relationship graph.

It is intentionally rule-based and explainable:

- no AI inference
- no automatic legal determination
- no hidden scoring
- every propagated impact path includes relationship type, confidence, source, and evidence ID

## API

```http
POST /scenarios
GET /scenarios
GET /scenarios/{scenarioId}/results
GET /scenarios/{scenarioId}/report
```

```json
{
  "name": "Entity shock",
  "shockType": "ENTITY",
  "parameters": {
    "startEntityIds": ["uuid"],
    "relationshipTypes": [
      "DIRECT_ACCOUNTING_PARENT",
      "ULTIMATE_ACCOUNTING_PARENT"
    ],
    "direction": "BOTH",
    "maxDepth": 2,
    "confidenceThreshold": 0
  }
}
```

## Output

The scenario returns:

- impacted entities
- direct vs propagated impact labels
- impacted exposure amount
- impacted exposure IDs
- propagation paths
- relationship evidence IDs
- rule version
- policy version

Scenario runs are persisted. `POST /scenarios` returns both the stored scenario metadata and the stored result payload. The UI displays persisted run history and can reload a previous result.

`GET /scenarios/{scenarioId}/report` returns an audit-oriented view of the same result:

- report schema version
- rule and policy versions copied from the scenario result
- ontology claims behind relationship-based propagation steps
- relationship evidence records used by propagation paths
- source records behind each evidence item
- impacted exposure records
- evidence counts and missing evidence IDs
- deterministic limitations that should be considered before using the result in a decision

The report is not a separate calculation. It is an explainability envelope around the persisted scenario result.

## Direction Semantics

- `OUTBOUND`: traverse from relationship source to target
- `INBOUND`: traverse from relationship target to source
- `BOTH`: traverse either direction

For GLEIF consolidation relationships, source is the child and target is the parent.

## Regression Contract

The critical regression suite includes a multi-hop ownership fixture:

- starting entity shock at a child legal entity
- outbound traversal over `DIRECT_ACCOUNTING_PARENT`
- two-hop propagation to an ultimate owner
- impacted exposure from both direct and propagated entities
- evidence summary for every propagation relationship
- `scenario-rules/v1` asserted on the result and report
- `scenario-policy/v1` and `scenario-report/v1` asserted on derived outputs

This protects propagation semantics while the engine evolves.
