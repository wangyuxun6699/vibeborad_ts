CREATE SCHEMA esplink;
CREATE SCHEMA device_ops;

-- EspLink's release model. Channels are private to one device/installation pair.
CREATE TABLE esplink.firmware_releases (
  id serial PRIMARY KEY,
  board_type text NOT NULL, channel varchar(32) NOT NULL,
  version varchar(64) NOT NULL, artifact_url text NOT NULL, sha256 varchar(128) NOT NULL,
  size_bytes integer, is_active boolean NOT NULL DEFAULT true, force_update boolean NOT NULL DEFAULT false,
  release_notes text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (board_type, channel, version)
);

-- Stable numeric user IDs for the device-ops read model. Browser credentials stay private.
CREATE TABLE esplink.fleet_owners (
  id serial PRIMARY KEY, owner_id text NOT NULL UNIQUE, created_at timestamptz NOT NULL
);
INSERT INTO esplink.fleet_owners(owner_id, created_at)
SELECT d.owner_id, min(coalesce(p.expires_at - interval '15 minutes', d.last_seen))
FROM fleet_devices d LEFT JOIN fleet_pairings p ON p.device_id = d.id GROUP BY d.owner_id;
ALTER TABLE platform_devices ADD COLUMN registered_at timestamptz NOT NULL DEFAULT now();
INSERT INTO esplink.fleet_owners(owner_id, created_at)
SELECT 'platform:' || owner_id, min(registered_at) FROM platform_devices GROUP BY owner_id;
CREATE FUNCTION esplink.register_fleet_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO esplink.fleet_owners(owner_id, created_at)
  VALUES (CASE WHEN TG_TABLE_NAME = 'platform_devices' THEN 'platform:' ELSE '' END || NEW.owner_id, now())
  ON CONFLICT (owner_id) DO NOTHING;
  RETURN NEW;
END
$$;
CREATE TRIGGER register_fleet_owner AFTER INSERT OR UPDATE OF owner_id ON fleet_devices
FOR EACH ROW EXECUTE FUNCTION esplink.register_fleet_owner();
CREATE TRIGGER register_platform_owner AFTER INSERT OR UPDATE OF owner_id ON platform_devices
FOR EACH ROW EXECUTE FUNCTION esplink.register_fleet_owner();

CREATE VIEW esplink.wechat_users AS
SELECT id, NULL::text AS nickname, created_at FROM esplink.fleet_owners;
CREATE VIEW esplink.devices AS
SELECT CASE WHEN d.hardware_id ~ '^[0-9a-f]{12}$'
  THEN upper(regexp_replace(d.hardware_id, '(..)(?=.)', '\1:', 'g')) ELSE d.hardware_id END AS mac_address,
  d.name, d.board_id AS board_type, d.running_version AS firmware,
  coalesce(p.expires_at - interval '15 minutes', d.last_seen) AS created_at,
  p.expires_at - interval '15 minutes' AS paired_at, o.id AS wechat_user_id
FROM fleet_devices d JOIN esplink.fleet_owners o USING(owner_id)
LEFT JOIN fleet_pairings p ON p.device_id = d.id
UNION ALL
SELECT 'platform:' || d.id, d.name, d.board_id, latest.version, d.registered_at, d.registered_at, o.id
FROM platform_devices d JOIN esplink.fleet_owners o ON o.owner_id = 'platform:' || d.owner_id
LEFT JOIN LATERAL (
  SELECT version FROM platform_installations WHERE device_id = d.id AND status = 'succeeded'
  ORDER BY updated_at DESC LIMIT 1
) latest ON true;

CREATE TABLE device_ops.staff_accounts (
  id serial PRIMARY KEY, username varchar(64) NOT NULL UNIQUE, display_name varchar(100),
  password_hash varchar(255) NOT NULL, role varchar(20) NOT NULL DEFAULT 'operator',
  is_active boolean NOT NULL DEFAULT true, session_version integer NOT NULL DEFAULT 0,
  last_login_at timestamp(3), created_at timestamp(3) NOT NULL DEFAULT now(),
  updated_at timestamp(3) NOT NULL DEFAULT now()
);
