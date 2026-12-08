-- Agent global (rôle permanent, sans abonnement) + demandes de crédit déposées par un agent.
-- Exécuter la PREMIÈRE instruction seule (hors transaction), puis le reste.
DO $migration$
DECLARE role_type oid; type_kind "char"; base_type oid; enum_name text; enum_schema text;
BEGIN
 SELECT a.atttypid INTO role_type FROM pg_attribute a
 WHERE a.attrelid='users'::regclass AND a.attname='role' AND NOT a.attisdropped;
 IF role_type IS NULL THEN RAISE EXCEPTION 'Colonne users.role introuvable'; END IF;
 LOOP
  SELECT t.typtype,t.typbasetype INTO type_kind,base_type FROM pg_type t WHERE t.oid=role_type;
  EXIT WHEN type_kind<>'d';
  role_type:=base_type;
 END LOOP;
 IF type_kind='e' THEN
  SELECT t.typname,n.nspname INTO enum_name,enum_schema FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.oid=role_type;
  EXECUTE format('ALTER TYPE %I.%I ADD VALUE IF NOT EXISTS %L',enum_schema,enum_name,'GlobalAgent');
 END IF;
END
$migration$;
-- Valider cette requête avant de nommer un agent global.

-- Traçabilité : agent ayant déposé la demande de crédit pour le compte d'un client.
ALTER TABLE loans ADD COLUMN IF NOT EXISTS requested_by_agent_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_loans_requested_by_agent ON loans(requested_by_agent_id) WHERE requested_by_agent_id IS NOT NULL;
