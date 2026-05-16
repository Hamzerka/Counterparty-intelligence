create extension if not exists pgcrypto;

create table if not exists tenant (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists legal_entity (
  id uuid primary key default gen_random_uuid(),
  lei text unique,
  legal_name text not null,
  jurisdiction char(2),
  legal_form_code text,
  entity_status text not null default 'UNKNOWN',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists source_record (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references tenant(id),
  source_name text not null,
  source_type text not null,
  external_record_id text,
  raw_payload jsonb not null,
  observed_at timestamptz,
  ingested_at timestamptz not null default now(),
  payload_hash text
);

create table if not exists evidence (
  id uuid primary key default gen_random_uuid(),
  source_record_id uuid references source_record(id),
  source_name text not null,
  source_uri text,
  extract_hash text,
  observed_at timestamptz,
  ingested_at timestamptz not null default now(),
  reliability_score numeric(5,4)
);

create table if not exists identifier (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid references legal_entity(id),
  source_record_id uuid references source_record(id),
  identifier_type text not null,
  identifier_value text not null,
  issuing_authority text,
  confidence numeric(5,4),
  valid_from date,
  valid_to date,
  evidence_id uuid references evidence(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_identifier_type_value
  on identifier(identifier_type, identifier_value);

create table if not exists internal_counterparty (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  source_system text not null,
  source_record_id text not null,
  display_name text not null,
  country char(2),
  address text,
  provided_lei text,
  status text not null default 'UNRESOLVED',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, source_system, source_record_id)
);

create table if not exists entity_match_candidate (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  internal_counterparty_id uuid not null references internal_counterparty(id),
  candidate_entity_id uuid not null references legal_entity(id),
  match_method text not null,
  score numeric(5,4) not null,
  explanation jsonb not null,
  status text not null default 'PROPOSED',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  unique (tenant_id, internal_counterparty_id, candidate_entity_id, match_method)
);

create table if not exists entity_relationship (
  id uuid primary key default gen_random_uuid(),
  source_entity_id uuid not null references legal_entity(id),
  target_entity_id uuid not null references legal_entity(id),
  relationship_type text not null,
  ownership_percentage numeric(9,6),
  confidence numeric(5,4),
  status text not null default 'PROPOSED',
  valid_from date,
  valid_to date,
  evidence_id uuid references evidence(id),
  source text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_entity_relationship_source
  on entity_relationship(source_entity_id, relationship_type);

create index if not exists idx_entity_relationship_target
  on entity_relationship(target_entity_id, relationship_type);

create table if not exists instrument (
  id uuid primary key default gen_random_uuid(),
  issuer_entity_id uuid references legal_entity(id),
  isin text,
  instrument_type text,
  name text,
  currency char(3),
  maturity_date date,
  created_at timestamptz not null default now()
);

create table if not exists exposure (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  source_system text not null,
  source_record_id text not null,
  internal_counterparty_id uuid references internal_counterparty(id),
  resolved_entity_id uuid references legal_entity(id),
  instrument_id uuid references instrument(id),
  exposure_type text not null,
  exposure_measure text not null,
  amount numeric(24,6) not null,
  currency char(3) not null,
  as_of_date date not null,
  evidence_id uuid references evidence(id),
  created_at timestamptz not null default now(),
  unique (tenant_id, source_system, source_record_id)
);

create index if not exists idx_exposure_entity_date
  on exposure(resolved_entity_id, as_of_date);

create table if not exists assertion (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  subject_type text not null,
  subject_id uuid not null,
  assertion_type text not null,
  payload jsonb not null,
  asserted_by uuid,
  review_status text not null default 'PENDING',
  evidence_id uuid references evidence(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_assertion_subject
  on assertion(tenant_id, subject_type, subject_id, assertion_type);

create table if not exists ontology_claim (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references tenant(id),
  subject_type text not null,
  subject_id uuid not null,
  predicate text not null,
  object_type text not null,
  object_id uuid not null,
  assertion_kind text not null,
  confidence numeric(5,4),
  status text not null default 'ACTIVE',
  valid_from date,
  valid_to date,
  evidence_id uuid references evidence(id),
  source_record_id uuid references source_record(id),
  rule_id text,
  related_resource_type text,
  related_resource_id uuid,
  explanation jsonb not null default '{}'::jsonb,
  created_by uuid,
  reviewed_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (related_resource_type, related_resource_id, predicate)
);

create index if not exists idx_ontology_claim_subject
  on ontology_claim(subject_type, subject_id, predicate);

create index if not exists idx_ontology_claim_object
  on ontology_claim(object_type, object_id, predicate);

create table if not exists audit_event (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  actor_id uuid,
  event_type text not null,
  subject_type text not null,
  subject_id uuid not null,
  payload jsonb not null,
  previous_hash text,
  event_hash text,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_event_subject
  on audit_event(tenant_id, subject_type, subject_id, created_at desc);

create table if not exists scenario (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null,
  shock_type text not null,
  parameters jsonb not null,
  rule_version text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists scenario_result (
  id uuid primary key default gen_random_uuid(),
  scenario_id uuid not null references scenario(id),
  impacted_entity_id uuid references legal_entity(id),
  impact_type text not null,
  confidence numeric(5,4),
  propagation_path jsonb not null,
  exposure_impact jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists investigation_case (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  case_type text not null,
  title text not null,
  status text not null default 'OPEN',
  priority text not null default 'MEDIUM',
  subject_type text,
  subject_id uuid,
  scenario_id uuid references scenario(id),
  claim_ids uuid[] not null default '{}',
  exposure_ids uuid[] not null default '{}',
  owner text,
  disposition text,
  control_override jsonb,
  notes jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_investigation_case_status
  on investigation_case(tenant_id, status, priority, created_at desc);

create index if not exists idx_investigation_case_subject
  on investigation_case(subject_type, subject_id);

create table if not exists import_job (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  import_type text not null,
  source_name text not null,
  status text not null default 'PENDING',
  summary jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_import_job_tenant_status
  on import_job(tenant_id, status, created_at desc);

create table if not exists data_quality_finding (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  rule_id text not null,
  finding_type text not null,
  severity text not null,
  blocking boolean not null default false,
  subject_type text not null,
  subject_id text not null,
  title text not null,
  message text not null,
  evidence_ids uuid[] not null default '{}',
  related_entity_ids uuid[] not null default '{}',
  related_exposure_ids uuid[] not null default '{}',
  related_claim_ids uuid[] not null default '{}',
  related_import_job_id uuid references import_job(id),
  status text not null default 'OPEN',
  payload jsonb not null default '{}'::jsonb,
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_data_quality_tenant_priority
  on data_quality_finding(tenant_id, status, severity, blocking, observed_at desc);

create index if not exists idx_data_quality_subject
  on data_quality_finding(subject_type, subject_id);
