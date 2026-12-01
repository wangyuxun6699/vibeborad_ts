ALTER TABLE fleet_devices
  ADD COLUMN usb_ota_version text CHECK (usb_ota_version IS NULL OR usb_ota_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  ADD COLUMN usb_boot_confirmed boolean NOT NULL DEFAULT false;
