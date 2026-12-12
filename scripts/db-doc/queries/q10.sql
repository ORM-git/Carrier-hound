SELECT schemaname, viewname, definition FROM pg_views WHERE schemaname NOT IN ('pg_catalog','information_schema')
UNION ALL SELECT schemaname, matviewname, definition FROM pg_matviews WHERE schemaname NOT IN ('pg_catalog','information_schema');
