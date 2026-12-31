-- Helpers. SECURITY DEFINER functions pin search_path and use fully qualified names.

create function app.business_time_zone() returns text language sql immutable as $$ select 'America/New_York' $$;

create function app.today() returns date language sql stable
as $$ select (now() at time zone app.business_time_zone())::date $$;

create function app.is_gated(p_stage text) returns boolean language sql immutable
as $$ select p_stage in ('LOI','Under Contract','Closed','Passed') $$;

-- Who is acting. The login role decides person or agent; nothing the caller sends can change that.
-- For app_human the server names the signed-in person, and that person must be on the active list.
-- The owner login, used only on the server for migrations and data loads, is System. It can add and correct
-- records but every rule that needs a person refuses it.
create function app.current_actor(out actor_type text, out actor_name text, out actor_email text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if session_user = 'app_agent' then
    actor_type := 'agent'; actor_name := 'AI analyst'; actor_email := null;
    return;
  end if;
  if session_user = 'app_human' then
    select 'person', p.name, p.email into actor_type, actor_name, actor_email
    from app.people p
    where p.email = lower(btrim(current_setting('app.actor_email', true))) and p.active;
    if found then return; end if;
    raise exception using errcode = 'DP009', message = 'No listed person is signed in.';
  end if;
  if session_user = (select pg_get_userbyid(n.nspowner) from pg_namespace n where n.nspname = 'app') then
    actor_type := 'system'; actor_email := null;
    actor_name := 'System' || coalesce(' (' || left(nullif(btrim(current_setting('app.system_task', true)), ''), 60) || ')', '');
    return;
  end if;
  raise exception using errcode = 'DP009',
    message = format('Database role %s cannot change deals.', session_user);
end $$;

create function app.log(p_deal uuid, p_action text, p_field text, p_old text, p_new text, p_source text, p_note text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  insert into app.history (deal_id, actor_type, actor_name, actor_email, action, field, old_value, new_value, source, note)
  values (p_deal, a.actor_type, a.actor_name, a.actor_email, p_action, p_field, p_old, p_new, p_source, p_note);
end $$;

-- ---------- Formatting ----------
create function app.fmt(p numeric) returns text language sql immutable as $$
  select case when p is null then null else
    (case when p < 0 then '-' else '' end) || to_char(trunc(abs(p)), 'FM999,999,999,999,990')
    || coalesce(substring(trim_scale(abs(p))::text from '\.\d+$'), '') end
$$;

create function app.fmt_fact(p_field text, p_num numeric) returns text language sql immutable as $$
  select case p_field
    when 'size_sf' then app.fmt(p_num) || ' SF'
    when 'price' then '$' || app.fmt(p_num)
    when 'cap_rate' then app.fmt(p_num * 100) || case when p_num * 100 = trunc(p_num * 100) then '.0%' else '%' end
    when 'leased' then app.fmt(p_num * 100) || '%'
    when 'clear_height_ft' then app.fmt(p_num) || ' ft'
    when 'year_built' then trunc(p_num)::text
    else app.fmt(p_num) end
$$;

create function app.fact_text(f app.facts) returns text language sql immutable as $$
  select case
    when f.field = 'address' then coalesce(nullif(concat_ws(', ', f.street, f.city, f.state), ''), '"' || f.raw_text || '"')
    when f.value_num is null then '"' || f.raw_text || '"'
    else app.fmt_fact(f.field, f.value_num)
      || case f.basis when 'pro_forma' then ' (pro forma)' when 'in_place' then ' (in-place)' else '' end
  end
$$;

create function app.field_label(p text) returns text language sql immutable as $$
  select case p when 'address' then 'Address' when 'size_sf' then 'Size' when 'suites' then 'Suites'
    when 'leased' then 'Leased' when 'year_built' then 'Year built' when 'clear_height_ft' then 'Clear height'
    when 'price' then 'Price' when 'cap_rate' then 'Cap rate' else p end
$$;

-- ---------- Address normalization ----------
create function app.normalize_words(p text) returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(regexp_replace(upper(coalesce(p, '')), '[.''’]', '', 'g'), '[^A-Z0-9#]+', ' ', 'g')), '')
$$;

