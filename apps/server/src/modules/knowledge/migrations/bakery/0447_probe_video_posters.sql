delete from bakery.blob_probes
  where thumbnail_status is null
    and ((status = 'described' and kind = 'video')
      or (status = 'refused' and failure_code = 'too-large'));
