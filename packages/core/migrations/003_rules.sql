-- Rules enforced by the database itself, whatever the server code does.

-- ---------- History is append-only, for every role including the owner ----------
create function app.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception using errcode = 'DP008', message = format('%s is append-only.', tg_table_name);
end $$;
create trigger history_append_only before update or delete on app.history for each row execute function app.refuse_change();
create trigger history_no_truncate before truncate on app.history for each statement execute function app.refuse_change();
create trigger decisions_no_delete before delete on app.stage_decisions for each row execute function app.refuse_change();
create trigger decisions_no_truncate before truncate on app.stage_decisions for each statement execute function app.refuse_change();

-- ---------- Allowlist: changed only by migrations, and still recorded ----------
create function app.people_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare o text; n text;
begin
  if tg_op <> 'INSERT' then o := concat_ws(' ', old.email, old.role, case when old.active then 'active' else 'inactive' end); end if;
  if tg_op <> 'DELETE' then n := concat_ws(' ', new.email, new.role, case when new.active then 'active' else 'inactive' end); end if;
  insert into app.history (actor_type, actor_name, action, old_value, new_value)
  values ('system', 'System (migration)', 'people_changed', o, n);
  return null;
end $$;
create trigger people_logged after insert or update or delete on app.people for each row execute function app.people_logged();

-- ---------- Deals ----------
create function app.deals_before_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  if new.received_on > app.today() then
    raise exception using errcode = 'DP005', message = 'Date received cannot be in the future.';
  end if;
  new.name := btrim(new.name);
  new.stage := 'New';
  new.stage_entered_at := new.received_on::timestamp at time zone app.business_time_zone();
  new.key_version := 1; new.key_facts := '{}'; new.buy_box_result := 'needs_info'; new.buy_box_at := null;
  new.property_key := null; new.street_key := null; new.city_key := null; new.state_key := null;
  new.created_at := now(); new.created_by_type := a.actor_type; new.created_by_name := a.actor_name;
  new.separate_confirmed_by := null;
  if new.separate_key is not null then
    if a.actor_type <> 'person' then
      raise exception using errcode = 'DP002', message = 'Only a person can confirm that two deals are separate.';
    end if;
    new.separate_confirmed_by := a.actor_email;
  end if;
  return new;
end $$;
create trigger deals_before_insert before insert on app.deals for each row execute function app.deals_before_insert();

create function app.deals_after_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform app.log(new.id, 'deal_created', null, null, new.name, new.source, null);
  if new.separate_key is not null then
    perform app.log(new.id, 'confirmed_separate', 'address', null, new.separate_key, null, null);
  end if;
  perform app.run_buy_box(new.id);
  return null;
end $$;
create trigger deals_after_insert after insert on app.deals for each row execute function app.deals_after_insert();

create function app.deals_before_update() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record; d app.stage_decisions;
begin
  select * into a from app.current_actor();
  new.name := btrim(new.name);
  if new.separate_key is distinct from old.separate_key then
    if a.actor_type <> 'person' then
      raise exception using errcode = 'DP002', message = 'Only a person can confirm that two deals are separate.';
    end if;
    new.separate_confirmed_by := case when new.separate_key is null then null else a.actor_email end;
  end if;
  if new.stage is distinct from old.stage then
    if a.actor_type <> 'person' and (app.is_gated(new.stage) or app.is_gated(old.stage)) then
      raise exception using errcode = 'DP002',
        message = format('%s cannot move a deal from %s to %s. Submit a request for a person to decide.',
          case a.actor_type when 'agent' then 'The AI analyst' else a.actor_name end, old.stage, new.stage);
    end if;
    if app.is_gated(new.stage) then
      -- One unused approval, for this deal, this stage, these exact key facts, by the person making the move.
      select * into d from app.stage_decisions x
      where x.deal_id = new.id and x.target_stage = new.stage and x.decision = 'approved' and x.used_at is null
        and x.decided_by = a.actor_email and x.seen_key_version = old.key_version
      for update;
      if not found then
        raise exception using errcode = 'DP001', message = format('Moving to %s needs an approval.', new.stage);
      end if;
      update app.stage_decisions set used_at = now() where id = d.id;
    end if;
    new.stage_entered_at := now();
  end if;
  return new;
