-- ============================================================================
-- RMS — Stage 2 Post-Execution Read-Only Schema Verification Queries
-- Target Project: jaaekqbtaogejedyzyje (schema: rms)
-- Usage: Run in Supabase SQL Editor AFTER 001_initial_pg_schema.sql commits.
-- Safety: STRICTLY READ-ONLY SELECT queries; modifies ZERO objects or rows.
-- ============================================================================

WITH expected_tables(tbl) AS (
  VALUES
    ('schema_migrations'),
    ('roles'), ('role_permissions'), ('staff'), ('staff_sessions'),
    ('restaurant_settings'), ('restaurant_tables'), ('table_qr_tokens'), ('table_merges'),
    ('food_categories'), ('menu_items'), ('menu_item_sizes'), ('menu_item_addons'),
    ('customer_sessions'), ('orders'), ('order_items'), ('chef_assignments'),
    ('order_requests'), ('order_request_history'), ('order_activity_logs'),
    ('bills'), ('bill_orders'), ('discounts'), ('payment_configs'),
    ('payments'), ('payment_verifications'), ('receipts'), ('financial_adjustments'),
    ('reservations'), ('reservation_status_history'), ('reservation_table_assignments'),
    ('ingredients'), ('inventory_movements'), ('low_stock_alerts'),
    ('customer_reviews'), ('menu_item_ratings'),
    ('notifications'), ('audit_logs'), ('offline_sync_records'), ('daily_sequences')
),
actual_tables AS (
  SELECT c.relname AS tbl, c.relrowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'rms' AND c.relkind = 'r'
),
explicit_indexes AS (
  SELECT c.relname AS idx_name, i.indisunique
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_index i ON i.indexrelid = c.oid
  WHERE n.nspname = 'rms'
    AND c.relkind = 'i'
    AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = c.oid)
),
rms_constraints AS (
  SELECT con.conname, con.contype, con.confdeltype, rel.relname AS table_name
  FROM pg_constraint con
  JOIN pg_namespace n ON n.oid = con.connamespace
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE n.nspname = 'rms'
),
rms_policies AS (
  SELECT tablename, policyname, cmd, roles::text AS roles_txt, qual, with_check
  FROM pg_policies
  WHERE schemaname = 'rms'
),
rms_triggers AS (
  SELECT t.tgname, c.relname AS table_name, p.proname
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE n.nspname = 'rms' AND NOT t.tgisinternal
),
rms_functions AS (
  SELECT
    p.oid,
    p.proname,
    p.prosecdef,
    COALESCE(array_to_string(p.proconfig, ', '), '') AS proconfig_txt
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'rms'
),
rms_schema_acl AS (
  SELECT
    CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee,
    acl.privilege_type
  FROM pg_namespace n
  CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n'::"char", n.nspowner))) AS acl
  LEFT JOIN pg_roles r ON r.oid = acl.grantee
  WHERE n.nspname = 'rms'
),
bad_public_grants AS (
  -- Schema-level privileges on rms granted to PUBLIC, anon, authenticated, or service_role
  SELECT grantee, 'SCHEMA rms' AS object_name, privilege_type
  FROM rms_schema_acl
  WHERE grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
  UNION ALL
  -- Table/relation-level privileges in rms granted to PUBLIC, anon, authenticated, or service_role
  SELECT
    CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee,
    c.relname AS object_name,
    acl.privilege_type
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(
    COALESCE(
      c.relacl,
      acldefault(CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner)
    )
  ) AS acl
  LEFT JOIN pg_roles r ON r.oid = acl.grantee
  WHERE n.nspname = 'rms'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
    AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated', 'service_role'))
  UNION ALL
  -- Column-level privileges in rms granted to PUBLIC, anon, authenticated, or service_role
  SELECT
    CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee,
    c.relname || '.' || a.attname AS object_name,
    acl.privilege_type
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
  LEFT JOIN pg_roles r ON r.oid = acl.grantee
  WHERE n.nspname = 'rms'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND a.attacl IS NOT NULL
    AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated', 'service_role'))
  UNION ALL
  -- Routine/function privileges in rms granted to PUBLIC, anon, authenticated, service_role, or rms_app
  SELECT
    CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee,
    p.proname AS object_name,
    acl.privilege_type
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f'::"char", p.proowner))) AS acl
  LEFT JOIN pg_roles r ON r.oid = acl.grantee
  WHERE n.nspname = 'rms'
    AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated', 'service_role', 'rms_app'))
),
immutable_cascade_fks AS (
  SELECT
    rel.relname AS child_table,
    con.conname,
    con.confdeltype
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = rel.relnamespace
  WHERE n.nspname = 'rms'
    AND con.contype = 'f'
    AND rel.relname IN (
      'audit_logs', 'order_activity_logs', 'payment_verifications',
      'receipts', 'inventory_movements', 'reservation_status_history',
      'order_request_history'
    )
    AND con.confdeltype = 'c' -- 'c' = CASCADE
),
immutable_bad_privs AS (
  SELECT table_name, privilege_type
  FROM information_schema.table_privileges
  WHERE table_schema = 'rms'
    AND grantee = 'rms_app'
    AND table_name IN (
      'audit_logs', 'order_activity_logs', 'payment_verifications',
      'receipts', 'inventory_movements', 'reservation_status_history',
      'order_request_history'
    )
    AND privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
  UNION ALL
  SELECT table_name, privilege_type
  FROM information_schema.column_privileges
  WHERE table_schema = 'rms'
    AND grantee = 'rms_app'
    AND table_name IN (
      'audit_logs', 'order_activity_logs', 'payment_verifications',
      'receipts', 'inventory_movements', 'reservation_status_history',
      'order_request_history'
    )
    AND privilege_type IN ('UPDATE', 'REFERENCES')
),
role_perm_privs AS (
  SELECT array_agg(privilege_type ORDER BY privilege_type)::text AS privs
  FROM information_schema.table_privileges
  WHERE table_schema = 'rms' AND table_name = 'role_permissions' AND grantee = 'rms_app'
),
daily_seq_upd_cols AS (
  SELECT array_agg(column_name ORDER BY column_name)::text AS cols
  FROM information_schema.column_privileges
  WHERE table_schema = 'rms' AND table_name = 'daily_sequences' AND grantee = 'rms_app' AND privilege_type = 'UPDATE'
),
bill_order_privs AS (
  SELECT
    (SELECT array_agg(privilege_type ORDER BY privilege_type)::text
     FROM information_schema.table_privileges
     WHERE table_schema = 'rms' AND table_name = 'bill_orders' AND grantee = 'rms_app') AS tbl_privs,
    (SELECT array_agg(column_name ORDER BY column_name)::text
     FROM information_schema.column_privileges
     WHERE table_schema = 'rms' AND table_name = 'bill_orders' AND grantee = 'rms_app' AND privilege_type = 'INSERT') AS ins_cols
),
fin_adj_privs AS (
  SELECT
    (SELECT array_agg(privilege_type ORDER BY privilege_type)::text
     FROM information_schema.table_privileges
     WHERE table_schema = 'rms' AND table_name = 'financial_adjustments' AND grantee = 'rms_app') AS tbl_privs,
    (SELECT array_agg(column_name ORDER BY column_name)::text
     FROM information_schema.column_privileges
     WHERE table_schema = 'rms' AND table_name = 'financial_adjustments' AND grantee = 'rms_app' AND privilege_type = 'UPDATE') AS upd_cols
),
schema_mig_privs AS (
  SELECT array_agg(privilege_type ORDER BY privilege_type)::text AS privs
  FROM information_schema.table_privileges
  WHERE table_schema = 'rms' AND table_name = 'schema_migrations' AND grantee = 'rms_app'
),
rms_app_membership_audit AS (
  SELECT
    (SELECT count(*)
     FROM pg_auth_members m
     JOIN pg_roles mem ON mem.oid = m.member
     WHERE mem.rolname = 'rms_app') AS member_of_count,
    (SELECT count(*)
     FROM pg_auth_members m
     JOIN pg_roles tgt ON tgt.oid = m.roleid
     JOIN pg_roles holder ON holder.oid = m.member
     WHERE tgt.rolname = 'rms_app'
       AND holder.rolname NOT IN ('postgres', 'supabase_admin')) AS bad_holders_count,
    (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres' AND rolsuper = true)
     OR EXISTS (
       SELECT 1
       FROM pg_auth_members m
       JOIN pg_roles tgt ON tgt.oid = m.roleid
       JOIN pg_roles holder ON holder.oid = m.member
       WHERE tgt.rolname = 'rms_app'
         AND holder.rolname = 'postgres'
         AND m.admin_option = true
     )) AS postgres_can_manage
)
SELECT check_name, observed, expected,
       CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS status
