-- Initial relational schema outline.
-- This is not yet migration-ready; it defines the first durable storage boundaries.

create table tenant (
  id uuid primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table legal_entity (
  id uuid primary key,
  lei text unique,
  legal_name text not null,
  jurisdiction char(2),
  legal_form_code text,
  entity_status text not null default 'UNKNOWN',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table source_record (
  id uuid primary key,
  tenant_id uuid references tenant(id),
  source_name text not null,
  source_type text not null,
  external_record_id text,
  raw_payload jsonb not null,
  observed_at timestamptz,
  ingested_at timestamptz not null default now(),
  payload_hash text
);

create table evidence (
  id uuid primary key,
  source_record_id uuid references source_record(id),
  source_name text not null,
  source_uri text,
  extract_hash text,
  observed_at timestamptz,
  ingested_at timestamptz not null default now(),
  reliability_score numeric(5,4)
);

create table identifier (
  id uuid primary key,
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

create index idx_identifier_type_value
  on identifier(identifier_type, identifier_value);

create table internal_counterparty (
  id uuid primary key,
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

create table entity_match_candidate (
  id uuid primary key,
  tenant_id uuid not null references tenant(id),
  internal_counterparty_id uuid not null references internal_counterparty(id),
  candidate_entity_id uuid not null references legal_entity(id),
  match_method text not null,
  score numeric(5,4) not null,
  explanation jsonb not null,
  status text not null default 'PROPOSED',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table entity_relationship (
  id uuid primary key,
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

create index idx_entity_relationship_source
  on entity_relationship(source_entity_id, relationship_type);

create index idx_entity_relationship_target
  on entity_relationship(target_entity_id, relationship_type);

create table instrument (
  id uuid primary key,
  issuer_entity_id uuid references legal_entity(id),
  isin text,
  instrument_type text,
  name text,
  currency char(3),
  maturity_date date,
  created_at timestamptz not null default now()
);

create table exposure (
  id uuid primary key,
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
  created_at timestamptz not null default now()
);

create index idx_exposure_entity_date
  on exposure(resolved_entity_id, as_of_date);

create table assertion (
  id uuid primary key,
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

create table scenario (
  id uuid primary key,
  tenant_id uuid not null references tenant(id),
  name text not null,
  shock_type text not null,
  parameters jsonb not null,
  rule_version text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table scenario_result (
  id uuid primary key,
  scenario_id uuid not null references scenario(id),
  impacted_entity_id uuid references legal_entity(id),
  impact_type text not null,
  confidence numeric(5,4),
  propagation_path jsonb not null,
  exposure_impact jsonb not null,
  created_at timestamptz not null default now()
);

