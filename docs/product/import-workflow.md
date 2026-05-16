# Import Workflow

The import workflow lets a user load client-owned counterparty and exposure data without editing seed files.

## Current Scope

The first import path supports two CSV files:

- counterparties
- exposures

The API validates both files before mutating data. If validation fails, the import job is persisted as `FAILED` with row-level errors and no rows are ingested.

## Counterparty Columns

```csv
source_system,source_record_id,display_name,country,address,provided_lei
```

Required:

- `source_system`
- `source_record_id`
- `display_name`

## Exposure Columns

```csv
source_system,source_record_id,counterparty_source_record_id,exposure_type,exposure_measure,amount,currency,as_of_date
```

Required:

- `source_system`
- `source_record_id`
- `counterparty_source_record_id`
- `exposure_type`
- `exposure_measure`
- `amount`
- `currency`
- `as_of_date`

## API

```http
GET /imports
POST /imports/client-csv
```

`POST /imports/client-csv` accepts JSON:

```json
{
  "sourceName": "client-upload",
  "counterpartiesCsv": "source_system,source_record_id,...",
  "exposuresCsv": "source_system,source_record_id,..."
}
```

## Ingestion Behavior

- Counterparties with a provided LEI that matches a reference entity are marked `MATCHED`.
- Counterparties without a matching LEI are marked `REVIEW_REQUIRED`.
- Exposures are linked to the imported counterparty and resolved legal entity when possible.
- Import job history appears in the UI and contributes to dashboard readiness.

## Current Limitations

- CSVs are validated as full batches, not streamed.
- There is no row-level partial ingest yet.
- Exposure amounts are not FX-normalized.
- File contents are sent as JSON text rather than multipart uploads.
