-- Follows 006. Keeps zero-width joiners where a script needs them, cleans held listings, and rechecks stored addresses.
-- Writes are cleaned, not refused, so the previous release keeps working on this database after a rollback.

create or replace function app.clean_text(p text, p_lines boolean) returns text language sql immutable as $$
  select case when p_lines then t else regexp_replace(t, '[\t\n]+', ' ', 'g') end
  from (select regexp_replace(regexp_replace(regexp_replace(p, '\r\n|[\r\u0085\u2028\u2029]', E'\n', 'g'),
    '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u061C\u070F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF9-\uFFFB\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]', '', 'g'),
    -- Joiners stay only between letters of scripts that use them, from Arabic to Myanmar and Khmer to Mongolian.
    '(?<![\u0600-\u109F\u1780-\u18AF])[\u200C\u200D]|[\u200C\u200D](?![\u0600-\u109F\u1780-\u18AF])', '', 'g') as t) x
$$;

create function app.clean_json(p jsonb) returns jsonb language plpgsql immutable as $$
begin
  return case jsonb_typeof(p)
    when 'string' then to_jsonb(app.clean_text(p #>> '{}', true))
    when 'array' then coalesce((select jsonb_agg(app.clean_json(e) order by i) from jsonb_array_elements(p) with ordinality x(e, i)), '[]')
    when 'object' then coalesce((select jsonb_object_agg(app.clean_text(k, false), app.clean_json(v)) from jsonb_each(p) x(k, v)), '{}')
    else p end;
end $$;

create function app.clean_proposal() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  new.proposal := app.clean_json(new.proposal);
  return new;
end $$;
create trigger a_clean_proposal before insert on app.duplicate_holds for each row execute function app.clean_proposal();
revoke execute on function app.clean_json(jsonb), app.clean_proposal() from public;

-- A street stored earlier with a hidden character was filed under a broken key, so a repeat of it would not be caught.
-- File it properly. If that shows two deals already share an address, change neither: ask a person.
do $$
declare d record; k text; other record;
begin
  perform set_config('app.system_task', 'hidden character check', true);
  for d in select x.id, x.property_key, app.clean_text(f.street, false) as street, app.clean_text(f.city, false) as city, app.clean_text(f.state, false) as state
           from app.deals x join app.facts f on f.deal_id = x.id and f.field = 'address' and f.status = 'active'
           where (f.street, f.city, f.state) is distinct from (app.clean_text(f.street, false), app.clean_text(f.city, false), app.clean_text(f.state, false))
           order by x.created_at, x.id loop
    k := app.property_key(d.street, d.city, d.state);
    continue when k is not distinct from d.property_key;
    select o.id, o.name into other from app.deals o where o.id = app.find_duplicate(d.street, d.city, d.state, d.id);
    if found then
      insert into app.open_questions (deal_id, question)
      values (d.id, left(format('Hidden characters kept this address from being checked. Is this the same property as %s?', other.name), 1000));
    else
      update app.deals set property_key = k, street_key = app.normalize_street(d.street), city_key = app.normalize_city(d.city),
        state_key = app.normalize_state(d.state) where id = d.id;
    end if;
  end loop;
end $$;
