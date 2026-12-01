CREATE TABLE platform_apps (
  id text PRIMARY KEY,
  title text NOT NULL,
  summary text NOT NULL
);

CREATE TABLE platform_releases (
  id text PRIMARY KEY,
  app_id text NOT NULL REFERENCES platform_apps(id),
  version text NOT NULL,
  board_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('runtime', 'native')),
  artifact_url text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (id, app_id, version, sha256, board_id)
);
CREATE INDEX platform_releases_app ON platform_releases(app_id, board_id);

CREATE TABLE platform_devices (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  name text NOT NULL,
  board_id text NOT NULL,
  UNIQUE (id, owner_id, board_id)
);
CREATE INDEX platform_devices_owner ON platform_devices(owner_id);

CREATE TABLE platform_installations (
  id text PRIMARY KEY,
  device_id text NOT NULL,
  owner_id text NOT NULL,
  board_id text NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key <> ''),
  requested_release_id text CHECK (requested_release_id = release_id),
  app_id text NOT NULL,
  release_id text NOT NULL,
  version text NOT NULL,
  sha256 text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','claimed','downloading','starting','succeeded','failed','rolled_back')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  error text,
  FOREIGN KEY (device_id, owner_id, board_id) REFERENCES platform_devices(id, owner_id, board_id),
  FOREIGN KEY (release_id, app_id, version, sha256, board_id) REFERENCES platform_releases(id, app_id, version, sha256, board_id),
  UNIQUE (device_id, idempotency_key)
);
CREATE UNIQUE INDEX platform_one_active_install ON platform_installations(device_id)
  WHERE status IN ('queued','claimed','downloading','starting');
