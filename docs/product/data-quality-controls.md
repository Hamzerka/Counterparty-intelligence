# Data Quality Controls

The data quality layer is a deterministic control surface for decision readiness. It does not repair data, infer missing facts, or hide uncertainty. It produces auditable findings that explain why an exposure, scenario, claim, or case may not be reliable enough for a high-stakes decision.

## Initial Control Rules

| Rule | Purpose | Severity | Blocking behavior |
| --- | --- | --- | --- |
| `dq/unresolved-exposure/v1` | Flags exposures that cannot be attributed to a resolved legal entity. | `WARNING` or `HIGH` | Blocks when exposure amount is at or above the configured high-value threshold. |
| `dq/counterparty-review-required/v1` | Flags internal counterparties still awaiting entity resolution review. | `WARNING` | Non-blocking. |
| `dq/provided-lei-not-found/v1` | Flags source-provided LEIs missing from the loaded reference entity set. | `WARNING` or `HIGH` | Blocks when linked exposure is high value. |
| `dq/invalid-lei/v1` | Flags legal entity or counterparty LEIs that fail ISO 17442 format/checksum validation. | `WARNING` or `HIGH` | Blocks for invalid reference entity LEIs and high-value counterparty exposure. |
| `dq/low-confidence-claim/v1` | Flags ontology claims below the configured confidence threshold. | `WARNING` | Non-blocking. |
| `dq/import-failed/v1` | Flags failed client/reference imports. | `HIGH` | Blocking because coverage may be incomplete. |
| `dq/missing-evidence-claim/v1` | Flags observed ontology claims with no evidence or source record link. | `HIGH` | Blocking because lineage is absent. |
| `dq/source-stale/v1` | Flags source records older than the configured freshness threshold. | `WARNING` | Non-blocking in the first policy version. |
| `dq/duplicate-exposure/v1` | Flags exposure records with duplicate attribution, measure, amount, currency, and as-of date. | `WARNING` or `HIGH` | Blocks when combined duplicate exposure is high value. |
| `dq/stale-exposure-asof/v1` | Flags exposure records whose as-of date is older than the configured freshness threshold. | `WARNING` | Non-blocking in the first policy version. |
| `dq/mixed-currency-aggregation/v1` | Flags exposure groups containing multiple currencies. | `WARNING` | Non-blocking; explains that raw totals are not FX-normalized. |
| `dq/missing-fx-policy/v1` | Flags mixed-currency exposure groups when no FX policy is configured. | `WARNING` or `HIGH` | Blocks when the mixed-currency raw total is high value. |
| `dq/lei-registration-status/v1` | Flags GLEIF Level 1 LEI registration statuses other than `ISSUED`. | `WARNING` or `HIGH` | Blocks when linked exposure is high value. |
| `dq/inactive-legal-entity/v1` | Flags legal entities whose lifecycle status is not `ACTIVE`. | `WARNING` or `HIGH` | Blocks when linked exposure is high value. |
| `dq/expired-relationship/v1` | Flags ownership/reference relationships whose validity period has ended. | `HIGH` | Blocking because expired relationships should not support current propagation. |

## Finding Contract

Each finding is persisted with:

- stable rule ID and finding ID
- tenant, subject type, and subject ID
- severity, blocking flag, status, and observed timestamp
- related exposure, claim, entity, import job, and evidence IDs
- human-readable title and message
- rule payload for thresholds, source identifiers, and supporting values

This lets the UI show blockers in dashboards, scenario reports, and case packets, while preserving a machine-readable audit record.

## Product Semantics

`decisionReady = true` only means no currently persisted blocking findings exist for the evaluated scope. It is not a credit approval, legal opinion, sanctions screening result, or assurance that the source data is complete.

Every data-quality run resolves a policy object and attaches `policyId`, `policyVersion`, and `ruleVersion` to each finding. The default policy is `default-risk-controls` / `dq-policy/v1`, but callers may supply tenant-specific thresholds for materiality, confidence, freshness, and FX policy.

Materiality supports both a global `highValueThreshold` and an `exposureTypeThresholds` map. Type-specific thresholds are normalized by exposure type, for example `DEPOSIT`, `DERIVATIVE`, `RECEIVABLE`, or `PAYABLE`, and fall back to the global threshold when no type override exists. Mixed exposure groups use the most conservative applicable threshold.

FX policy metadata is explicit. A policy may include `fxPolicyId`, `fxPolicyVersion`, `fxRateSource`, and `fxRateSetId`. Mixed-currency groups remain blocked when no FX policy is configured; when a policy is supplied, findings and aggregation outputs carry the policy identifiers so reviewers can verify rate coverage and version.

The first implementation runs checks on demand through `POST /data-quality/checks`. A production deployment should also run checks automatically after imports, entity resolution changes, ontology claim updates, and scheduled reference data refreshes.

## Expected Evolution

Near-term controls should add currency normalization rates and material changes in ownership paths.

Longer term, these findings should feed approval policies: for example, block case closure when high-value exposure is unresolved, require dual review for low-confidence ownership chains above a materiality threshold, and require explicit analyst disposition for stale reference evidence.
