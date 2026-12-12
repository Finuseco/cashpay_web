-- Promotions de frais : pendant une promotion, les frais de transfert / retrait (et dépôt si coché)
-- sont plafonnés au taux de la promotion (1 % par défaut). Hors promotion, la grille fee_structures s'applique.
CREATE TABLE IF NOT EXISTS fee_promotions (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('manual','weekly','range')),
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  rate_percent NUMERIC(6,3) NOT NULL DEFAULT 1 CHECK (rate_percent >= 0 AND rate_percent <= 100),
  applies_to   TEXT[] NOT NULL DEFAULT ARRAY['transfer','withdrawal'],
  weekdays     SMALLINT[],                       -- 0 = dimanche … 6 = samedi (kind = weekly)
  start_time   TIME NOT NULL DEFAULT '00:00',    -- kind = weekly
  end_time     TIME NOT NULL DEFAULT '23:59:59',
  starts_at    TIMESTAMPTZ,                      -- kind = range ; manual : début facultatif
  ends_at      TIMESTAMPTZ,                      -- kind = range ; manual : fin facultative
  timezone     TEXT NOT NULL DEFAULT 'Africa/Kinshasa',
  created_by   INTEGER,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fee_promotions_active ON fee_promotions (active, kind);

-- Promotion de week-end prête à l'emploi (désactivée : l'administrateur l'active d'un clic).
INSERT INTO fee_promotions (name, kind, active, rate_percent, weekdays)
SELECT 'Promotion week-end (samedi et dimanche)', 'weekly', FALSE, 1, ARRAY[6,0]
WHERE NOT EXISTS (SELECT 1 FROM fee_promotions WHERE kind = 'weekly');
