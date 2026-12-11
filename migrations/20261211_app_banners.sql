-- Bannières publicitaires / annonces / mises à jour affichées dans les applications Android et iOS.
CREATE TABLE IF NOT EXISTS app_banners (
  id            SERIAL PRIMARY KEY,
  placement     TEXT NOT NULL CHECK (placement IN ('update','agent_below','popup')),
  title         TEXT,
  message       TEXT,
  image_url     TEXT,
  link_url      TEXT,
  platform      TEXT NOT NULL DEFAULT 'all' CHECK (platform IN ('all','android','ios')),
  version_name  TEXT,
  version_code  INTEGER,
  force_update  BOOLEAN NOT NULL DEFAULT FALSE,
  dismissible   BOOLEAN NOT NULL DEFAULT TRUE,
  repeat_hours  INTEGER NOT NULL DEFAULT 24,
  priority      INTEGER NOT NULL DEFAULT 0,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  starts_at     TIMESTAMPTZ,
  ends_at       TIMESTAMPTZ,
  clicks        INTEGER NOT NULL DEFAULT 0,
  created_by    INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_app_banners_active ON app_banners (placement, active, ends_at);
