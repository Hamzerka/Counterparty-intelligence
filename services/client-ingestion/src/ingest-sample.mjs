import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createExposure } from "../../../packages/domain/src/index.mjs";
import { createRepository } from "../../../packages/persistence/src/index.mjs";

const counterpartiesPath = resolve("data/samples/counterparties.csv");
const exposuresPath = resolve("data/samples/exposures.csv");
const tenantId = "00000000-0000-4000-8000-000000000001";
const repository = await createRepository();

const counterparties = parseCsv(await readFile(counterpartiesPath, "utf8"));
const exposures = parseCsv(await readFile(exposuresPath, "utf8"));

const counterpartiesBySourceId = new Map(
  counterparties.map((row) => [row.source_record_id, row])
);

const legalEntities = await repository.listEntities();
const entitiesByLei = new Map(legalEntities.filter((entity) => entity.lei).map((entity) => [entity.lei, entity]));

const normalizedCounterparties = counterparties.map((counterparty) => ({
  id: deterministicUuid(`counterparty:${counterparty.source_system}:${counterparty.source_record_id}`),
  tenantId,
  sourceSystem: counterparty.source_system,
  sourceRecordId: counterparty.source_record_id,
  displayName: counterparty.display_name,
  country: counterparty.country || null,
  address: counterparty.address || null,
  providedLei: counterparty.provided_lei || null,
  status:
    counterparty.provided_lei && entitiesByLei.has(counterparty.provided_lei)
      ? "MATCHED"
      : "REVIEW_REQUIRED"
}));

const normalizedCounterpartiesBySourceId = new Map(
  normalizedCounterparties.map((counterparty) => [counterparty.sourceRecordId, counterparty])
);

const enrichedExposures = exposures.map((exposure) => {
  const counterparty = counterpartiesBySourceId.get(exposure.counterparty_source_record_id);
  const normalizedCounterparty = normalizedCounterpartiesBySourceId.get(
    exposure.counterparty_source_record_id
  );
  const resolvedEntity = counterparty?.provided_lei
    ? entitiesByLei.get(counterparty.provided_lei)
    : null;
  return {
    id: deterministicUuid(`exposure:${exposure.source_system}:${exposure.source_record_id}`),
    tenantId,
    sourceSystem: exposure.source_system,
    sourceRecordId: exposure.source_record_id,
    counterpartySourceRecordId: exposure.counterparty_source_record_id,
    counterpartyId: normalizedCounterparty?.id ?? null,
    counterpartyName: counterparty?.display_name ?? null,
    providedLei: counterparty?.provided_lei || null,
    resolvedEntityId: resolvedEntity?.id ?? null,
    exposureType: exposure.exposure_type,
    exposureMeasure: exposure.exposure_measure,
    amount: Number(exposure.amount),
    currency: exposure.currency,
    asOfDate: exposure.as_of_date,
    resolutionStatus: counterparty?.provided_lei ? "LEI_PROVIDED" : "REVIEW_REQUIRED"
  };
});

const normalizedExposures = enrichedExposures.map((exposure) =>
  createExposure({
    id: exposure.id,
    tenantId: exposure.tenantId,
    sourceSystem: exposure.sourceSystem,
    sourceRecordId: exposure.sourceRecordId,
    counterpartyId: exposure.counterpartyId,
    resolvedEntityId: exposure.resolvedEntityId,
    exposureType: exposure.exposureType,
    measure: exposure.exposureMeasure,
    amount: exposure.amount,
    currency: exposure.currency,
    asOfDate: exposure.asOfDate
  })
);

await repository.ensureTenant({ id: tenantId, name: "Sample Tenant" });
await repository.insertInternalCounterparties(normalizedCounterparties);
await repository.insertExposures(normalizedExposures);

const summary = enrichedExposures.reduce(
  (acc, exposure) => {
    acc.totalAmount += exposure.amount;
    acc.byResolutionStatus[exposure.resolutionStatus] =
      (acc.byResolutionStatus[exposure.resolutionStatus] ?? 0) + 1;
    return acc;
  },
  { totalAmount: 0, byResolutionStatus: {} }
);

console.log(
  JSON.stringify(
    {
      counterpartiesLoaded: counterparties.length,
      exposuresLoaded: exposures.length,
      referenceEntitiesAvailable: legalEntities.length,
      repository: repository.kind,
      summary,
      enrichedExposures
    },
    null,
    2
  )
);

await repository.close();

function parseCsv(input) {
  const lines = input.trim().split(/\r?\n/);
  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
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
