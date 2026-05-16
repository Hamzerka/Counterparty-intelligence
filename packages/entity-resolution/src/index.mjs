import { createHash } from "node:crypto";

export async function runExactLeiResolution(repository, options = {}) {
  const tenantId = options.tenantId;
  const counterparties = await repository.listInternalCounterparties({
    tenantId,
    statuses: ["UNRESOLVED", "REVIEW_REQUIRED", "MATCHED"]
  });
  const entities = await repository.listEntities();
  const entitiesByLei = new Map(
    entities.filter((entity) => entity.lei).map((entity) => [entity.lei, entity])
  );

  const candidates = [];
  const skipped = [];

  for (const counterparty of counterparties) {
    if (!counterparty.providedLei) {
      skipped.push({
        counterpartyId: counterparty.id,
        reason: "missing_lei"
      });
      continue;
    }

    const entity = entitiesByLei.get(counterparty.providedLei);
    if (!entity) {
      skipped.push({
        counterpartyId: counterparty.id,
        reason: "lei_not_found",
        providedLei: counterparty.providedLei
      });
      continue;
    }

    candidates.push({
      id: deterministicUuid(
        `exact-lei:${counterparty.tenantId}:${counterparty.id}:${entity.id}`
      ),
      tenantId: counterparty.tenantId,
      internalCounterpartyId: counterparty.id,
      candidateEntityId: entity.id,
      matchMethod: "EXACT_LEI",
      score: 1,
      explanation: buildExactLeiExplanation(counterparty, entity),
      status: "PROPOSED"
    });
  }

  const upserted = await repository.upsertMatchCandidates(candidates);

  return {
    method: "EXACT_LEI",
    candidatesCreated: upserted.length,
    skippedCount: skipped.length,
    skipped
  };
}

export async function runConservativeFuzzyNameResolution(repository, options = {}) {
  const tenantId = options.tenantId;
  const minimumScore = Number(options.minimumScore ?? 0.92);
  const maxCandidatesPerCounterparty = Number(options.maxCandidatesPerCounterparty ?? 3);
  const counterparties = await repository.listInternalCounterparties({
    tenantId,
    statuses: ["UNRESOLVED", "REVIEW_REQUIRED"]
  });
  const entities = await repository.listEntities();
  const candidates = [];
  const skipped = [];

  for (const counterparty of counterparties) {
    if (counterparty.providedLei) {
      skipped.push({
        counterpartyId: counterparty.id,
        reason: "has_provided_lei"
      });
      continue;
    }

    const normalizedCounterpartyName = normalizeEntityName(counterparty.displayName);
    if (normalizedCounterpartyName.length < 6) {
      skipped.push({
        counterpartyId: counterparty.id,
        reason: "insufficient_normalized_name"
      });
      continue;
    }

    const scored = entities
      .filter((entity) => isCompatibleJurisdiction(counterparty, entity))
      .map((entity) => {
        const normalizedEntityName = normalizeEntityName(entity.legalName);
        const score = nameSimilarity(normalizedCounterpartyName, normalizedEntityName);
        return { entity, normalizedEntityName, score };
      })
      .filter((item) => item.score >= minimumScore)
      .sort((left, right) => right.score - left.score)
      .slice(0, maxCandidatesPerCounterparty);

    if (scored.length === 0) {
      skipped.push({
        counterpartyId: counterparty.id,
        reason: "no_candidate_above_threshold",
        minimumScore
      });
      continue;
    }

    for (const item of scored) {
      candidates.push({
        id: deterministicUuid(
          `fuzzy-name:${counterparty.tenantId}:${counterparty.id}:${item.entity.id}`
        ),
        tenantId: counterparty.tenantId,
        internalCounterpartyId: counterparty.id,
        candidateEntityId: item.entity.id,
        matchMethod: "FUZZY_NAME_JURISDICTION",
        score: Number(item.score.toFixed(4)),
        explanation: buildFuzzyNameExplanation({
          counterparty,
          entity: item.entity,
          normalizedCounterpartyName,
          normalizedEntityName: item.normalizedEntityName,
          score: Number(item.score.toFixed(4)),
          minimumScore
        }),
        status: "PROPOSED"
      });
    }
  }

  const upserted = await repository.upsertMatchCandidates(candidates);

  return {
    method: "FUZZY_NAME_JURISDICTION",
    minimumScore,
    maxCandidatesPerCounterparty,
    candidatesCreated: upserted.length,
    skippedCount: skipped.length,
    skipped
  };
}

function buildExactLeiExplanation(counterparty, entity) {
  return {
    explanationVersion: "match-explanation/v1",
    decisionQuestion: "Does this internal counterparty resolve to this legal entity?",
    providedLei: counterparty.providedLei,
    entityLei: entity.lei,
    counterpartyName: counterparty.displayName,
    entityName: entity.legalName,
    counterpartyJurisdiction: counterparty.country,
    entityJurisdiction: entity.jurisdiction,
    reason: "Internal counterparty provided LEI exactly matches canonical legal entity LEI.",
    signals: [
      {
        field: "LEI",
        result: "MATCH",
        weight: "PRIMARY",
        counterpartyValue: counterparty.providedLei,
        entityValue: entity.lei
      },
      {
        field: "NAME",
        result: counterparty.displayName === entity.legalName ? "MATCH" : "SUPPORTING",
        weight: "SUPPORTING",
        counterpartyValue: counterparty.displayName,
        entityValue: entity.legalName
      },
      {
        field: "JURISDICTION",
        result: counterparty.country && entity.jurisdiction && counterparty.country === entity.jurisdiction
          ? "MATCH"
          : "NOT_EVALUATED",
        weight: "SUPPORTING",
        counterpartyValue: counterparty.country ?? null,
        entityValue: entity.jurisdiction ?? null
      }
    ],
    missingAttributes: missingAttributes(counterparty, entity),
    conflicts: [],
    decisionControls: [
      "Approval resolves existing and future exposure attribution for this internal counterparty.",
      "Approval creates an ontology RESOLVED_TO claim linked to the match candidate.",
      "Reject or Do Not Merge should be used if the LEI is stale, mis-keyed, or belongs to a different legal entity."
    ]
  };
}

