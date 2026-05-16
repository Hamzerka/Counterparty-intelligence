import { createRepository } from "../packages/persistence/src/index.mjs";

const tenantId = process.env.DEFAULT_TENANT_ID ?? "00000000-0000-4000-8000-000000000001";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required for db:smoke.");
  process.exit(1);
}

const repository = await createRepository({ requireDatabase: true });

try {
  await repository.ensureTenant({ id: tenantId, name: "Smoke Test Tenant" });
  const [entities, counterparties, exposures, findings] = await Promise.all([
    repository.listEntities(),
    repository.listInternalCounterparties({ tenantId }),
    repository.listExposures(),
    repository.listDataQualityFindings({ tenantId })
  ]);

  console.log(
    JSON.stringify(
      {
        status: "ok",
        repository: repository.kind,
        tenantId,
        counts: {
          entities: entities.length,
          counterparties: counterparties.length,
          exposures: exposures.length,
          dataQualityFindings: findings.length
        }
      },
      null,
      2
    )
  );
} finally {
  await repository.close();
}
