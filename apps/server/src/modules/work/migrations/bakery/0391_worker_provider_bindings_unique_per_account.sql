alter table bakery.worker_provider_bindings
  drop constraint worker_provider_bindings_unique;

alter table bakery.worker_provider_bindings
  add constraint worker_provider_bindings_unique
    unique nulls not distinct (
      worker_host_id, component_key, provider, model_provider_account_id
    );
