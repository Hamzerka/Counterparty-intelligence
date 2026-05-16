export async function runEntityShockScenario(repository, input = {}) {
  const entities = await repository.listEntities();
  const exposures = await repository.listExposures();
  const relationshipSets = await Promise.all(
    entities.map((entity) => repository.listEntityRelationships(entity.id))
  );
  const relationships = uniqueById(relationshipSets.flat());
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));

  const parameters = input.parameters ?? {};
  const startEntityIds = parameters.startEntityIds ?? [];
  const relationshipTypes = parameters.relationshipTypes ?? [
    "DIRECT_ACCOUNTING_PARENT",
    "ULTIMATE_ACCOUNTING_PARENT"
  ];
  const direction = parameters.direction ?? "BOTH";
  const maxDepth = Number(parameters.maxDepth ?? 2);
  const confidenceThreshold = Number(parameters.confidenceThreshold ?? 0);
  const policyId = input.policyId ?? input.policy?.policyId ?? "scenario-policy/default";
  const policyVersion = input.policyVersion ?? input.policy?.policyVersion ?? "scenario-policy/v1";

  const traversal = traverseRelationships({
    startEntityIds,
    relationships,
    relationshipTypes,
    direction,
    maxDepth,
    confidenceThreshold
  });

  const impactedEntityIds = new Set([
    ...startEntityIds,
    ...traversal.paths.map((path) => path.toEntityId)
  ]);
  const impactedExposures = exposures.filter((exposure) =>
    impactedEntityIds.has(exposure.resolvedEntityId)
  );
  const exposureByEntity = aggregateExposureByEntity(impactedExposures);

  return {
    scenarioName: input.name ?? "Entity shock scenario",
    shockType: input.shockType ?? "ENTITY",
    ruleVersion: "scenario-rules/v1",
    policyId,
    policyVersion,
    parameters: {
      startEntityIds,
      relationshipTypes,
      direction,
      maxDepth,
      confidenceThreshold
    },
    impactedEntities: [...impactedEntityIds].map((entityId) => ({
      entity: summarizeEntity(entitiesById.get(entityId), entityId),
      exposureAmount: exposureByEntity.get(entityId)?.amount ?? 0,
      exposureIds: exposureByEntity.get(entityId)?.exposureIds ?? [],
      impact: startEntityIds.includes(entityId) ? "DIRECT" : "PROPAGATED"
    })),
    impactedExposureAmount: impactedExposures.reduce(
      (sum, exposure) => sum + Number(exposure.amount),
      0
    ),
    impactedExposureIds: impactedExposures.map((exposure) => exposure.id),
    paths: traversal.paths.map((path) => ({
      ...path,
      fromEntity: summarizeEntity(entitiesById.get(path.fromEntityId), path.fromEntityId),
      toEntity: summarizeEntity(entitiesById.get(path.toEntityId), path.toEntityId)
    }))
  };
}

