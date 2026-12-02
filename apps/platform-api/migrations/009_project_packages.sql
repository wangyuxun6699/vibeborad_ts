CREATE TABLE platform_project_packages (
  id text PRIMARY KEY,
  metadata jsonb NOT NULL,
  archive bytea NOT NULL,
  image bytea,
  created_at timestamptz NOT NULL DEFAULT now()
);
