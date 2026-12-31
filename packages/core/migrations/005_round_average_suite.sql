-- The average suite was cut to one decimal, so 50,000 / 12 showed as 4,166.6. Now it is rounded.
-- The test itself never used the shown figure and is unchanged.

-- One exception: an average that passes just under the limit is not rounded up to it, or a pass would show "7,500 SF".
create function app.shown_average(p_size numeric, p_suites numeric) returns numeric language sql immutable as $$
  select case when p_size < 7500 * p_suites and round(p_size / p_suites, 1) >= 7500
    then trunc(p_size / p_suites, 1) else round(p_size / p_suites, 1) end
$$;
revoke execute on function app.shown_average(numeric, numeric) from public;

create or replace function app.compute_buy_box(p_deal uuid)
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
        select bool_and(a < 7500 * b), string_agg(app.fmt(app.shown_average(a, b)) || ' SF', ' or ' order by a / b desc)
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

-- Refresh the figures already stored. No result changes, so nothing is added to history.
select app.run_buy_box(id) from app.deals;
