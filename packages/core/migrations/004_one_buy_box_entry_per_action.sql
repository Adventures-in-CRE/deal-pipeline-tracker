-- One action used to write a buy box result to history for every fact along the way.
-- Now the outcome is recorded once, when the action commits.
alter table app.deals add column buy_box_logged_result text, add column buy_box_logged_checks text;

-- Recomputes from the current facts. Callers cannot supply a result.
create or replace function app.run_buy_box(p_deal uuid) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare new_result text;
begin
  perform app.current_actor();
  perform 1 from app.deals where id = p_deal for no key update;
  if not found then raise exception using errcode = 'DP006', message = 'Deal not found.'; end if;

  insert into app.buy_box_checks as t (deal_id, check_key, "position", label, rule, result, value_used, reason, flag, computed_at)
  select p_deal, c.check_key, c."position", c.label, c.rule, c.result, c.value_used, c.reason, c.flag, now() from app.compute_buy_box(p_deal) c
  on conflict (deal_id, check_key) do update set "position" = excluded."position", label = excluded.label, rule = excluded.rule,
    result = excluded.result, value_used = excluded.value_used, reason = excluded.reason, flag = excluded.flag, computed_at = excluded.computed_at;

  select case when bool_or(c.result = 'fail') then 'fail' when bool_or(c.result = 'needs_info') then 'needs_info' else 'pass' end
    into new_result from app.buy_box_checks c where c.deal_id = p_deal;
  update app.deals set buy_box_result = new_result, buy_box_at = now() where id = p_deal;
  return new_result;
end $$;

-- Runs once at commit: records the final outcome of the action if any check came out differently.
create function app.log_buy_box() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare d app.deals; now_checks text;
begin
  select * into d from app.deals where id = new.id;
  select string_agg(c.check_key || ':' || c.result, ',' order by c."position") into now_checks from app.buy_box_checks c where c.deal_id = d.id;
  if now_checks is distinct from d.buy_box_logged_checks then
    perform app.log(d.id, 'buy_box_result', null, d.buy_box_logged_result, d.buy_box_result, null,
      (select string_agg(c.label || case c.result when 'fail' then ' failed' else ' needs information' end, ', ' order by c."position")
         from app.buy_box_checks c where c.deal_id = d.id and c.result <> 'pass'));
    update app.deals set buy_box_logged_result = d.buy_box_result, buy_box_logged_checks = now_checks where id = d.id;
  end if;
  return null;
end $$;
revoke execute on function app.log_buy_box() from public;

-- Deals already here have had their current outcome recorded.
update app.deals d set buy_box_logged_result = d.buy_box_result,
  buy_box_logged_checks = (select string_agg(c.check_key || ':' || c.result, ',' order by c."position") from app.buy_box_checks c where c.deal_id = d.id);

create constraint trigger deals_log_buy_box after insert or update on app.deals
  deferrable initially deferred for each row execute function app.log_buy_box();