end $$;
create trigger deals_before_update before update on app.deals for each row execute function app.deals_before_update();

create function app.deals_after_update() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.name is distinct from old.name then
    perform app.log(new.id, 'renamed', 'name', old.name, new.name, null, null);
  end if;
  if new.separate_key is distinct from old.separate_key then
    perform app.log(new.id, 'confirmed_separate', 'address', old.separate_key, new.separate_key, null, null);
  end if;
  if new.stage is distinct from old.stage then
    perform app.log(new.id, 'stage_changed', 'stage', old.stage, new.stage, null, null);
  end if;
  -- The approver was shown the old name and stage, so neither may change under a waiting request.
  if new.stage is distinct from old.stage or new.name is distinct from old.name then
    update app.stage_requests set status = 'superseded', status_at = now(),
      status_reason = case when new.stage is distinct from old.stage then format('The deal moved from %s to %s.', old.stage, new.stage)
        else format('The deal was renamed from %s to %s.', old.name, new.name) end
    where deal_id = new.id and status = 'pending';
  end if;
  return null;
end $$;
create trigger deals_after_update after update on app.deals for each row execute function app.deals_after_update();
create trigger deals_no_delete before delete on app.deals for each row execute function app.refuse_change();

-- ---------- Facts ----------
create function app.facts_before_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  perform 1 from app.deals where id = new.deal_id for no key update;
  if not found then raise exception using errcode = 'DP006', message = 'Deal not found.'; end if;
  if new.source_date > app.today() then
    raise exception using errcode = 'DP005', message = 'Source date cannot be in the future.';
  end if;
  new.street := nullif(btrim(new.street), ''); new.city := nullif(btrim(new.city), ''); new.state := nullif(btrim(new.state), '');
  new.raw_text := nullif(btrim(new.raw_text), ''); new.source := btrim(new.source);
  if new.field = 'cap_rate' then
    new.basis := case when new.value_num is null then null else coalesce(new.basis, 'unstated') end;
  end if;
  new.status := 'active'; new.superseded_at := null; new.created_at := now();
  new.actor_type := a.actor_type; new.actor_name := a.actor_name;
  return new;
end $$;
create trigger facts_before_insert before insert on app.facts for each row execute function app.facts_before_insert();

create function app.facts_after_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  old_text text; new_text text := app.fact_text(new); old_facts jsonb; new_facts jsonb;
  dup uuid; k text; sep text; dup_name text;
begin
  select string_agg(app.fact_text(f), ' or ' order by f.id) into old_text
  from app.facts f where f.deal_id = new.deal_id and f.field = new.field and f.status = 'active' and f.id <> new.id;

  if new.relation = 'replaces' then
    update app.facts set status = 'superseded', superseded_at = now()
    where deal_id = new.deal_id and field = new.field and status = 'active' and id <> new.id;
  end if;

  if new.field = 'address' then
    perform app.lock_property(new.street);
    k := app.property_key(new.street, new.city, new.state);
    select separate_key into sep from app.deals where id = new.deal_id;
    dup := app.find_duplicate(new.street, new.city, new.state, new.deal_id);
    if dup is not null and sep is distinct from k then
      select name into dup_name from app.deals where id = dup;
      raise exception using errcode = 'DP004', message = format('This address is already in the pipeline as %s.', dup_name), detail = dup::text;
    end if;
    update app.deals set property_key = k, street_key = app.normalize_street(new.street),
      city_key = app.normalize_city(new.city), state_key = app.normalize_state(new.state) where id = new.deal_id;
  end if;

  perform app.log(new.deal_id, case when new.relation = 'conflicts' then 'conflicting_value_added' else 'fact_changed' end,
    new.field, old_text, new_text, new.source || ', ' || new.source_date::text,
    case when old_text = new_text then 'Value confirmed, not changed' end);

  select key_facts into old_facts from app.deals where id = new.deal_id;
  new_facts := app.build_key_facts(new.deal_id);
  if new_facts is distinct from old_facts then
    update app.deals set key_facts = new_facts, key_version = key_version + 1 where id = new.deal_id;
    update app.stage_requests set status = 'stale', status_at = now(),
      status_reason = format('%s changed from %s to %s.', app.field_label(new.field), coalesce(old_text, 'unknown'),
        case when new.relation = 'conflicts' then concat_ws(' or ', old_text, new_text) else new_text end)
    where deal_id = new.deal_id and status = 'pending';
    perform app.run_buy_box(new.deal_id);
  end if;
  return null;
