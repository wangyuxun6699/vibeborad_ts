ALTER TABLE fleet_devices
  ADD COLUMN usb_project_id text CHECK (usb_project_id IS NULL OR usb_project_id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  ADD COLUMN project_revision uuid NOT NULL DEFAULT gen_random_uuid();
