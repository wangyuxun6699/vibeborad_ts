\set ON_ERROR_STOP on
\getenv ota_pw MGMT_OTA_PASSWORD
\getenv staff_pw MGMT_STAFF_PASSWORD
\getenv reader_pw MGMT_READER_PASSWORD
BEGIN;
SELECT format('CREATE ROLE vb_esplink LOGIN PASSWORD %L', :'ota_pw') WHERE NOT EXISTS
  (SELECT FROM pg_roles WHERE rolname = 'vb_esplink') \gexec
SELECT format('CREATE ROLE vb_ops_staff LOGIN PASSWORD %L', :'staff_pw') WHERE NOT EXISTS
  (SELECT FROM pg_roles WHERE rolname = 'vb_ops_staff') \gexec
SELECT format('CREATE ROLE vb_ops_reader LOGIN PASSWORD %L', :'reader_pw') WHERE NOT EXISTS
  (SELECT FROM pg_roles WHERE rolname = 'vb_ops_reader') \gexec
GRANT USAGE ON SCHEMA esplink TO vb_esplink, vb_ops_reader;
GRANT SELECT, INSERT ON esplink.firmware_releases TO vb_esplink;
GRANT USAGE ON SEQUENCE esplink.firmware_releases_id_seq TO vb_esplink;
GRANT SELECT ON esplink.devices, esplink.wechat_users TO vb_ops_reader;
GRANT USAGE ON SCHEMA device_ops TO vb_ops_staff;
GRANT SELECT, INSERT, UPDATE ON device_ops.staff_accounts TO vb_ops_staff;
GRANT USAGE ON SEQUENCE device_ops.staff_accounts_id_seq TO vb_ops_staff;
COMMIT;
