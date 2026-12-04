create index run_input_folders_files_idx
  on bakery.run_input_folders using gin (files jsonb_path_ops);