create function app.normalize_state(p text) returns text language sql immutable as $$
  with w as (select app.normalize_words(p) as s)
  select coalesce((select m.code from w join (values
    ('ALABAMA','AL'),('ALASKA','AK'),('ARIZONA','AZ'),('ARKANSAS','AR'),('CALIFORNIA','CA'),('COLORADO','CO'),
    ('CONNECTICUT','CT'),('DELAWARE','DE'),('DISTRICT OF COLUMBIA','DC'),('FLORIDA','FL'),('GEORGIA','GA'),
    ('HAWAII','HI'),('IDAHO','ID'),('ILLINOIS','IL'),('INDIANA','IN'),('IOWA','IA'),('KANSAS','KS'),('KENTUCKY','KY'),
    ('LOUISIANA','LA'),('MAINE','ME'),('MARYLAND','MD'),('MASSACHUSETTS','MA'),('MICHIGAN','MI'),('MINNESOTA','MN'),
    ('MISSISSIPPI','MS'),('MISSOURI','MO'),('MONTANA','MT'),('NEBRASKA','NE'),('NEVADA','NV'),('NEW HAMPSHIRE','NH'),
    ('NEW JERSEY','NJ'),('NEW MEXICO','NM'),('NEW YORK','NY'),('NORTH CAROLINA','NC'),('NORTH DAKOTA','ND'),
    ('OHIO','OH'),('OKLAHOMA','OK'),('OREGON','OR'),('PENNSYLVANIA','PA'),('RHODE ISLAND','RI'),('SOUTH CAROLINA','SC'),
    ('SOUTH DAKOTA','SD'),('TENNESSEE','TN'),('TEXAS','TX'),('TEX','TX'),('UTAH','UT'),('VERMONT','VT'),('VIRGINIA','VA'),
    ('WASHINGTON','WA'),('WEST VIRGINIA','WV'),('WISCONSIN','WI'),('WYOMING','WY'),('FLA','FL'),('TENN','TN'),
    ('ALA','AL'),('ARK','AR'),('MISS','MS')) m(name, code) on m.name = w.s),
    (select s from w))
$$;

create function app.normalize_city(p text) returns text language sql immutable as $$
  select nullif(btrim(string_agg(case t.w when 'FT' then 'FORT' when 'ST' then 'SAINT' when 'MT' then 'MOUNT'
    when 'N' then 'NORTH' when 'S' then 'SOUTH' when 'E' then 'EAST' when 'W' then 'WEST' else t.w end, ' ' order by t.i)), '')
  from regexp_split_to_table(app.normalize_words(p), ' ') with ordinality t(w, i)
$$;

-- Null when there is no street number: without one we cannot say two records are the same property.
create function app.normalize_street(p text) returns text language plpgsql immutable as $$
declare s text := upper(coalesce(p, '')); out text;
begin
  -- "4100-4110 Main" is the building that starts at 4100.
  s := regexp_replace(s, '^\s*(\d+)\s*[-–]\s*\d+\s', '\1 ');
  s := app.normalize_words(s);
  if s is null then return null; end if;
  -- Drop a trailing suite or building number.
  s := btrim(regexp_replace(s, '\s(STE|SUITE|SUITES|UNIT|UNITS|BLDG|BUILDING)\s#?\s?([A-Z]|\w*\d\w*)$', ''));
  s := btrim(regexp_replace(s, '\s#\s?\w+$', ''));
  s := replace(s, '#', '');
  if s !~ '^\d+[A-Z]?\s+\S' then return null; end if;
  select string_agg(coalesce(m.short, t.w), ' ' order by t.i) into out
  from regexp_split_to_table(s, '\s+') with ordinality t(w, i)
  left join (values
    ('STREET','ST'),('STR','ST'),('SAINT','ST'),('DRIVE','DR'),('DRV','DR'),('ROAD','RD'),('AVENUE','AVE'),('AV','AVE'),
    ('BOULEVARD','BLVD'),('BOUL','BLVD'),('LANE','LN'),('COURT','CT'),('CIRCLE','CIR'),('PLACE','PL'),('PARKWAY','PKWY'),
    ('PKY','PKWY'),('PWY','PKWY'),('HIGHWAY','HWY'),('FREEWAY','FWY'),('EXPRESSWAY','EXPY'),('TERRACE','TER'),
    ('TRAIL','TRL'),('SQUARE','SQ'),('LOOP','LOOP'),('CENTER','CTR'),('CENTRE','CTR'),('CROSSING','XING'),('PLAZA','PLZ'),
    ('TURNPIKE','TPKE'),('POINT','PT'),('RIDGE','RDG'),('CREEK','CRK'),('MOUNT','MT'),('FORT','FT'),
    ('NORTH','N'),('SOUTH','S'),('EAST','E'),('WEST','W'),('NORTHEAST','NE'),('NORTHWEST','NW'),('SOUTHEAST','SE'),
    ('SOUTHWEST','SW'),('FIRST','1ST'),('SECOND','2ND'),('THIRD','3RD'),('FOURTH','4TH'),('FIFTH','5TH'),('SIXTH','6TH'),
    ('SEVENTH','7TH'),('EIGHTH','8TH'),('NINTH','9TH'),('TENTH','10TH')) m(long, short) on m.long = t.w;
  return out;
