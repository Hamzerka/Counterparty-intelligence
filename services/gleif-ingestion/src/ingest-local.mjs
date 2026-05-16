import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  RelationshipType,
  createEntityRelationship,
  createLegalEntity
} from "../../../packages/domain/src/index.mjs";
import { createRepository } from "../../../packages/persistence/src/index.mjs";

const level1Path = resolve(process.argv[2] ?? "data/reference/gleif-level1-sample.csv");
const level2Path = resolve(process.argv[3] ?? "data/reference/gleif-level2-relationships-sample.csv");
const repository = await createRepository();

const level1Rows = parseCsv(await readFile(level1Path, "utf8"));
const level2Rows = parseCsv(await readFile(level2Path, "utf8"));

const level1Result = await ingestLevel1(level1Rows, level1Path);
const level2Result = await ingestLevel2(level2Rows, level2Path);

console.log(
  JSON.stringify(
    {
      repository: repository.kind,
      level1File: level1Path,
      level2File: level2Path,
      legalEntitiesUpserted: level1Result.entities.length,
      relationshipsUpserted: level2Result.relationships.length,
      evidenceCreated: level1Result.evidence.length + level2Result.evidence.length,
      skippedRelationships: level2Result.skipped
    },
    null,
    2
  )
);

await repository.close();

async function ingestLevel1(rows, sourceUri) {
  const sourceRecords = [];
  const evidence = [];
  const entities = [];

  for (const row of rows) {
    const lei = pick(row, ["LEI", "lei"]);
    const legalName = pick(row, [
      "Entity.LegalName",
      "Entity.LegalName.Name",
      "LegalName",
      "Legal Name"
    ]);
    if (!lei || !legalName) {
      continue;
    }

    const rowHash = hashJson(row);
    const sourceRecordId = deterministicUuid(`gleif-level1-source:${lei}:${rowHash}`);
    const evidenceId = deterministicUuid(`gleif-level1-evidence:${lei}:${rowHash}`);
    const observedAt = pick(row, [
      "Registration.LastUpdateDate",
      "LastUpdateDate",
      "Registration.InitialRegistrationDate"
    ]);

    sourceRecords.push({
      id: sourceRecordId,
      tenantId: null,
      sourceName: "GLEIF Level 1",
      sourceType: "REFERENCE_DATA",
      externalRecordId: lei,
      rawPayload: row,
      observedAt: observedAt || null,
      payloadHash: rowHash
    });
    evidence.push({
      id: evidenceId,
      sourceRecordId,
      sourceName: "GLEIF Level 1",
      sourceUri,
      extractHash: rowHash,
      observedAt: observedAt || null,
      reliabilityScore: 0.98
    });
    entities.push(
      createLegalEntity({
        id: deterministicUuid(`legal-entity:lei:${lei}`),
        lei,
        legalName,
        jurisdiction: pick(row, [
          "Entity.LegalAddress.Country",
          "Entity.HeadquartersAddress.Country",
          "LegalAddress.Country",
          "Country"
        ]) || null,
        legalFormCode: pick(row, [
          "Entity.LegalForm.EntityLegalFormCode",
          "LegalForm.EntityLegalFormCode",
          "EntityLegalFormCode",
          "LegalForm"
        ]) || null,
        entityStatus: pick(row, ["Entity.EntityStatus", "EntityStatus"]) || "UNKNOWN"
      })
    );
  }

  await repository.insertSourceRecords(sourceRecords);
  await repository.upsertEvidence(evidence);
  await repository.upsertLegalEntities(entities);
  return { sourceRecords, evidence, entities };
}

