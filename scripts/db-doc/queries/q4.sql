SELECT n.nspname AS schema, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args,
 pg_get_function_result(p.oid) AS result, p.prokind, p.prosecdef AS security_definer, p.provolatile,
 p.proconfig AS config, obj_description(p.oid,'pg_proc') AS comment
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2;