end $$;

create function app.property_key(p_street text, p_city text, p_state text) returns text language sql immutable as $$
  select app.normalize_street(p_street) || '|' || coalesce(app.normalize_city(p_city), '') || '|' || coalesce(app.normalize_state(p_state), '')
$$;

-- Same number and street; a missing city or state counts as a possible match, never as a difference.
create function app.find_duplicate(p_street text, p_city text, p_state text, p_exclude uuid)
returns uuid language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select d.id from app.deals d
  where d.street_key = app.normalize_street(p_street)
    and (d.city_key is null or app.normalize_city(p_city) is null or d.city_key = app.normalize_city(p_city))
    and (d.state_key is null or app.normalize_state(p_state) is null or d.state_key = app.normalize_state(p_state))
    and d.id is distinct from p_exclude
  order by (d.property_key = app.property_key(p_street, p_city, p_state)) desc, d.created_at, d.id limit 1
$$;

-- Serializes everyone working on the same street address until their transaction ends.
create function app.lock_property(p_street text) returns void language sql volatile as $$
  select pg_advisory_xact_lock(hashtextextended('property:' || coalesce(app.normalize_street(p_street), ''), 0))
$$;

-- ---------- Key facts and buy box ----------
create function app.build_key_facts(p_deal uuid) returns jsonb language sql stable as $$
  select coalesce(jsonb_object_agg(field, vals), '{}') from (
    select field, jsonb_agg(v order by v::text) as vals from (
      select distinct f.field, jsonb_strip_nulls(jsonb_build_object(
        'value', trim_scale(f.value_num)::text, 'basis', f.basis, 'street', f.street, 'city', f.city, 'state', f.state,
        'text', case when f.value_num is null and coalesce(f.street, f.city, f.state) is null then f.raw_text end,
        'shown', app.fact_text(f))) as v
      from app.facts f where f.deal_id = p_deal and f.status = 'active') x
    group by field) y
$$;

create function app.compute_buy_box(p_deal uuid)
returns table (check_key text, "position" smallint, label text, rule text, result text, value_used text, reason text, flag text)
language plpgsql stable as $$
declare
  k jsonb := app.build_key_facts(p_deal);
  n numeric[]; all_pass boolean; f text; st text; sizes numeric[]; suites numeric[]; shown text;
