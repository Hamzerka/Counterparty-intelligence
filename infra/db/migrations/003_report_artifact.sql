create table if not exists report_artifact (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  report_type text not null,
  schema_version text not null,
  title text not null,
  content_hash text not null,
  integrity jsonb not null,
  payload jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists idx_report_artifact_tenant_type
  on report_artifact(tenant_id, report_type, created_at desc);

create unique index if not exists idx_report_artifact_content_hash
  on report_artifact(tenant_id, content_hash);