export async function buildScenarioReport(repository, result) {
  const paths = result?.paths ?? [];
  const impactEvidenceIds = uniqueValues(
    paths.flatMap((path) => [
      path.evidenceId,
      ...(path.steps ?? []).map((step) => step.evidenceId)
    ])
  );
  const exposureIds = new Set([
    ...(result?.impactedExposureIds ?? []),
    ...(result?.impactedEntities ?? []).flatMap((item) => item.exposureIds ?? [])
  ]);
  const exposures = (await repository.listExposures()).filter((exposure) =>
    exposureIds.has(exposure.id)
  );
  const exposureEvidenceIds = uniqueValues(exposures.map((exposure) => exposure.evidenceId));
  const evidence = await repository.listEvidence({
    ids: uniqueValues([...impactEvidenceIds, ...exposureEvidenceIds])
  });
  const pathClaims =
    typeof repository.listOntologyClaims === "function"
      ? await repository.listOntologyClaims({
          relatedResourceType: "ENTITY_RELATIONSHIP"
        })
      : [];
  const sourceRecords = await repository.listSourceRecords({
    ids: uniqueValues(evidence.map((item) => item.sourceRecordId))
  });
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const sourceRecordById = new Map(sourceRecords.map((item) => [item.id, item]));
  const claimsByRelationshipId = new Map(
    pathClaims
      .filter((claim) => claim.relatedResourceId)
      .map((claim) => [claim.relatedResourceId, claim])
  );

  return {
    scenarioName: result?.scenarioName ?? "Scenario",
    shockType: result?.shockType ?? "UNKNOWN",
    reportVersion: "scenario-report/v1",
    ruleVersion: result?.ruleVersion ?? "unknown",
    policyId: result?.policyId ?? "scenario-policy/default",
    policyVersion: result?.policyVersion ?? "scenario-policy/v1",
    parameters: result?.parameters ?? {},
    decisionContext: buildDecisionContext(result, exposures, paths, evidence),
    evidenceSummary: summarizeEvidence(evidence, impactEvidenceIds),
    limitations: [
      "Exposure amounts are not FX-normalized yet.",
      "Propagation follows the selected relationship types, direction, depth, and confidence threshold only.",
      "Relationship confidence reflects source record confidence; it is not a legal conclusion or default probability."
    ],
    impactedEntities: result?.impactedEntities ?? [],
    exposureDetails: exposures.map((exposure) => ({
      id: exposure.id,
      sourceSystem: exposure.sourceSystem,
      sourceRecordId: exposure.sourceRecordId,
      counterpartyId: exposure.counterpartyId,
      resolvedEntityId: exposure.resolvedEntityId,
      exposureType: exposure.exposureType,
      measure: exposure.measure,
      amount: exposure.amount,
      currency: exposure.currency,
      asOfDate: exposure.asOfDate,
      evidence: enrichEvidence(exposure.evidenceId, evidenceById, sourceRecordById)
    })),
    pathNarratives: paths.map((path) =>
      explainPath(path, evidenceById, claimsByRelationshipId)
    ),
    paths: paths.map((path) => ({
      ...path,
      claim: claimsByRelationshipId.get(path.relationshipId) ?? null,
      evidence: enrichEvidence(path.evidenceId, evidenceById, sourceRecordById),
      steps: (path.steps ?? []).map((step) => ({
        ...step,
        claim: claimsByRelationshipId.get(step.relationshipId) ?? null,
        evidence: enrichEvidence(step.evidenceId, evidenceById, sourceRecordById)
      }))
    }))
  };
}

function buildDecisionContext(result, exposures, paths, evidence) {
  const parameters = result?.parameters ?? {};
  const exposureCurrencies = uniqueValues(exposures.map((exposure) => exposure.currency));
  return {
    questionAnswered: "Which entities and exposure records are impacted by the selected entity shock traversal?",
    traversalBasis: {
      startEntityIds: parameters.startEntityIds ?? [],
      relationshipTypes: parameters.relationshipTypes ?? [],
      direction: parameters.direction ?? "BOTH",
      maxDepth: parameters.maxDepth ?? 2,
      confidenceThreshold: parameters.confidenceThreshold ?? 0
    },
    exposureBasis: {
      exposureCount: exposures.length,
      exposureIds: exposures.map((exposure) => exposure.id),
      currencies: exposureCurrencies,
      amountTreatment: exposureCurrencies.length > 1 ? "mixed_currency_not_normalized" : "native_currency"
    },
    evidenceBasis: {
      evidenceRecords: evidence.length,
      propagationPaths: paths.length
    }
  };
}

function explainPath(path, evidenceById, claimsByRelationshipId) {
  const evidence = evidenceById.get(path.evidenceId);
  const claim = claimsByRelationshipId.get(path.relationshipId);
  return {
    relationshipId: path.relationshipId,
    fromEntityId: path.fromEntityId,
    toEntityId: path.toEntityId,
    relationshipType: path.relationshipType,
    depth: path.depth,
    confidence: path.confidence ?? null,
    evidenceId: path.evidenceId ?? null,
    evidenceStatus: evidence ? "FOUND" : "MISSING",
    claimId: claim?.id ?? null,
    claimStatus: claim?.status ?? "MISSING",
    stepCount: path.steps?.length ?? 1,
    explanation: `${path.fromEntity?.legalName ?? path.fromEntityId} reaches ${path.toEntity?.legalName ?? path.toEntityId} through ${path.relationshipType} at depth ${path.depth}.`
  };
}