FROM (
  -- 1. All 40 expected tables present
  SELECT
    '01_expected_40_tables' AS check_name,
    format('count=%s missing=%s extra=%s',
      (SELECT count(*) FROM actual_tables),
      (SELECT count(*) FROM expected_tables e WHERE NOT EXISTS (SELECT 1 FROM actual_tables a WHERE a.tbl = e.tbl)),
      (SELECT count(*) FROM actual_tables a WHERE NOT EXISTS (SELECT 1 FROM expected_tables e WHERE e.tbl = a.tbl))
    ) AS observed,
    'count=40 missing=0 extra=0' AS expected,
    (SELECT count(*) FROM actual_tables) = 40
      AND NOT EXISTS (SELECT 1 FROM expected_tables e WHERE NOT EXISTS (SELECT 1 FROM actual_tables a WHERE a.tbl = e.tbl))
      AND NOT EXISTS (SELECT 1 FROM actual_tables a WHERE NOT EXISTS (SELECT 1 FROM expected_tables e WHERE e.tbl = a.tbl)) AS passed

  UNION ALL
  -- 2. RLS enabled on all 40 tables
  SELECT
    '02_rls_enabled_all_40_tables',
    format('enabled=%s disabled=%s',
      (SELECT count(*) FROM actual_tables WHERE relrowsecurity = true),
      (SELECT count(*) FROM actual_tables WHERE relrowsecurity = false)
    ),
    'enabled=40 disabled=0',
    (SELECT count(*) FROM actual_tables WHERE relrowsecurity = true) = 40
      AND (SELECT count(*) FROM actual_tables WHERE relrowsecurity = false) = 0

  UNION ALL
  -- 3. 92 RLS policies, all for rms_app only
  SELECT
    '03_rls_policies_count_and_target',
    format('total=%s non_rms_app=%s',
      (SELECT count(*) FROM rms_policies),
      (SELECT count(*) FROM rms_policies WHERE roles_txt IS DISTINCT FROM '{rms_app}')
    ),
    'total=92 non_rms_app=0',
    (SELECT count(*) FROM rms_policies) = 92
      AND (SELECT count(*) FROM rms_policies WHERE roles_txt IS DISTINCT FROM '{rms_app}') = 0

  UNION ALL
  -- 4. 43 explicit indexes (12 unique + 31 non-unique)
  SELECT
    '04_explicit_indexes_count',
    format('total=%s unique=%s non_unique=%s',
      (SELECT count(*) FROM explicit_indexes),
      (SELECT count(*) FROM explicit_indexes WHERE indisunique),
      (SELECT count(*) FROM explicit_indexes WHERE NOT indisunique)
    ),
    'total=43 unique=12 non_unique=31',
    (SELECT count(*) FROM explicit_indexes) = 43
      AND (SELECT count(*) FROM explicit_indexes WHERE indisunique) = 12
      AND (SELECT count(*) FROM explicit_indexes WHERE NOT indisunique) = 31

  UNION ALL
  -- 5. 71 foreign keys + 40 primary keys
  SELECT
    '05_foreign_and_primary_keys',
    format('pks=%s fks=%s',
      (SELECT count(*) FROM rms_constraints WHERE contype = 'p'),
      (SELECT count(*) FROM rms_constraints WHERE contype = 'f')
    ),
    'pks=40 fks=71',
    (SELECT count(*) FROM rms_constraints WHERE contype = 'p') = 40
      AND (SELECT count(*) FROM rms_constraints WHERE contype = 'f') = 71

  UNION ALL
  -- 6. GiST exclusion constraint present on reservation_table_assignments
  SELECT
    '06_gist_exclusion_constraint',
    COALESCE((SELECT string_agg(conname, ',') FROM rms_constraints WHERE contype = 'x'), 'none'),
    'ex_res_table_no_overlap',
    EXISTS (
      SELECT 1 FROM rms_constraints
      WHERE contype = 'x' AND table_name = 'reservation_table_assignments' AND conname = 'ex_res_table_no_overlap'
    )

  UNION ALL
  -- 7. 8 triggers & 6 SECURITY DEFINER functions w/ pinned search_path
  SELECT
    '07_triggers_and_security_definer_functions',
    format('triggers=%s fns=%s secdef_pinned=%s',
      (SELECT count(*) FROM rms_triggers),
      (SELECT count(*) FROM rms_functions),
      (SELECT count(*) FROM rms_functions WHERE prosecdef = true AND proconfig_txt LIKE '%search_path=%pg_catalog%rms%')
    ),
    'triggers=8 fns=6 secdef_pinned=6',
    (SELECT count(*) FROM rms_triggers) = 8
      AND (SELECT count(*) FROM rms_functions) = 6
      AND (SELECT count(*) FROM rms_functions WHERE prosecdef = true AND proconfig_txt LIKE '%search_path=%pg_catalog%rms%') = 6

  UNION ALL
  -- 8. rms_app role attributes (LOGIN, NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS)
  SELECT
    '08_rms_app_role_attributes',
    (SELECT format('login=%s inherit=%s super=%s createdb=%s createrole=%s bypassrls=%s',
       rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls)
     FROM pg_roles WHERE rolname = 'rms_app'),
    'login=t inherit=f super=f createdb=f createrole=f bypassrls=f',
    EXISTS (
      SELECT 1 FROM pg_roles
      WHERE rolname = 'rms_app'
        AND rolcanlogin = true AND rolinherit = false
        AND rolsuper = false AND rolcreatedb = false AND rolcreaterole = false AND rolbypassrls = false
    )

  UNION ALL
  -- 9. Zero privileges for PUBLIC, anon, authenticated, service_role (+ zero function EXEC for rms_app)
  SELECT
    '09_zero_public_anon_auth_service_grants',
    format('bad_grants=%s schema_public=%s schema_anon=%s schema_auth=%s schema_svc=%s',
      (SELECT count(*) FROM bad_public_grants),
      EXISTS (SELECT 1 FROM rms_schema_acl WHERE grantee = 'PUBLIC'),
      (SELECT has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE') FROM pg_roles r WHERE r.rolname = 'anon'),
      (SELECT has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE') FROM pg_roles r WHERE r.rolname = 'authenticated'),
      (SELECT has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE') FROM pg_roles r WHERE r.rolname = 'service_role')
    ),
    'bad_grants=0 schema_public=f schema_anon=f schema_auth=f schema_svc=f',
    (SELECT count(*) FROM bad_public_grants) = 0
      AND NOT EXISTS (SELECT 1 FROM rms_schema_acl WHERE grantee = 'PUBLIC')
      AND (SELECT NOT (has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE')) FROM pg_roles r WHERE r.rolname = 'anon') IS TRUE
      AND (SELECT NOT (has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE')) FROM pg_roles r WHERE r.rolname = 'authenticated') IS TRUE
      AND (SELECT NOT (has_schema_privilege(r.oid, 'rms', 'USAGE') OR has_schema_privilege(r.oid, 'rms', 'CREATE')) FROM pg_roles r WHERE r.rolname = 'service_role') IS TRUE

  UNION ALL
  -- 10. role_permissions SELECT-only for rms_app
  SELECT
    '10_role_permissions_select_only',
    format('privs=%s policies=%s',
      COALESCE((SELECT privs FROM role_perm_privs), '{}'),
      COALESCE((SELECT string_agg(policyname, ',') FROM rms_policies WHERE tablename = 'role_permissions'), 'none')
    ),
    'privs={SELECT} policies=rms_app_select',
    (SELECT privs FROM role_perm_privs) = '{SELECT}'
      AND NOT has_any_column_privilege('rms_app', 'rms.role_permissions', 'INSERT')
      AND NOT has_any_column_privilege('rms_app', 'rms.role_permissions', 'UPDATE')
      AND (SELECT count(*) FROM rms_policies WHERE tablename = 'role_permissions') = 1
      AND EXISTS (SELECT 1 FROM rms_policies WHERE tablename = 'role_permissions' AND policyname = 'rms_app_select' AND cmd = 'SELECT')

  UNION ALL
  -- 11. daily_sequences protection (last_val=1 insert policy + limited UPDATE cols + no DELETE)
  SELECT
    '11_daily_sequences_protection',
    format('upd_cols=%s del=%s ins_check=%s',
      COALESCE((SELECT cols FROM daily_seq_upd_cols), '{}'),
      has_table_privilege('rms_app', 'rms.daily_sequences', 'DELETE'),
      COALESCE((SELECT with_check FROM rms_policies WHERE tablename = 'daily_sequences' AND cmd = 'INSERT'), 'none')
    ),
    'upd_cols={last_val,updated_at} del=f ins_check=(last_val = 1)',
    (SELECT cols FROM daily_seq_upd_cols) = '{last_val,updated_at}'
      AND NOT has_table_privilege('rms_app', 'rms.daily_sequences', 'DELETE')
      AND COALESCE((SELECT with_check FROM rms_policies WHERE tablename = 'daily_sequences' AND cmd = 'INSERT'), '') LIKE '%last_val = 1%'

  UNION ALL
  -- 12. bill_orders protection (SELECT + column-level INSERT(bill_id, order_id) only; no UPDATE/DELETE)
  SELECT
    '12_bill_orders_protection',
    format('tbl_privs=%s ins_cols=%s upd=%s del=%s',
      COALESCE((SELECT tbl_privs FROM bill_order_privs), '{}'),
      COALESCE((SELECT ins_cols FROM bill_order_privs), '{}'),
      has_any_column_privilege('rms_app', 'rms.bill_orders', 'UPDATE'),
      has_table_privilege('rms_app', 'rms.bill_orders', 'DELETE')
    ),
    'tbl_privs={SELECT} ins_cols={bill_id,order_id} upd=f del=f',
    (SELECT tbl_privs FROM bill_order_privs) = '{SELECT}'
      AND (SELECT ins_cols FROM bill_order_privs) = '{bill_id,order_id}'
      AND NOT has_any_column_privilege('rms_app', 'rms.bill_orders', 'UPDATE')
      AND NOT has_table_privilege('rms_app', 'rms.bill_orders', 'DELETE')

  UNION ALL
  -- 13. financial_adjustments column-level update + PENDING insert + no DELETE
  SELECT
    '13_financial_adjustments_protection',
    format('upd_cols=%s del=%s',
      COALESCE((SELECT upd_cols FROM fin_adj_privs), '{}'),
      has_table_privilege('rms_app', 'rms.financial_adjustments', 'DELETE')
    ),
    'upd_cols={note,settled_at,settled_by_staff_id,status} del=f',
    (SELECT upd_cols FROM fin_adj_privs) = '{note,settled_at,settled_by_staff_id,status}'
      AND NOT has_table_privilege('rms_app', 'rms.financial_adjustments', 'DELETE')
      AND COALESCE((SELECT with_check FROM rms_policies WHERE tablename = 'financial_adjustments' AND cmd = 'INSERT'), '') LIKE '%PENDING%'
      AND EXISTS (SELECT 1 FROM rms_policies WHERE tablename = 'financial_adjustments' AND cmd = 'UPDATE')

  UNION ALL
  -- 14. schema_migrations READ-ONLY for rms_app & migration row recorded
  SELECT
    '14_schema_migrations_permissions_and_row',
    format('privs=%s row_present=%s',
      COALESCE((SELECT privs FROM schema_mig_privs), '{}'),
      EXISTS (SELECT 1 FROM rms.schema_migrations WHERE id = '001_initial_pg_schema')
    ),
    'privs={SELECT} row_present=t',
    (SELECT privs FROM schema_mig_privs) = '{SELECT}'
      AND NOT has_any_column_privilege('rms_app', 'rms.schema_migrations', 'INSERT')
      AND NOT has_any_column_privilege('rms_app', 'rms.schema_migrations', 'UPDATE')
      AND EXISTS (SELECT 1 FROM rms.schema_migrations WHERE id = '001_initial_pg_schema')

  UNION ALL
  -- 15. Immutable history tables (no UPDATE/DELETE grants, no CASCADE parent FKs)
  SELECT
    '15_immutable_history_tables',
    format('bad_privs=%s cascade_fks=%s',
      (SELECT count(*) FROM immutable_bad_privs),
      (SELECT count(*) FROM immutable_cascade_fks)
    ),
    'bad_privs=0 cascade_fks=0',
    (SELECT count(*) FROM immutable_bad_privs) = 0
      AND (SELECT count(*) FROM immutable_cascade_fks) = 0

  UNION ALL
  -- 16. rms_app role memberships & ADMIN OPTION restrictions
  SELECT
    '16_rms_app_membership_and_admin_restrictions',
    format('member_of=%s bad_holders=%s postgres_can_manage=%s',
      (SELECT member_of_count FROM rms_app_membership_audit),
      (SELECT bad_holders_count FROM rms_app_membership_audit),
      (SELECT postgres_can_manage FROM rms_app_membership_audit)
    ),
    'member_of=0 bad_holders=0 postgres_can_manage=t',
    (SELECT member_of_count FROM rms_app_membership_audit) = 0
      AND (SELECT bad_holders_count FROM rms_app_membership_audit) = 0
      AND (SELECT postgres_can_manage FROM rms_app_membership_audit) = true
) checks
ORDER BY check_name;
