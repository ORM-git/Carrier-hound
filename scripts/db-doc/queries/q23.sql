SELECT schemaname, tablename, policyname, cmd, roles::text, left(qual,200) AS qual FROM pg_policies WHERE schemaname='public' ORDER BY tablename, policyname;
