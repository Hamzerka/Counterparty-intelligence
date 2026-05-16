alter table audit_event
  add column if not exists previous_hash text,
  add column if not exists event_hash text;

create index if not exists idx_audit_event_hash
  on audit_event(event_hash);
