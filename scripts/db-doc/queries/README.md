# Capture queries

Each file is one read-only statement. The runner refuses anything that is not
SELECT or WITH, so this directory cannot change the database.

| file | what it captures |
| --- | --- |
| q1 | every table, view, matview and partitioned table with size, row estimate, RLS flags and comment |
| q2 | every column with type, nullability and default |
| q3 | every index with definition, size, idx_scan, last_idx_scan, valid, unique |
| q4 | every function with arguments, return type, security definer and settings |
| q5 | every non-internal trigger and its function |
| q6 | every RLS policy |
| q7 | every constraint with validation state |
| q8 | per-table scan counts and vacuum/analyze times |
| q10 | every view and matview definition, verbatim |
| q11 | exact row count per table |
| q12 | pg_stat_statements top statements by total time |
| q13 | pg_cron schedules |
| q16 | relevant server settings |
| q19 | schema_migrations rows |
| q20 | index usage summary |
| q21 | RLS and policy count per relation |
| q24 | every function body |
| q25 | column count per relation |
