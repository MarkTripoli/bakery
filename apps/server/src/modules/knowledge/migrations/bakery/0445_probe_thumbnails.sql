alter table bakery.blob_probes
  add column thumbnail_status text,
  add column thumbnail_media_type text,
  add column thumbnail_width integer,
  add column thumbnail_height integer,
  add column thumbnail_bytes bytea,
  add constraint blob_probes_thumbnail_status_check
    check (thumbnail_status in ('ready', 'none')),
  add constraint blob_probes_thumbnail_shape_check
    check (
      (thumbnail_status = 'ready') = (
        thumbnail_bytes is not null and thumbnail_media_type is not null
        and thumbnail_width is not null and thumbnail_height is not null
      )
    ),
  add constraint blob_probes_thumbnail_size_check
    check (thumbnail_bytes is null or octet_length(thumbnail_bytes) <= 65536);

delete from bakery.blob_probes
  where status = 'described' and kind = 'image';
