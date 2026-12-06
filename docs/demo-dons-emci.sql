-- =====================================================================================
-- Démo du module Dons — ministère EMCI (base LOCALE uniquement)            06/12/2026
-- =====================================================================================
-- Ajoute au jeu EMCI (docs/shephr/seed-emci-structures-sandbox.sql du backend) :
--   * 4 trésoriers, un par niveau : assemblée Akwa, ville Douala, région Littoral, nation Cameroun ;
--   * 5 fidèles (4 avec un historique de dons, 1 sans aucun don pour déclarer en direct) ;
--   * des déclarations de septembre à décembre 2026, en EUR : vérifiées et « à vérifier ».
-- Mot de passe de tous les comptes : password123!  (même hash BCrypt que le seed EMCI)
-- Identifiants : comptes b5000000-…-0000000000d1..d9 ; dons rattachés à ces seuls comptes.
-- Rejouable : la purge en tête efface d'abord tout ce que ce script a créé.
--
-- Lancer :
--   PSQL="/Users/Shared/Previously Relocated Items 7/Security/Applications/Postgres.app/Contents/Versions/17/bin/psql"
--   "$PSQL" -h localhost -U postgres -d cmfipraise -v ON_ERROR_STOP=1 -f docs/demo-dons-emci.sql
-- Pour seulement TOUT EFFACER : jouer le bloc « Purge » ci-dessous, seul.
-- =====================================================================================

BEGIN;

-- ------------------------------------------------------------------ Purge (rejouable)
DELETE FROM don_declaration_line l USING don_declaration d
 WHERE l.declaration_id = d.id AND d.user_id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';
DELETE FROM don_donation WHERE user_id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';
DELETE FROM don_declaration WHERE user_id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';
DELETE FROM don_treasurer_assignment WHERE user_id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';
DELETE FROM t_user_notification WHERE user_id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';
DELETE FROM t_user WHERE id::text LIKE 'b5000000-0000-0000-0000-0000000000d_';

-- ------------------------------------------------------------------ Comptes
-- Repères : ministère EMCI b0…0001 ; Cameroun b1…0001 ; Littoral b2…0001 ; Douala b3…0001 ;
-- Akwa b4…0001 (dirigeant b5…000e) ; Bonabéri b4…0002 (b5…000f) ; Edéa Centre b4…0003 (b5…0010).
INSERT INTO t_user (id, email, username, password, full_name, language, active, super_admin,
                    ministry_id, supervisor_id, goal_role, goal_unit_id, donation_role, donation_unit_id)
SELECT v.id::uuid, v.login, v.login,
       '$2a$12$Gv4IxjmzD9YqnLw92V2/6OC5vndtx2J3I8HxiA7HzeFRMT3bXjSNq',
       v.name, 'FR', TRUE, FALSE,
       'b0000000-0000-0000-0000-000000000001', v.sup::uuid,
       'MEMBRE', v.unit::uuid, 'MEMBRE', v.unit::uuid
FROM (VALUES
  -- trésoriers (fidèles, la fonction vient de don_treasurer_assignment)
  ('b5000000-0000-0000-0000-0000000000d1', 'tresorier.akwa@emci.dev',     'Thérèse Trésorière Akwa',   'b4000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-00000000000e'),
  ('b5000000-0000-0000-0000-0000000000d2', 'tresorier.douala@emci.dev',   'Théo Trésorier Douala',     'b4000000-0000-0000-0000-000000000002', 'b5000000-0000-0000-0000-00000000000f'),
  ('b5000000-0000-0000-0000-0000000000d3', 'tresorier.littoral@emci.dev', 'Tania Trésorière Littoral', 'b4000000-0000-0000-0000-000000000003', 'b5000000-0000-0000-0000-000000000010'),
  ('b5000000-0000-0000-0000-0000000000d4', 'tresorier.cameroun@emci.dev', 'Thomas Trésorier Cameroun', 'b4000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-00000000000e'),
  -- fidèles donateurs
  ('b5000000-0000-0000-0000-0000000000d5', 'donateur.akwa1@emci.dev',     'Daniel Donateur Akwa',      'b4000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-00000000000e'),
  ('b5000000-0000-0000-0000-0000000000d6', 'donateur.akwa2@emci.dev',     'Diane Donatrice Akwa',      'b4000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-00000000000e'),
  ('b5000000-0000-0000-0000-0000000000d7', 'donateur.bonaberi@emci.dev',  'Bertrand Donateur Bonabéri','b4000000-0000-0000-0000-000000000002', 'b5000000-0000-0000-0000-00000000000f'),
  ('b5000000-0000-0000-0000-0000000000d8', 'donateur.edea@emci.dev',      'Esther Donatrice Edéa',     'b4000000-0000-0000-0000-000000000003', 'b5000000-0000-0000-0000-000000000010'),
  -- fidèle SANS aucun don : déclaration en direct pendant la démo
  ('b5000000-0000-0000-0000-0000000000d9', 'nouveau.akwa@emci.dev',       'Nina Nouvelle Akwa',        'b4000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-00000000000e')
) AS v(id, login, name, unit, sup);