async function ingestLevel2(rows, sourceUri) {
  const entities = await repository.listEntities();
  const entitiesByLei = new Map(entities.filter((entity) => entity.lei).map((entity) => [entity.lei, entity]));
  const sourceRecords = [];
  const evidence = [];
  const relationships = [];
  const skipped = [];

  for (const row of rows) {
    const startLei = pick(row, [
      "Relationship.StartNode.NodeID",
      "StartNode.NodeID",
      "StartNode",
      "StartLEI",
      "ChildLEI"
    ]);
    const endLei = pick(row, [
      "Relationship.EndNode.NodeID",
      "EndNode.NodeID",
      "EndNode",
      "EndLEI",
      "ParentLEI"
    ]);
    const gleifRelationshipType = pick(row, [
      "Relationship.RelationshipType",
      "RelationshipType"
    ]);
    const relationshipType = mapRelationshipType(gleifRelationshipType);

    if (!startLei || !endLei || !relationshipType) {
      skipped.push({ reason: "missing_required_fields", row });
      continue;
    }

    const startEntity = entitiesByLei.get(startLei);
    const endEntity = entitiesByLei.get(endLei);
    if (!startEntity || !endEntity) {
      skipped.push({ reason: "missing_entity_for_lei", startLei, endLei });
      continue;
    }

    const rowHash = hashJson(row);
    const sourceRecordId = deterministicUuid(`gleif-level2-source:${startLei}:${endLei}:${gleifRelationshipType}:${rowHash}`);
    const evidenceId = deterministicUuid(`gleif-level2-evidence:${startLei}:${endLei}:${gleifRelationshipType}:${rowHash}`);
    const observedAt = pick(row, ["Registration.LastUpdateDate", "LastUpdateDate"]);

    sourceRecords.push({
      id: sourceRecordId,
      tenantId: null,
      sourceName: "GLEIF Level 2 Relationship Record",
      sourceType: "REFERENCE_DATA",
      externalRecordId: `${startLei}:${endLei}:${gleifRelationshipType}`,
      rawPayload: row,
      observedAt: observedAt || null,
      payloadHash: rowHash
    });
    evidence.push({
      id: evidenceId,
      sourceRecordId,
      sourceName: "GLEIF Level 2 Relationship Record",
      sourceUri,
      extractHash: rowHash,
      observedAt: observedAt || null,
      reliabilityScore: 0.96
    });
    relationships.push(
      createEntityRelationship({
        id: deterministicUuid(`relationship:${startEntity.id}:${relationshipType}:${endEntity.id}`),
        sourceEntityId: startEntity.id,
        targetEntityId: endEntity.id,
        relationshipType,
        confidence: relationshipIsActive(row) ? 0.96 : 0.72,
        status: relationshipIsActive(row) ? "APPROVED" : "PROPOSED",
        validFrom: pick(row, ["Relationship.Period.StartDate", "RelationshipPeriod.StartDate"]) || null,
        validTo: pick(row, ["Relationship.Period.EndDate", "RelationshipPeriod.EndDate"]) || null,
        evidenceId,
        source: "GLEIF"
      })
    );
  }

  await repository.insertSourceRecords(sourceRecords);
  await repository.upsertEvidence(evidence);
  await repository.upsertRelationships(relationships);
  return { sourceRecords, evidence, relationships, skipped };
}

function mapRelationshipType(value) {
  const type = String(value ?? "").trim();
  const map = {
    IS_DIRECTLY_CONSOLIDATED_BY: RelationshipType.DIRECT_ACCOUNTING_PARENT,
    IS_ULTIMATELY_CONSOLIDATED_BY: RelationshipType.ULTIMATE_ACCOUNTING_PARENT,
    IS_INTERNATIONAL_BRANCH_OF: RelationshipType.INTERNATIONAL_BRANCH_OF,
    "IS_FUND-MANAGED_BY": RelationshipType.FUND_MANAGED_BY,
    IS_SUBFUND_OF: RelationshipType.SUB_FUND_OF,
    IS_FEEDER_TO: RelationshipType.FEEDER_TO
  };
  return map[type] ?? null;
}

function relationshipIsActive(row) {
  const status = pick(row, [
    "Relationship.RelationshipStatus",
    "RelationshipStatus",
    "Registration.RegistrationStatus"
  ]);
  return !status || ["ACTIVE", "PUBLISHED"].includes(status);
}

function pick(row, names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== "") {
      return row[name];
    }
  }
  return "";
}

function parseCsv(input) {
  const lines = input.trim().split(/\r?\n/);
  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).filter(Boolean).map((line) => {
    const values = splitCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function splitCsvLine(line) {
  const values = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      i += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  values.push(current);
  return values;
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

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