begin
  -- 1. Type and 2. Market
  for check_key, "position", label, rule, f in values
    ('type', 1::smallint, 'Type', 'More than one suite', 'suites'),
    ('market', 2::smallint, 'Market', 'TX, AL, AR, FL, GA, KY, LA, MS, NC, SC, TN or VA', 'address'),
    ('size', 3::smallint, 'Size', '30,000 to 100,000 SF', 'size_sf'),
    ('average_suite', 4::smallint, 'Average suite', 'Under 7,500 SF', null),
    ('price', 5::smallint, 'Price', '$4,000,000 to $15,000,000', 'price'),
    ('cap_rate', 6::smallint, 'Cap rate', '6.0% or higher, in-place', 'cap_rate'),
    ('leased', 7::smallint, 'Leased', '85% or higher', 'leased'),
    ('year_built', 8::smallint, 'Year built', '1985 or later', 'year_built'),
    ('clear_height', 9::smallint, 'Clear height', '16 ft or higher', 'clear_height_ft')
  loop
    result := null; value_used := null; reason := null; flag := null;

    if check_key = 'market' then
      st := app.normalize_state(k -> 'address' -> 0 ->> 'state');
      value_used := st;
      if st is null then
        result := 'needs_info'; reason := 'State is missing.';
      elsif st in ('TX','AL','AR','FL','GA','KY','LA','MS','NC','SC','TN','VA') then result := 'pass';
      else result := 'fail'; end if;
      return next; continue;
    end if;

    if check_key = 'average_suite' then
      select array_agg((e ->> 'value')::numeric) into sizes from jsonb_array_elements(k -> 'size_sf') e where e ? 'value';
      select array_agg((e ->> 'value')::numeric) into suites from jsonb_array_elements(k -> 'suites') e where e ? 'value';
      if sizes is null or suites is null then
        result := 'needs_info';
        reason := case when sizes is null and suites is null then 'Size and suites are missing.'
                       when sizes is null then 'Size is missing.' else 'Suites is missing.' end;
      elsif 0 = any (suites) then
        result := 'needs_info'; reason := 'Zero suites recorded, so there is no average.';
      else
        -- Compared by multiplication, so no rounding is involved.
        select bool_and(a < 7500 * b), string_agg(app.fmt(trunc(a / b, 1)) || ' SF', ' or ' order by a / b desc)
          into all_pass, value_used from unnest(sizes) a cross join unnest(suites) b;
        if cardinality(sizes) * cardinality(suites) = 1 then
          result := case when all_pass then 'pass' else 'fail' end;
        elsif all_pass then
          result := 'pass'; reason := 'Passes whichever source is right.';
        else
          result := 'needs_info'; reason := 'Sources disagree, and not every figure passes.';
        end if;
      end if;
      return next; continue;
    end if;

    select string_agg(e ->> 'shown', ' or ' order by e ->> 'shown') into shown from jsonb_array_elements(k -> f) e;
    value_used := shown;
    if f = 'cap_rate' and jsonb_path_exists(k, '$.cap_rate[*] ? (@.basis == "unstated")') then
      flag := 'Basis not confirmed';
    end if;

    if k -> f is null then
      result := 'needs_info'; reason := app.field_label(f) || ' is missing.';
    elsif jsonb_array_length(k -> f) > 1 then
      result := 'needs_info'; reason := 'Sources disagree on ' || lower(app.field_label(f)) || '.';
    elsif not (k -> f -> 0 ? 'value') then
      result := 'needs_info';
      reason := 'The source says ' || shown || ', which is not a figure.';
    elsif f = 'cap_rate' and k -> f -> 0 ->> 'basis' = 'pro_forma' then
      result := 'needs_info'; reason := 'Only a pro forma cap rate was given. The rule needs in-place.';
    else
      n := array[(k -> f -> 0 ->> 'value')::numeric];
      result := case when case check_key
        when 'type' then n[1] > 1
        when 'size' then n[1] between 30000 and 100000
        when 'price' then n[1] between 4000000 and 15000000
        when 'cap_rate' then n[1] >= 0.06
        when 'leased' then n[1] >= 0.85
        when 'year_built' then n[1] >= 1985
        when 'clear_height' then n[1] >= 16 end then 'pass' else 'fail' end;
      if check_key = 'type' then value_used := shown || case when n[1] = 1 then ' suite' else ' suites' end; end if;
    end if;
    return next;
  end loop;
end $$;

-- Recomputes from the current facts. Callers cannot supply a result.
create function app.run_buy_box(p_deal uuid) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare old_result text; new_result text; old_sig text; new_sig text; first_run boolean;
begin
  perform app.current_actor();
  select buy_box_result, buy_box_at is null into old_result, first_run from app.deals where id = p_deal for no key update;
  if not found then raise exception using errcode = 'DP006', message = 'Deal not found.'; end if;
  select string_agg(c.label || ': ' || c.result, ', ' order by c."position") into old_sig from app.buy_box_checks c where c.deal_id = p_deal;

  insert into app.buy_box_checks as t (deal_id, check_key, "position", label, rule, result, value_used, reason, flag, computed_at)
  select p_deal, c.check_key, c."position", c.label, c.rule, c.result, c.value_used, c.reason, c.flag, now() from app.compute_buy_box(p_deal) c
  on conflict (deal_id, check_key) do update set "position" = excluded."position", label = excluded.label, rule = excluded.rule,
    result = excluded.result, value_used = excluded.value_used, reason = excluded.reason, flag = excluded.flag, computed_at = excluded.computed_at;

  select case when bool_or(c.result = 'fail') then 'fail' when bool_or(c.result = 'needs_info') then 'needs_info' else 'pass' end,
         string_agg(c.label || ': ' || c.result, ', ' order by c."position")
    into new_result, new_sig from app.buy_box_checks c where c.deal_id = p_deal;
  update app.deals set buy_box_result = new_result, buy_box_at = now() where id = p_deal;
  if first_run or new_sig is distinct from old_sig then
    perform app.log(p_deal, 'buy_box_result', null, case when first_run then null else old_result end, new_result, null,
      (select string_agg(c.label || case c.result when 'fail' then ' failed' else ' needs information' end, ', ' order by c."position")
         from app.buy_box_checks c where c.deal_id = p_deal and c.result <> 'pass'));
  end if;
  return new_result;
end $$;
