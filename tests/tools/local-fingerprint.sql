-- Local test database: every public table's row count and a hash of all its
-- rows (every column, sorted), one line per table. Equal output before and
-- after a test run means no row was added, removed or changed.
select table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format(
  'select count(*) || '' '' || coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') as c from public.%I t', table_name), false, true, '')))[1]::text
from information_schema.tables
where table_schema = 'public' and table_type = 'BASE TABLE'
order by table_name;