end $$;
create trigger facts_after_insert after insert on app.facts for each row execute function app.facts_after_insert();
create trigger facts_no_delete before delete on app.facts for each row execute function app.refuse_change();

-- ---------- Requests for a gated move ----------
create function app.requests_before_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record; d app.deals;
begin
  select * into a from app.current_actor();
  if a.actor_type = 'system' then
    raise exception using errcode = 'DP002', message = 'Only a person or the AI analyst can request a move.';
  end if;
  select * into d from app.deals where id = new.deal_id for no key update;
  if not found then raise exception using errcode = 'DP006', message = 'Deal not found.'; end if;
  if d.stage = new.target_stage then
    raise exception using errcode = 'DP007', message = format('This deal is already in %s.', d.stage);
  end if;
  if new.replaces_request_id is not null and not exists (
    select 1 from app.stage_requests r where r.id = new.replaces_request_id and r.deal_id = new.deal_id and r.target_stage = new.target_stage) then
    raise exception using errcode = 'DP005', message = 'The replaced request is for a different deal or stage.';
  end if;
  new.reason := btrim(new.reason);
  new.from_stage := d.stage; new.status := 'pending'; new.status_reason := null; new.status_at := null;
  new.key_version := d.key_version; new.requested_at := now();
  new.requested_by_type := a.actor_type; new.requested_by_name := a.actor_name; new.requested_by_email := a.actor_email;
  new.snapshot := jsonb_build_object('name', d.name, 'stage', d.stage, 'buyBoxResult', d.buy_box_result, 'keyFacts', d.key_facts,
    'checks', (select jsonb_agg(jsonb_build_object('key', c.check_key, 'label', c.label, 'rule', c.rule, 'result', c.result,
        'valueUsed', c.value_used, 'reason', c.reason, 'flag', c.flag) order by c."position")
      from app.buy_box_checks c where c.deal_id = d.id));
  return new;
end $$;
create trigger requests_before_insert before insert on app.stage_requests for each row execute function app.requests_before_insert();

create function app.requests_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    perform app.log(new.deal_id, 'move_requested', 'stage', new.from_stage, new.target_stage, null, new.reason);
  elsif new.status is distinct from old.status and new.status in ('stale', 'superseded') then
    perform app.log(new.deal_id, 'request_' || new.status, 'stage', null, new.target_stage, null, new.status_reason);
  end if;
  return null;
end $$;
create trigger requests_logged after insert or update on app.stage_requests for each row execute function app.requests_logged();

create function app.requests_before_update() returns trigger language plpgsql as $$
begin
  if old.status <> 'pending' or (to_jsonb(new) - '{status,status_reason,status_at}'::text[]) is distinct from
     (to_jsonb(old) - '{status,status_reason,status_at}'::text[]) then
    raise exception using errcode = 'DP008', message = 'A finished request cannot be changed.';
  end if;
  return new;
end $$;
create trigger requests_before_update before update on app.stage_requests for each row execute function app.requests_before_update();
create trigger requests_no_delete before delete on app.stage_requests for each row execute function app.refuse_change();

-- ---------- Decisions ----------
create function app.decisions_before_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record; r app.stage_requests; d app.deals;
begin
  select * into a from app.current_actor();
  if a.actor_type <> 'person' then
    raise exception using errcode = 'DP002', message = 'Only a person can approve or decline.';
  end if;
  select * into r from app.stage_requests where id = new.request_id;
  if not found then raise exception using errcode = 'DP006', message = 'Request not found.'; end if;
  -- Deal first, then request: the same order as a fact change, so the two cannot interleave.
  select * into d from app.deals where id = r.deal_id for no key update;
  select * into r from app.stage_requests where id = new.request_id for no key update;
  if r.status in ('stale', 'superseded') then
    raise exception using errcode = 'DP003', message = coalesce(r.status_reason || ' ', '') || 'The request is out of date and must be resubmitted.';
  elsif r.status <> 'pending' then
    raise exception using errcode = 'DP007', message = format('This request was already %s.', r.status);
  elsif new.seen_key_version <> d.key_version or r.key_version <> d.key_version then
    raise exception using errcode = 'DP003', message = 'The deal changed after you opened it. Review it again before deciding.';
  end if;
  new.deal_id := r.deal_id; new.target_stage := r.target_stage; new.note := nullif(btrim(new.note), '');
  new.decided_by := a.actor_email; new.decided_by_name := a.actor_name; new.decided_at := now(); new.used_at := null;
  return new;
