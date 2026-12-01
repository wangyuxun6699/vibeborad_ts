CREATE TABLE fleet_devices (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  board_id text NOT NULL,
  hardware_id text NOT NULL,
  name text NOT NULL,
  running_version text NOT NULL,
  last_seen timestamptz NOT NULL DEFAULT now(),
  desired_id uuid,
  confirmed_id uuid,
  failed_id uuid,
  failure text,
  UNIQUE (board_id, hardware_id)
);
CREATE INDEX fleet_devices_owner ON fleet_devices(owner_id);

CREATE TABLE fleet_pairings (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  board_id text NOT NULL,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  device_id uuid UNIQUE REFERENCES fleet_devices(id)
);
CREATE INDEX fleet_pairings_expiry ON fleet_pairings(expires_at) WHERE device_id IS NULL;
CREATE INDEX fleet_pairings_pending_owner ON fleet_pairings(owner_id) WHERE device_id IS NULL;

CREATE TABLE fleet_releases (
  id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES fleet_devices(id),
  version text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  crc32 text NOT NULL,
  size integer NOT NULL CHECK (size > 0 AND size <= 4194304),
  image bytea NOT NULL CHECK (octet_length(image) = size),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, version),
  UNIQUE (device_id, id)
);
ALTER TABLE fleet_devices ADD FOREIGN KEY (id, desired_id) REFERENCES fleet_releases(device_id, id);
ALTER TABLE fleet_devices ADD FOREIGN KEY (id, confirmed_id) REFERENCES fleet_releases(device_id, id);
ALTER TABLE fleet_devices ADD FOREIGN KEY (id, failed_id) REFERENCES fleet_releases(device_id, id);
