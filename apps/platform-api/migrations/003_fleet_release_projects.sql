ALTER TABLE fleet_releases ADD COLUMN project_id text
  CHECK (project_id IS NULL OR project_id ~ '^[a-z0-9][a-z0-9_-]{0,79}$');