end $$;
create trigger decisions_before_insert before insert on app.stage_decisions for each row execute function app.decisions_before_insert();

create function app.decisions_after_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update app.stage_requests set status = new.decision, status_at = now(), status_reason = new.note where id = new.request_id;
  perform app.log(new.deal_id, 'request_' || new.decision, 'stage', null, new.target_stage, null, new.note);
  return null;
end $$;
create trigger decisions_after_insert after insert on app.stage_decisions for each row execute function app.decisions_after_insert();

create function app.decisions_before_update() returns trigger language plpgsql as $$
begin
  if old.used_at is not null or new.used_at is null
     or (to_jsonb(new) - 'used_at') is distinct from (to_jsonb(old) - 'used_at') then
    raise exception using errcode = 'DP008', message = 'A decision cannot be changed.';
  end if;
  return new;
end $$;
create trigger decisions_before_update before update on app.stage_decisions for each row execute function app.decisions_before_update();

-- An approval that did not move its deal in the same transaction cannot be saved.
create function app.approval_used_at_commit() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from app.stage_decisions where id = new.id and decision = 'approved' and used_at is null) then
    raise exception using errcode = 'DP001', message = 'An approval and its stage change must be saved together.';
  end if;
  return null;
end $$;
create constraint trigger approval_used_at_commit after insert on app.stage_decisions
  deferrable initially deferred for each row execute function app.approval_used_at_commit();

-- ---------- Duplicate holds ----------
create function app.holds_before_write() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.note := null; new.decided_by := null; new.decided_by_name := null; new.decided_at := null;
    new.proposed_by_type := a.actor_type; new.proposed_by_name := a.actor_name; new.proposed_at := now();
    return new;
  end if;
  if a.actor_type <> 'person' then
    raise exception using errcode = 'DP002', message = 'Only a person can settle a possible duplicate.';
  end if;
  if old.status <> 'pending' then
    raise exception using errcode = 'DP007', message = 'This possible duplicate was already settled.';
  end if;
  if new.status = 'pending' or new.proposal is distinct from old.proposal or new.matched_deal_id <> old.matched_deal_id then
    raise exception using errcode = 'DP005', message = 'Choose how to settle the possible duplicate.';
  end if;
  new.decided_by := a.actor_email; new.decided_by_name := a.actor_name; new.decided_at := now();
  return new;
end $$;
create trigger holds_before_write before insert or update on app.duplicate_holds for each row execute function app.holds_before_write();

create function app.holds_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    perform app.log(new.matched_deal_id, 'duplicate_held', null, null, left(new.proposal ->> 'name', 200), left(new.proposal ->> 'source', 300), null);
  else
    perform app.log(new.matched_deal_id, 'duplicate_settled', null, null, new.status, null, new.note);
  end if;
  return null;
end $$;
create trigger holds_logged after insert or update on app.duplicate_holds for each row execute function app.holds_logged();
create trigger holds_no_delete before delete on app.duplicate_holds for each row execute function app.refuse_change();

-- ---------- Notes, questions, deadlines ----------
create function app.notes_before_insert() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  new.actor_type := a.actor_type; new.actor_name := a.actor_name; new.created_at := now();
  return new;
end $$;
create trigger notes_before_insert before insert on app.notes for each row execute function app.notes_before_insert();
create function app.notes_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin perform app.log(new.deal_id, 'note_added', null, null, new.body, new.source, null); return null; end $$;
create trigger notes_logged after insert on app.notes for each row execute function app.notes_logged();
create trigger notes_append_only before update or delete on app.notes for each row execute function app.refuse_change();

