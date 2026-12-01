ALTER TABLE fleet_devices ADD COLUMN update_phase text
  CHECK (update_phase IS NULL OR update_phase IN ('claimed', 'downloading', 'starting'));
