#!/bin/bash
# Runs once, when the database is first created. Migrations own tables, grants and triggers.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -v owner_pw="$OWNER_PASSWORD" -v human_pw="$APP_HUMAN_PASSWORD" -v agent_pw="$APP_AGENT_PASSWORD" <<'SQL'
CREATE ROLE owner     LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE app_human LOGIN PASSWORD :'human_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE app_agent LOGIN PASSWORD :'agent_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE deal_pipeline OWNER owner;
REVOKE ALL ON DATABASE deal_pipeline, postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE deal_pipeline TO app_human, app_agent;
\connect deal_pipeline
ALTER SCHEMA public OWNER TO owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_human, app_agent;
SQL
# The superuser can only connect from inside the database container.
cat > "$PGDATA/pg_hba.conf" <<'HBA'
local all           postgres                      trust
host  deal_pipeline owner,app_human,app_agent samenet scram-sha-256
HBA