create function app.questions_before_write() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  if tg_op = 'INSERT' then
    new.status := 'open'; new.answer := null; new.answered_by_name := null; new.answered_at := null;
    new.asked_by_type := a.actor_type; new.asked_by_name := a.actor_name; new.asked_at := now();
  else
    if old.status = 'answered' then
      raise exception using errcode = 'DP007', message = 'This question was already answered.';
    end if;
    if new.status <> 'answered' then
      raise exception using errcode = 'DP005', message = 'Answer the question to close it.';
    end if;
    new.answered_by_name := a.actor_name; new.answered_at := now();
  end if;
  return new;
end $$;
create trigger questions_before_write before insert or update on app.open_questions for each row execute function app.questions_before_write();
create function app.questions_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then perform app.log(new.deal_id, 'question_asked', null, null, new.question, null, null);
  else perform app.log(new.deal_id, 'question_answered', null, new.question, new.answer, null, null); end if;
  return null;
end $$;
create trigger questions_logged after insert or update on app.open_questions for each row execute function app.questions_logged();
create trigger questions_no_delete before delete on app.open_questions for each row execute function app.refuse_change();

create function app.deadlines_before_write() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare a record;
begin
  select * into a from app.current_actor();
  if tg_op = 'INSERT' then
    new.status := 'open'; new.done_at := null; new.actor_type := a.actor_type; new.actor_name := a.actor_name; new.created_at := now();
  elsif new.status is distinct from old.status then
    new.done_at := case when new.status = 'done' then now() end;
  end if;
  return new;
end $$;
create trigger deadlines_before_write before insert or update on app.deadlines for each row execute function app.deadlines_before_write();
create function app.deadlines_logged() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    perform app.log(new.deal_id, 'deadline_added', null, null, new.label || ', ' || new.due_on::text, new.source, null);
  elsif new.status is distinct from old.status then
    perform app.log(new.deal_id, 'deadline_changed', null, old.label || ', ' || old.due_on::text || ': ' || old.status, new.status, null, null);
  end if;
  return null;
end $$;
create trigger deadlines_logged after insert or update on app.deadlines for each row execute function app.deadlines_logged();
create trigger deadlines_no_delete before delete on app.deadlines for each row execute function app.refuse_change();

-- ---------- Role permissions ----------
revoke all on all tables in schema app from public;
revoke execute on all functions in schema app from public;
grant usage on schema app to app_human, app_agent;

grant select on app.deals, app.facts, app.buy_box_checks, app.stage_requests, app.stage_decisions, app.duplicate_holds,
  app.notes, app.open_questions, app.deadlines, app.history to app_human, app_agent;
grant select on app.people to app_human;

grant insert (name, received_on, source), update (name, stage) on app.deals to app_human, app_agent;
grant insert (separate_key), update (separate_key) on app.deals to app_human;
grant insert (deal_id, field, value_num, street, city, state, raw_text, basis, source, source_date, relation) on app.facts to app_human, app_agent;
grant insert (deal_id, target_stage, reason, replaces_request_id) on app.stage_requests to app_human, app_agent;
grant insert (request_id, decision, note, seen_key_version) on app.stage_decisions to app_human;
grant insert (matched_deal_id, proposal) on app.duplicate_holds to app_human, app_agent;
grant update (status, note) on app.duplicate_holds to app_human;
grant insert (deal_id, body, source) on app.notes to app_human, app_agent;
grant insert (deal_id, question), update (status, answer) on app.open_questions to app_human, app_agent;
grant insert (deal_id, label, due_on, source), update (status) on app.deadlines to app_human, app_agent;

grant execute on function app.business_time_zone(), app.today(), app.is_gated(text), app.run_buy_box(uuid),
  app.current_actor(), app.normalize_words(text), app.normalize_street(text), app.normalize_city(text), app.normalize_state(text),
  app.property_key(text, text, text), app.find_duplicate(text, text, text, uuid), app.lock_property(text),
  app.fmt(numeric), app.fmt_fact(text, numeric), app.fact_text(app.facts), app.field_label(text)
  to app_human, app_agent;

-- ---------- The people allowlist ----------
insert into app.people (email, name, role) values
  ('alex@example.com', 'Alex', 'admin'),
  ('sam@example.com', 'Sam', 'member');
