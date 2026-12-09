-- =============================================================================
-- Test fixture: the identity tables that authentication uses.
--
-- Copied from database/schema.sql (sections 1, 2, 5, 7, 8, and the functions
-- in section 3). The full schema needs PostGIS, which the embedded test
-- database does not ship, so only the tables this module reads and writes are
-- included. When database/schema.sql changes for these tables, update this file
-- in the same change.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS citext;

CREATE SCHEMA identity;
CREATE SCHEMA platform;

CREATE FUNCTION platform.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION platform.prevent_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'table %.% is append-only', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TABLE identity.roles (
  code         text        PRIMARY KEY,
  description  text        NOT NULL,
  CONSTRAINT ck_roles__code CHECK (code IN ('ADMIN', 'AGENT', 'OWNER', 'TENANT', 'VENDOR'))
);

CREATE TABLE identity.users (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 citext      NOT NULL,
  email_verified_at     timestamptz,
  password_hash         text        NOT NULL,
  full_name             text        NOT NULL,
  phone                 text,
  preferred_language    text        NOT NULL DEFAULT 'en',
  time_zone             text        NOT NULL DEFAULT 'Asia/Kolkata',
  status                text        NOT NULL DEFAULT 'PENDING_VERIFICATION',
  token_version         integer     NOT NULL DEFAULT 0,
  mfa_enabled           boolean     NOT NULL DEFAULT false,
  mfa_secret_encrypted  bytea,
  failed_login_count    smallint    NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  anonymized_at         timestamptz,
  version               integer     NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  CONSTRAINT ck_users__status
    CHECK (status IN ('PENDING_VERIFICATION', 'ACTIVE', 'LOCKED', 'DISABLED', 'ANONYMIZED')),
  CONSTRAINT ck_users__phone_e164
    CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT ck_users__failed_login_count CHECK (failed_login_count >= 0),
  CONSTRAINT ck_users__token_version CHECK (token_version >= 0),
  CONSTRAINT ck_users__version CHECK (version >= 1),
  CONSTRAINT ck_users__anonymized_consistent
    CHECK (status <> 'ANONYMIZED' OR anonymized_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_users__email_live ON identity.users (email) WHERE deleted_at IS NULL;

CREATE TABLE identity.user_roles (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL REFERENCES identity.users (id) ON DELETE RESTRICT,
  role_code           text        NOT NULL REFERENCES identity.roles (code) ON DELETE RESTRICT,
  granted_by_user_id  uuid        REFERENCES identity.users (id) ON DELETE RESTRICT,
  granted_at          timestamptz NOT NULL DEFAULT now(),
  revoked_at          timestamptz,
  revoked_by_user_id  uuid        REFERENCES identity.users (id) ON DELETE RESTRICT,
  CONSTRAINT ck_user_roles__revoked_consistent
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE UNIQUE INDEX uq_user_roles__active
  ON identity.user_roles (user_id, role_code) WHERE revoked_at IS NULL;

CREATE TABLE identity.refresh_tokens (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL REFERENCES identity.users (id) ON DELETE CASCADE,
  family_id           uuid        NOT NULL,
  token_hash          bytea       NOT NULL,
  issued_at           timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz,
  revoke_reason       text,
  replaced_by_id      uuid        REFERENCES identity.refresh_tokens (id) ON DELETE RESTRICT,
  user_agent          text,
  ip_address          inet,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_refresh_tokens__token_hash UNIQUE (token_hash),
  CONSTRAINT ck_refresh_tokens__token_hash_len CHECK (octet_length(token_hash) = 32),
  CONSTRAINT ck_refresh_tokens__revoke_reason CHECK (revoke_reason IS NULL OR revoke_reason IN
    ('ROTATED', 'LOGOUT', 'REUSE_DETECTED', 'PASSWORD_CHANGE', 'ADMIN_DISABLE')),
  CONSTRAINT ck_refresh_tokens__revoke_consistent
    CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  CONSTRAINT ck_refresh_tokens__user_agent_len CHECK (char_length(user_agent) <= 256),
  CONSTRAINT ck_refresh_tokens__not_self_replaced CHECK (replaced_by_id IS NULL OR replaced_by_id <> id)
);
CREATE INDEX ix_refresh_tokens__user_active ON identity.refresh_tokens (user_id, revoked_at);
CREATE INDEX ix_refresh_tokens__family ON identity.refresh_tokens (family_id);

CREATE TABLE identity.one_time_tokens (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES identity.users (id) ON DELETE CASCADE,
  purpose     text        NOT NULL,
  token_hash  bytea       NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  request_ip  inet,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_one_time_tokens__token_hash UNIQUE (token_hash),
  CONSTRAINT ck_one_time_tokens__token_hash_len CHECK (octet_length(token_hash) = 32),
  CONSTRAINT ck_one_time_tokens__purpose CHECK (purpose IN ('EMAIL_VERIFY', 'PASSWORD_RESET')),
  CONSTRAINT ck_one_time_tokens__expiry CHECK (expires_at > created_at),
  CONSTRAINT ck_one_time_tokens__used_after_created CHECK (used_at IS NULL OR used_at >= created_at)
);
CREATE INDEX ix_one_time_tokens__user ON identity.one_time_tokens (user_id);

-- Organizations. The region foreign key is omitted: this fixture has no property tables.
CREATE TABLE identity.organizations (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text        NOT NULL,
  org_type      text        NOT NULL,
  country_code  char(2)     NOT NULL,
  region_id     uuid,
  status        text        NOT NULL DEFAULT 'ACTIVE',
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CONSTRAINT ck_organizations__org_type CHECK (org_type IN ('AGENCY', 'BRANCH')),
  CONSTRAINT ck_organizations__status CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT ck_organizations__country_code CHECK (country_code ~ '^[A-Z]{2}$')
);

-- Invitations. The organization foreign key is omitted: this fixture has no organizations table.
CREATE TABLE identity.user_invitations (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email               citext      NOT NULL,
  role_code           text        NOT NULL REFERENCES identity.roles (code) ON DELETE RESTRICT,
  organization_id     uuid,
  invited_by_user_id  uuid        NOT NULL REFERENCES identity.users (id) ON DELETE RESTRICT,
  token_hash          bytea       NOT NULL,
  expires_at          timestamptz NOT NULL,
  accepted_at         timestamptz,
  revoked_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_invitations__token_hash UNIQUE (token_hash),
  CONSTRAINT ck_user_invitations__token_hash_len CHECK (octet_length(token_hash) = 32),
  CONSTRAINT ck_user_invitations__expiry CHECK (expires_at > created_at),
  CONSTRAINT ck_user_invitations__not_both CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);

CREATE TABLE identity.auth_events (
  id               bigint      GENERATED ALWAYS AS IDENTITY,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  user_id          uuid,
  event_type       text        NOT NULL,
  identifier_hash  bytea,
  ip_address       inet,
  user_agent       text,
  request_id       uuid,
  PRIMARY KEY (id, occurred_at),
  CONSTRAINT ck_auth_events__event_type CHECK (event_type IN (
    'LOGIN_SUCCESS', 'LOGIN_FAILURE', 'LOCKOUT', 'LOGOUT', 'REFRESH_REUSE_DETECTED',
    'PASSWORD_RESET_REQUESTED', 'PASSWORD_CHANGED', 'MFA_ENROLLED', 'MFA_FAILED')),
  CONSTRAINT ck_auth_events__user_agent_len CHECK (char_length(user_agent) <= 512)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE identity.auth_events_default PARTITION OF identity.auth_events DEFAULT;
CREATE INDEX ix_auth_events__user_time ON identity.auth_events (user_id, occurred_at);

CREATE TRIGGER trg_immutable_auth_events
  BEFORE UPDATE OR DELETE ON identity.auth_events
  FOR EACH ROW EXECUTE FUNCTION platform.prevent_mutation();

CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON identity.users
  FOR EACH ROW EXECUTE FUNCTION platform.set_updated_at();

INSERT INTO identity.roles (code, description) VALUES
  ('ADMIN',  'Administrator'),
  ('AGENT',  'Agent'),
  ('OWNER',  'Property owner'),
  ('TENANT', 'Tenant'),
  ('VENDOR', 'Vendor');
