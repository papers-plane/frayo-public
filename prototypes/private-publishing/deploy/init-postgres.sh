#!/usr/bin/env bash
set -euo pipefail
psql --no-psqlrc -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv app_password FRAYO_DB_PASSWORD
CREATE ROLE frayo_app LOGIN PASSWORD :'app_password';
CREATE DATABASE frayo_proto_staging OWNER frayo_app;
REVOKE ALL ON DATABASE frayo_proto_staging FROM PUBLIC;
SQL
