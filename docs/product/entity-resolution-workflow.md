# Entity Resolution Workflow

## Purpose

Entity resolution turns client-specific counterparty records into reviewed links to canonical legal entities.

The first implemented methods are exact LEI matching and conservative fuzzy name matching.

## Current Flow

1. Counterparties are loaded with optional `provided_lei`.
2. Canonical legal entities are loaded from reference data or sample fixtures.
3. `POST /entity-resolution/jobs` runs a selected matching method.
4. The job creates `entity_match_candidate` records for exact LEI matches.
5. Analysts review candidates through `GET /entity-resolution/candidates`.
6. `POST /entity-resolution/candidates/{id}/approve` approves a candidate.
7. Approval marks the counterparty as matched and updates linked exposures with the resolved legal entity.
8. `POST /entity-resolution/candidates/{id}/reject` rejects a candidate without mutating exposures.
9. `POST /entity-resolution/candidates/{id}/do-not-merge` rejects the candidate and records a durable block.

## API Examples

```http
POST /entity-resolution/jobs
GET /entity-resolution/candidates?statuses=PROPOSED
POST /entity-resolution/candidates/{candidateId}/approve
POST /entity-resolution/candidates/{candidateId}/reject
POST /entity-resolution/candidates/{candidateId}/do-not-merge
GET /counterparties?statuses=REVIEW_REQUIRED,MATCHED
GET /assertions?assertionType=DO_NOT_MERGE
GET /audit-events?subjectType=MATCH_CANDIDATE
```

Exact LEI job:

```json
{
  "method": "EXACT_LEI",
  "tenantId": "00000000-0000-4000-8000-000000000001"
}
```

Conservative fuzzy-name job:

```json
{
  "method": "FUZZY_NAME_JURISDICTION",
  "tenantId": "00000000-0000-4000-8000-000000000001",
  "minimumScore": 0.92,
  "maxCandidatesPerCounterparty": 3
}
```

## Fuzzy Matching Guardrails

- Fuzzy matching only runs for counterparties without a provided LEI.
- The counterparty country must match the canonical entity jurisdiction.
- The default minimum score is `0.92`.
- At most three candidates are proposed per counterparty.
- Fuzzy candidates are always `PROPOSED`; they are never auto-approved.
- Approval is the only operation that mutates exposure resolution.
- Candidate explanations include original names, normalized names, score threshold, and jurisdiction evidence.
- `DO_NOT_MERGE` assertions prevent a blocked candidate pair from being recreated.
- Approval checks `DO_NOT_MERGE` again before mutating exposures.

## Review Safeguards

`DO_NOT_MERGE` exists for known false positives. It should be used when an analyst determines that an internal counterparty and canonical entity must not be linked, even if future matching runs produce a high score.

Stored assertion payload:

```json
{
  "internalCounterpartyId": "uuid",
  "candidateEntityId": "uuid",
  "reason": "Different legal entity; branch record requires separate handling."
}
```

Audit events are created for:

- match candidate approval
- match candidate rejection
- do-not-merge assertion

## Deliberate Limitations

- No address normalization yet.
- No `do not merge` assertion yet.
- No reviewer identity or RBAC enforcement yet.
- No candidate evidence table linkage yet.
- No automatic matching based only on fuzzy score.

These are next-step capabilities, not architectural gaps.