-- ------------------------------------------------------------------ Trésoriers (périmètre = sous-arbre)
-- Nommés « par » le secrétariat EMCI (b5…0001), qui est le rôle habilité (avec le super-admin).
INSERT INTO don_treasurer_assignment (id, user_id, node_id, ministry_id, active, created_by_id)
SELECT gen_random_uuid(), v.u::uuid, v.n::uuid, 'b0000000-0000-0000-0000-000000000001', TRUE,
       'b5000000-0000-0000-0000-000000000001'
FROM (VALUES
  ('b5000000-0000-0000-0000-0000000000d1', 'b4000000-0000-0000-0000-000000000001'),  -- assemblée Akwa
  ('b5000000-0000-0000-0000-0000000000d2', 'b3000000-0000-0000-0000-000000000001'),  -- ville Douala
  ('b5000000-0000-0000-0000-0000000000d3', 'b2000000-0000-0000-0000-000000000001'),  -- région Littoral
  ('b5000000-0000-0000-0000-0000000000d4', 'b1000000-0000-0000-0000-000000000001')   -- nation Cameroun
) AS v(u, n);

-- ------------------------------------------------------------------ Déclarations
-- Même écriture que DeclarationServiceImpl.materialize : une don_declaration, puis pour chaque
-- rubrique un don_donation + une don_declaration_line ; declared_total = Σ des lignes.
CREATE FUNCTION pg_temp.demo_decl(p_user uuid, p_date date, p_verifier uuid, p_lines jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_decl uuid := gen_random_uuid();
  v_unit uuid;
  v_min  uuid := 'b0000000-0000-0000-0000-000000000001';
  v_line jsonb;
  v_don  uuid;
  v_cat  uuid;
  v_created timestamptz := p_date + time '19:30';
BEGIN
  SELECT donation_unit_id INTO v_unit FROM t_user WHERE id = p_user;
  INSERT INTO don_declaration (id, user_id, unit_id, ministry_id, donation_date, declared_total,
                               currency, status, verified_by_id, verified_at, created_at)
  VALUES (v_decl, p_user, v_unit, v_min, p_date,
          (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(p_lines) l),
          'EUR',
          CASE WHEN p_verifier IS NULL THEN 'DECLARE' ELSE 'VERIFIE' END,
          p_verifier,
          CASE WHEN p_verifier IS NULL THEN NULL ELSE v_created + interval '2 days' END,
          v_created);
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    SELECT id INTO STRICT v_cat FROM don_category WHERE ministry_id = v_min AND code = v_line->>'cat';
    v_don := gen_random_uuid();
    INSERT INTO don_donation (id, user_id, unit_id, amount, currency, category, donation_date, note,
                              created_at, ministry_id, category_id, declaration_id)
    VALUES (v_don, p_user, v_unit, (v_line->>'amount')::numeric, 'EUR', v_line->>'cat', p_date,
            v_line->>'note', v_created, v_min, v_cat, v_decl);
    INSERT INTO don_declaration_line (id, declaration_id, donation_id, category_id, category, amount, note, created_at)
    VALUES (gen_random_uuid(), v_decl, v_don, v_cat, v_line->>'cat', (v_line->>'amount')::numeric,
            v_line->>'note', v_created);
  END LOOP;
END $$;

-- Raccourcis lisibles
--   d1 Thérèse (trés. Akwa)  d2 Théo (trés. Douala)  d3 Tania (trés. Littoral)  d4 Thomas (trés. Cameroun)
--   d5 Daniel (Akwa)  d6 Diane (Akwa)  d7 Bertrand (Bonabéri)  d8 Esther (Edéa)
DO $$
DECLARE
  d1 uuid := 'b5000000-0000-0000-0000-0000000000d1'; d2 uuid := 'b5000000-0000-0000-0000-0000000000d2';
  d3 uuid := 'b5000000-0000-0000-0000-0000000000d3'; d4 uuid := 'b5000000-0000-0000-0000-0000000000d4';
  d5 uuid := 'b5000000-0000-0000-0000-0000000000d5'; d6 uuid := 'b5000000-0000-0000-0000-0000000000d6';
  d7 uuid := 'b5000000-0000-0000-0000-0000000000d7'; d8 uuid := 'b5000000-0000-0000-0000-0000000000d8';
BEGIN
  -- Daniel (Akwa) : un don par mois, vérifiés par Thérèse, décembre à vérifier
  PERFORM pg_temp.demo_decl(d5, '2026-09-06', d1, '[{"cat":"dime","amount":150},{"cat":"offrande","amount":20}]');
  PERFORM pg_temp.demo_decl(d5, '2026-10-04', d1, '[{"cat":"dime","amount":150},{"cat":"offrande","amount":25},{"cat":"mission","amount":30}]');
  PERFORM pg_temp.demo_decl(d5, '2026-11-01', d1, '[{"cat":"dime","amount":150},{"cat":"offrande","amount":20}]');
  PERFORM pg_temp.demo_decl(d5, '2026-12-06', NULL, '[{"cat":"dime","amount":150},{"cat":"offrande","amount":30},{"cat":"special","amount":50,"note":"Conférence de Noël"}]');
  -- Diane (Akwa) : dons ponctuels, dont un projet bâtiment ; novembre et décembre à vérifier
  PERFORM pg_temp.demo_decl(d6, '2026-09-13', d1, '[{"cat":"dime","amount":90},{"cat":"batiment","amount":200,"note":"Projet de salle"}]');
  PERFORM pg_temp.demo_decl(d6, '2026-10-18', d1, '[{"cat":"dime","amount":90}]');
  PERFORM pg_temp.demo_decl(d6, '2026-11-22', NULL, '[{"cat":"dime","amount":90},{"cat":"offrande","amount":15}]');
  PERFORM pg_temp.demo_decl(d6, '2026-12-01', NULL, '[{"cat":"mission","amount":40}]');
  -- Thérèse (trésorière Akwa) : un don qu'elle a vérifié elle-même (auto-vérification, D0-4)
  PERFORM pg_temp.demo_decl(d1, '2026-10-11', d1, '[{"cat":"dime","amount":120},{"cat":"offrande","amount":10}]');
  PERFORM pg_temp.demo_decl(d1, '2026-11-15', NULL, '[{"cat":"dime","amount":120}]');
  -- Thomas (trésorier Cameroun, fidèle d'Akwa)
  PERFORM pg_temp.demo_decl(d4, '2026-11-08', d1, '[{"cat":"dime","amount":200},{"cat":"mission","amount":100}]');
  -- Bertrand (Bonabéri) : vérifié par Théo (trésorier de la ville Douala)
  PERFORM pg_temp.demo_decl(d7, '2026-09-20', d2, '[{"cat":"dime","amount":110},{"cat":"offrande","amount":10}]');
  PERFORM pg_temp.demo_decl(d7, '2026-10-25', d2, '[{"cat":"dime","amount":110},{"cat":"batiment","amount":50}]');
  PERFORM pg_temp.demo_decl(d7, '2026-11-29', NULL, '[{"cat":"dime","amount":110},{"cat":"autre","amount":25,"note":"Repas fraternel"}]');
  -- Théo (trésorier Douala, fidèle de Bonabéri)
  PERFORM pg_temp.demo_decl(d2, '2026-10-04', d2, '[{"cat":"dime","amount":130}]');
  -- Esther (Edéa) : hors de la ville Douala — visible du trésorier Littoral, PAS de celui de Douala
  PERFORM pg_temp.demo_decl(d8, '2026-09-27', d3, '[{"cat":"dime","amount":80},{"cat":"offrande","amount":10}]');
  PERFORM pg_temp.demo_decl(d8, '2026-11-02', d3, '[{"cat":"dime","amount":80},{"cat":"mission","amount":20}]');
  PERFORM pg_temp.demo_decl(d8, '2026-12-03', NULL, '[{"cat":"dime","amount":80},{"cat":"special","amount":30,"note":"Conférence de Noël"}]');
  -- Tania (trésorière Littoral, fidèle d'Edéa)
  PERFORM pg_temp.demo_decl(d3, '2026-11-01', d3, '[{"cat":"dime","amount":100},{"cat":"offrande","amount":20}]');
END $$;

COMMIT;
