CREATE TABLE fleet_console_sessions (
  device_id uuid PRIMARY KEY REFERENCES fleet_devices(id) ON DELETE CASCADE,
  id uuid UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  connected_at timestamptz
);
CREATE INDEX fleet_console_expiry ON fleet_console_sessions(expires_at);

CREATE TABLE fleet_console_chunks (
  session_id uuid NOT NULL REFERENCES fleet_console_sessions(id) ON DELETE CASCADE,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  message text NOT NULL CHECK (octet_length(message) BETWEEN 1 AND 2048),
  PRIMARY KEY (session_id, seq)
);
