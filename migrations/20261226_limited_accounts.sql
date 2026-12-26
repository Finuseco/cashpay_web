-- Comptes simples : profil complet = comptes sans plafond ; sinon solde plafonne a 100 USD / 100 EUR
-- (ou l'equivalent de 100 USD en devise nationale). Ne s'applique qu'aux comptes Client crees apres la date de mise en service.

CREATE OR REPLACE FUNCTION cashpay_profile_complete(p_user BIGINT) RETURNS BOOLEAN AS $$
DECLARE u RECORD; d RECORD; business BOOLEAN;
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user;
  IF NOT FOUND THEN RETURN TRUE; END IF;
  business := (u.account_type = 'business');
  IF COALESCE(TRIM(u.full_name),'') = '' OR COALESCE(TRIM(u.email),'') = '' OR COALESCE(TRIM(u.phone),'') = ''
     OR COALESCE(TRIM(u.country),'') = '' OR COALESCE(TRIM(u.province),'') = ''
     OR COALESCE(TRIM(u.city),'') = '' OR COALESCE(TRIM(u.address),'') = ''
     OR COALESCE(TRIM(u.profile_photo),'') = '' OR COALESCE(TRIM(u.signature_image),'') = '' THEN RETURN FALSE; END IF;
  IF NOT business AND (COALESCE(TRIM(u.first_name),'') = '' OR COALESCE(TRIM(u.last_name),'') = ''
     OR COALESCE(TRIM(u.gender),'') = '' OR u.birth_date IS NULL OR COALESCE(TRIM(u.birth_place),'') = ''
     OR COALESCE(TRIM(u.nationality),'') = '' OR COALESCE(TRIM(u.marital_status),'') = ''
     OR COALESCE(TRIM(u.profession),'') = '') THEN RETURN FALSE; END IF;
  SELECT id_type, id_number, id_front_image INTO d FROM user_documents WHERE user_id = p_user ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF COALESCE(TRIM(d.id_type),'') = '' OR COALESCE(TRIM(d.id_number),'') = '' OR COALESCE(TRIM(d.id_front_image),'') = '' THEN RETURN FALSE; END IF;
  RETURN TRUE;
END; $$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION cashpay_enforce_limited_wallet() RETURNS TRIGGER AS $$
DECLARE k TEXT; newv NUMERIC; oldv NUMERIC; cap NUMERIC; r NUMERIC; u RECORD; checked BOOLEAN := FALSE; limited BOOLEAN := FALSE;
BEGIN
  IF NEW.balances IS NULL THEN RETURN NEW; END IF;
  FOR k IN SELECT jsonb_object_keys(NEW.balances::jsonb) LOOP
    newv := COALESCE((NEW.balances::jsonb->>k)::numeric, 0);
    oldv := COALESCE((OLD.balances::jsonb->>k)::numeric, 0);
    IF newv > oldv THEN
      IF NOT checked THEN
        checked := TRUE;
        SELECT role, created_at INTO u FROM users WHERE id = NEW.user_id;
        IF FOUND THEN
          IF u.role = 'Client' AND u.created_at >= TIMESTAMPTZ '2026-12-27 00:00:00+00' THEN
            limited := NOT cashpay_profile_complete(NEW.user_id);
          END IF;
        END IF;
      END IF;
      IF limited THEN
        cap := 100;
        IF k NOT IN ('USD','EUR') THEN
          SELECT rate INTO r FROM exchange_rates WHERE country_code = UPPER(SUBSTR(NEW.id_wallet,1,2)) AND from_currency = 'USD' AND to_currency = k LIMIT 1;
          IF r IS NULL OR r <= 0 THEN CONTINUE; END IF;
          cap := 100 * r;
        END IF;
        IF newv > cap THEN
          RAISE EXCEPTION 'Votre compte est limité à 100 USD ou 100 EUR (ou l''équivalent en devise locale). Complétez votre profil (identité, photo, signature) pour augmenter votre plafond.';
        END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cashpay_limited_wallet ON wallets;
CREATE TRIGGER trg_cashpay_limited_wallet BEFORE UPDATE OF balances ON wallets
  FOR EACH ROW EXECUTE FUNCTION cashpay_enforce_limited_wallet();
