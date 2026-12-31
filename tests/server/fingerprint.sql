-- One line per table: rows and a hash of every value. Two databases match if this output matches.
select format('%I.%I %s', schemaname, tablename,
  (xpath('/row/v/text()', query_to_xml(format('select count(*) || '' '' || coalesce(md5(string_agg(md5(t::text), '''' order by md5(t::text))), ''empty'') as v from %I.%I t', schemaname, tablename), false, true, '')))[1])
from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1;
select 'triggers ' || count(*) || ' ' || md5(string_agg(tgrelid::regclass::text || tgname::text || tgenabled::text, ',' order by tgrelid::regclass::text, tgname)) from pg_trigger where not tgisinternal;
select 'functions ' || count(*) || ' ' || md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app';
select 'permissions ' || count(*) || ' ' || md5(string_agg(concat_ws(',', grantee, table_name, column_name, privilege_type), ';' order by grantee, table_name, column_name, privilege_type)) from information_schema.column_privileges where table_schema = 'app' and grantee in ('app_human', 'app_agent');
