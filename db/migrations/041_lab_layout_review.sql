alter table ingest_documents add column if not exists review_pages jsonb;
alter table ingest_observations_raw add column if not exists source_location jsonb;
