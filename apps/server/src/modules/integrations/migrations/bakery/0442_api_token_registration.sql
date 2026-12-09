alter table bakery.integration_app_registrations
  alter column client_secret_id drop not null,
  alter column registered_by drop not null;
