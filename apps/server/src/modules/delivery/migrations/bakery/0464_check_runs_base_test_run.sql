alter table bakery.check_runs
  add column base_test_ran boolean not null default false,
  add column base_test_exit_code integer;