function buildFuzzyNameExplanation(input) {
  const { counterparty, entity, normalizedCounterpartyName, normalizedEntityName, score, minimumScore } = input;
  const jurisdictionMatches = counterparty.country && entity.jurisdiction && counterparty.country === entity.jurisdiction;
  return {
    explanationVersion: "match-explanation/v1",
    decisionQuestion: "Does this internal counterparty resolve to this legal entity?",
    counterpartyName: counterparty.displayName,
    entityName: entity.legalName,
    counterpartyJurisdiction: counterparty.country,
    entityJurisdiction: entity.jurisdiction,
    normalizedCounterpartyName,
    normalizedEntityName,
    minimumScore,
    reason:
      "Normalized names are highly similar and counterparty country matches entity jurisdiction. Candidate requires analyst approval.",
    signals: [
      {
        field: "NORMALIZED_NAME",
        result: score >= minimumScore ? "MATCH" : "BELOW_THRESHOLD",
        weight: "PRIMARY",
        score,
        threshold: minimumScore,
        counterpartyValue: normalizedCounterpartyName,
        entityValue: normalizedEntityName
      },
      {
        field: "JURISDICTION",
        result: jurisdictionMatches ? "MATCH" : "CONFLICT",
        weight: "REQUIRED",
        counterpartyValue: counterparty.country ?? null,
        entityValue: entity.jurisdiction ?? null
      },
      {
        field: "LEI",
        result: counterparty.providedLei ? "PRESENT_NOT_USED" : "MISSING",
        weight: "PRIMARY_IF_PRESENT",
        counterpartyValue: counterparty.providedLei ?? null,
        entityValue: entity.lei ?? null
      }
    ],
    missingAttributes: missingAttributes(counterparty, entity),
    conflicts: jurisdictionMatches
      ? []
      : [{
          field: "JURISDICTION",
          counterpartyValue: counterparty.country ?? null,
          entityValue: entity.jurisdiction ?? null
        }],
    decisionControls: [
      "Fuzzy candidates require human approval before exposure attribution changes.",
      "Approval creates an ontology RESOLVED_TO claim linked to the match candidate.",
      "Do Not Merge creates a durable assertion that suppresses this pair from future matching."
    ]
  };
}

function missingAttributes(counterparty, entity) {
  return [
    !counterparty.providedLei ? "counterparty.providedLei" : null,
    !counterparty.country ? "counterparty.country" : null,
    !entity.lei ? "entity.lei" : null,
    !entity.jurisdiction ? "entity.jurisdiction" : null
  ].filter(Boolean);
}

function deterministicUuid(value) {
  const hash = createHash("sha256").update(value).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32)
  ].join("-");
}

function isCompatibleJurisdiction(counterparty, entity) {
  if (!counterparty.country || !entity.jurisdiction) {
    return false;
  }
  return counterparty.country === entity.jurisdiction;
}

export function normalizeEntityName(name) {
  return String(name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => !LEGAL_FORM_TOKENS.has(token))
    .join(" ");
}

export function nameSimilarity(left, right) {
  if (!left || !right) {
    return 0;
  }
  if (left === right) {
    return 1;
  }

  const containment = containmentScore(left, right);
  const token = tokenJaccardScore(left, right);
  const edit = normalizedLevenshteinScore(left, right);

  return Math.max(containment, token * 0.98, edit);
}

function containmentScore(left, right) {
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  if (!longer.includes(shorter)) {
    return 0;
  }
  const ratio = shorter.length / longer.length;
  return ratio >= 0.72 ? 0.93 + ratio * 0.07 : 0;
}

function tokenJaccardScore(left, right) {
  const leftTokens = new Set(left.split(" ").filter(Boolean));
  const rightTokens = new Set(right.split(" ").filter(Boolean));
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size;
  return union === 0 ? 0 : intersection / union;
}

function normalizedLevenshteinScore(left, right) {
  const distance = levenshteinDistance(left, right);
  const maxLength = Math.max(left.length, right.length);
  return maxLength === 0 ? 1 : 1 - distance / maxLength;
}

function levenshteinDistance(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = Array.from({ length: right.length + 1 }, () => 0);

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
    }
    previous.splice(0, previous.length, ...current);
  }

  return previous[right.length];
}

const LEGAL_FORM_TOKENS = new Set([
  "ag",
  "bv",
  "co",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "limited",
  "llc",
  "llp",
  "ltd",
  "plc",
  "sa",
  "sas",
  "se",
  "spa",
  "srl",
  "the"
]);