function traverseRelationships(input) {
  const relationshipTypes = new Set(input.relationshipTypes);
  const startEntityIds = new Set(input.startEntityIds);
  const visited = new Set(input.startEntityIds);
  const queue = [...input.startEntityIds].map((entityId) => ({
    entityId,
    depth: 0,
    path: []
  }));
  const paths = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.depth >= input.maxDepth) {
      continue;
    }

    const candidateEdges = input.relationships.filter(
      (relationship) =>
        relationshipTypes.has(relationship.relationshipType) &&
        Number(relationship.confidence ?? 0) >= input.confidenceThreshold &&
        edgeTouchesEntity(relationship, current.entityId, input.direction)
    );

    for (const edge of candidateEdges) {
      const nextEntityId = nextEntityForEdge(edge, current.entityId, input.direction);
      if (!nextEntityId || visited.has(nextEntityId)) {
        continue;
      }
      visited.add(nextEntityId);
      const pathStep = {
        relationshipId: edge.id,
        relationshipType: edge.relationshipType,
        fromEntityId: current.entityId,
        toEntityId: nextEntityId,
        sourceEntityId: edge.sourceEntityId,
        targetEntityId: edge.targetEntityId,
        confidence: edge.confidence ?? null,
        evidenceId: edge.evidenceId ?? null,
        source: edge.source
      };
      const nextPath = [...current.path, pathStep];
      paths.push({
        toEntityId: nextEntityId,
        depth: current.depth + 1,
        steps: nextPath,
        relationshipId: edge.id,
        relationshipType: edge.relationshipType,
        fromEntityId: current.entityId,
        confidence: edge.confidence ?? null,
        evidenceId: edge.evidenceId ?? null,
        source: edge.source
      });
      queue.push({ entityId: nextEntityId, depth: current.depth + 1, path: nextPath });
    }
  }

  return { paths, impactedCount: visited.size };
}

function edgeTouchesEntity(edge, entityId, direction) {
  if (direction === "OUTBOUND") {
    return edge.sourceEntityId === entityId;
  }
  if (direction === "INBOUND") {
    return edge.targetEntityId === entityId;
  }
  return edge.sourceEntityId === entityId || edge.targetEntityId === entityId;
}

function nextEntityForEdge(edge, entityId, direction) {
  if (direction === "OUTBOUND") {
    return edge.sourceEntityId === entityId ? edge.targetEntityId : null;
  }
  if (direction === "INBOUND") {
    return edge.targetEntityId === entityId ? edge.sourceEntityId : null;
  }
  if (edge.sourceEntityId === entityId) {
    return edge.targetEntityId;
  }
  if (edge.targetEntityId === entityId) {
    return edge.sourceEntityId;
  }
  return null;
}

function aggregateExposureByEntity(exposures) {
  const rows = new Map();
  for (const exposure of exposures) {
    const entityId = exposure.resolvedEntityId;
    const current = rows.get(entityId) ?? { amount: 0, exposureIds: [] };
    current.amount += Number(exposure.amount);
    current.exposureIds.push(exposure.id);
    rows.set(entityId, current);
  }
  return rows;
}

function summarizeEntity(entity, fallbackId) {
  if (!entity) {
    return {
      id: fallbackId,
      lei: null,
      legalName: fallbackId,
      jurisdiction: null
    };
  }
  return {
    id: entity.id,
    lei: entity.lei,
    legalName: entity.legalName,
    jurisdiction: entity.jurisdiction
  };
}

function uniqueById(items) {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

function uniqueValues(values) {
  return [...new Set(values.filter(Boolean))];
}

function enrichEvidence(evidenceId, evidenceById, sourceRecordById) {
  if (!evidenceId) {
    return null;
  }
  const evidence = evidenceById.get(evidenceId);
  if (!evidence) {
    return {
      id: evidenceId,
      status: "MISSING"
    };
  }
  return {
    id: evidence.id,
    status: "FOUND",
    sourceName: evidence.sourceName,
    sourceUri: evidence.sourceUri,
    extractHash: evidence.extractHash,
    observedAt: evidence.observedAt,
    reliabilityScore: evidence.reliabilityScore,
    sourceRecord: sourceRecordById.get(evidence.sourceRecordId) ?? null
  };
}

function summarizeEvidence(evidence, requestedEvidenceIds) {
  const foundIds = new Set(evidence.map((item) => item.id));
  const sourceCounts = new Map();
  for (const item of evidence) {
    sourceCounts.set(item.sourceName, (sourceCounts.get(item.sourceName) ?? 0) + 1);
  }

  return {
    requestedCount: requestedEvidenceIds.length,
    foundCount: evidence.length,
    missingEvidenceIds: requestedEvidenceIds.filter((id) => !foundIds.has(id)),
    sources: [...sourceCounts.entries()].map(([sourceName, count]) => ({ sourceName, count }))
  };
}
