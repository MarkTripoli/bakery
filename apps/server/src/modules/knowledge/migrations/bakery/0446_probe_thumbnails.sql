alter table bakery.blob_probes
  add column thumbnail_status text,
  add column thumbnail_media_type text,
  add column thumbnail_width integer,
  add column thumbnail_height integer,
  add column thumbnail_bytes bytea;

delete from bakery.blob_probes
  where status = 'described' and kind = 'image';
