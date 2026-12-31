-- Direction overrides, zero-width characters and control codes can make a name or reason look different from what it
-- contains, and can hide a repeated street address from the duplicate check. They are removed from everything written
-- from now on, whatever wrote it. Text already stored is left as it was; a changed column is cleaned when it changes.
-- packages/core/src/text.ts removes the same characters. A test compares the two.
create function app.clean_text(p text, p_lines boolean) returns text language sql immutable as $$
  select case when p_lines then t else regexp_replace(t, '[\t\n]+', ' ', 'g') end
  from (select regexp_replace(regexp_replace(p, '\r\n|[\r\u0085\u2028\u2029]', E'\n', 'g'),
    '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u061C\u070F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF9-\uFFFB\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]',
    '', 'g') as t) x
$$;

-- Arguments are column names; a trailing + means line breaks are kept.
create function app.clean_columns() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare r jsonb := to_jsonb(new); o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end; arg text; col text; changed boolean := false; v text;
begin
  foreach arg in array tg_argv loop
    col := rtrim(arg, '+');
    if r ->> col is null or (o is not null and o ->> col is not distinct from r ->> col) then continue; end if;
    v := app.clean_text(r ->> col, arg like '%+');
    if v is distinct from r ->> col then r := jsonb_set(r, array[col], to_jsonb(v)); changed := true; end if;
  end loop;
  if changed then new := jsonb_populate_record(new, r); end if;
  return new;
end $$;

-- Named to run before each table's own rules: triggers fire in alphabetical order.
create trigger a_clean_text before insert or update on app.deals for each row execute function app.clean_columns('name', 'source');
create trigger a_clean_text before insert on app.facts for each row execute function app.clean_columns('street', 'city', 'state', 'raw_text', 'source');
create trigger a_clean_text before insert on app.stage_requests for each row execute function app.clean_columns('reason+');
create trigger a_clean_text before insert on app.stage_decisions for each row execute function app.clean_columns('note+');
create trigger a_clean_text before update on app.duplicate_holds for each row execute function app.clean_columns('note+');
create trigger a_clean_text before insert on app.notes for each row execute function app.clean_columns('body+', 'source');
create trigger a_clean_text before insert or update on app.open_questions for each row execute function app.clean_columns('question+', 'answer+');
create trigger a_clean_text before insert on app.deadlines for each row execute function app.clean_columns('label', 'source');

-- History also records the name on a held listing, which arrives inside a JSON proposal.
create or replace function app.log(p_deal uuid, p_action text, p_field text, p_old text, p_new text, p_source text, p_note text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  insert into app.history (deal_id, actor_type, actor_name, actor_email, action, field, old_value, new_value, source, note)
  values (p_deal, a.actor_type, a.actor_name, a.actor_email, p_action, p_field, p_old, app.clean_text(p_new, true),
    app.clean_text(p_source, true), app.clean_text(p_note, true));
end $$;

revoke execute on function app.clean_text(text, boolean), app.clean_columns() from public;
