-- Deal Pipeline: tables. Applied by the owner role. app_human and app_agent must already exist.
do $$
begin
  if (select count(*) from pg_roles where rolname in ('app_human', 'app_agent')) <> 2 then
    raise exception 'Create the login roles app_human and app_agent before migrating.';
  end if;
  if exists (select 1 from pg_roles where rolname in ('app_human', 'app_agent')
             and (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication)) then
    raise exception 'app_human and app_agent must not have any administrative attribute.';
  end if;
  if exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.member
             where r.rolname in ('app_human', 'app_agent')) then
    raise exception 'app_human and app_agent must not be members of any other role.';
  end if;
  execute format('revoke all on database %I from public', current_database());
  execute format('grant connect on database %I to app_human, app_agent', current_database());
end $$;

-- Nothing the owner creates later is callable by everyone unless a migration says so.
alter default privileges revoke execute on functions from public;

create table app.people (
  email  text primary key check (email = lower(btrim(email)) and email like '%_@_%'),
  name   text not null,
  role   text not null check (role in ('admin', 'member')),
  active boolean not null default true
);

create table app.deals (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (length(btrim(name)) between 1 and 200),
  stage            text not null default 'New'
                   check (stage in ('New','Screening','Underwriting','LOI','Under Contract','Closed','Passed')),
  stage_entered_at timestamptz not null default now(),
  received_on      date not null,
  source           text not null check (length(btrim(source)) between 1 and 300),
  -- Normalized address, maintained by trigger from the address fact.
  property_key     text,
  street_key       text,
  city_key         text,
  state_key        text,
  -- Set only by a person: "this really is a different deal at the same address".
  separate_key          text,
  separate_confirmed_by text references app.people (email),
  -- key_version rises whenever a key fact changes. Approvals are tied to it.
  key_version      integer not null default 1,
  key_facts        jsonb not null default '{}',
  buy_box_result   text not null default 'needs_info' check (buy_box_result in ('pass','fail','needs_info')),
  buy_box_at       timestamptz,
  created_at       timestamptz not null default now(),
  created_by_type  text not null default '' check (created_by_type in ('person','agent','system')),
  created_by_name  text not null default ''
);
create unique index deals_one_per_property on app.deals (property_key)
  where separate_key is null or separate_key <> property_key;
create index deals_street on app.deals (street_key);
create index deals_stage on app.deals (stage);

create table app.facts (
  id            bigint generated always as identity primary key,
  deal_id       uuid not null references app.deals (id),
  field         text not null check (field in
                ('address','size_sf','suites','leased','year_built','clear_height_ft','price','cap_rate')),
  value_num     numeric,
  street        text check (length(street) <= 200),
  city          text check (length(city) <= 100),
  state         text check (length(state) <= 50),
  -- The source's own words when it gave no usable value, e.g. "Make an offer".
  raw_text      text check (length(raw_text) <= 500),
  basis         text check (basis in ('in_place','pro_forma','unstated')),
  source        text not null check (length(btrim(source)) between 1 and 300),
  source_date   date not null,
  -- 'replaces' retires earlier values; 'conflicts' keeps both visible until someone settles it.
  relation      text not null default 'replaces' check (relation in ('replaces','conflicts')),
  status        text not null default 'active' check (status in ('active','superseded')),
  superseded_at timestamptz,
  actor_type    text not null default '',
  actor_name    text not null default '',
  created_at    timestamptz not null default now(),
  constraint facts_shape check (
    case when field = 'address'
      then value_num is null and (coalesce(street, city, state, raw_text) is not null)
      else street is null and city is null and state is null and (value_num is not null or raw_text is not null)
    end),
  constraint facts_basis_only_on_cap_rate check (basis is null or field = 'cap_rate'),
  constraint facts_address_has_one_value check (field <> 'address' or relation = 'replaces'),
  -- Upper bounds also reject NaN and Infinity.
  constraint facts_range check (value_num is null or case field
    when 'size_sf'         then value_num >= 0 and value_num < 1e9
    when 'suites'          then value_num >= 0 and value_num < 1e6 and value_num = trunc(value_num)
    when 'leased'          then value_num >= 0 and value_num <= 1
    when 'year_built'      then value_num between 1600 and 2200 and value_num = trunc(value_num)
    when 'clear_height_ft' then value_num >= 0 and value_num < 1000
    when 'price'           then value_num >= 0 and value_num < 1e12
    when 'cap_rate'        then value_num > -1 and value_num < 1
    else false end)
);
create index facts_active on app.facts (deal_id, field) where status = 'active';

create table app.buy_box_checks (
  deal_id     uuid not null references app.deals (id),
  check_key   text not null,
  position    smallint not null,
  label       text not null,
  rule        text not null,
  result      text not null check (result in ('pass','fail','needs_info')),
  value_used  text,
  reason      text,
  flag        text,
  computed_at timestamptz not null default now(),
  primary key (deal_id, check_key)
);

create table app.stage_requests (
  id                  uuid primary key default gen_random_uuid(),
  deal_id             uuid not null references app.deals (id),
  target_stage        text not null check (target_stage in ('LOI','Under Contract','Closed','Passed')),
  reason              text not null check (length(btrim(reason)) between 1 and 4000),
  replaces_request_id uuid references app.stage_requests (id),
  from_stage          text not null default '',
  status              text not null default 'pending'
                      check (status in ('pending','stale','approved','declined','superseded')),
  status_reason       text,
  status_at           timestamptz,
  key_version         integer not null default 0,
  -- Exactly what the approver is being asked about: key facts and every check at request time.
  snapshot            jsonb not null default '{}',
  requested_by_type   text not null default '',
  requested_by_name   text not null default '',
  requested_by_email  text,
  requested_at        timestamptz not null default now()
);
create unique index stage_requests_one_pending on app.stage_requests (deal_id, target_stage) where status = 'pending';
create index stage_requests_deal on app.stage_requests (deal_id);

create table app.stage_decisions (
  id               uuid primary key default gen_random_uuid(),
  request_id       uuid not null unique references app.stage_requests (id),
  decision         text not null check (decision in ('approved','declined')),
  note             text check (length(note) <= 4000),
  -- The version of the key facts the person had on screen.
  seen_key_version integer not null,
  deal_id          uuid not null references app.deals (id),
  target_stage     text not null,
  decided_by       text not null references app.people (email),
  decided_by_name  text not null,
  decided_at       timestamptz not null default now(),
  used_at          timestamptz
);
create index stage_decisions_deal on app.stage_decisions (deal_id);

create table app.duplicate_holds (
  id               uuid primary key default gen_random_uuid(),
  matched_deal_id  uuid not null references app.deals (id),
  proposal         jsonb not null check (jsonb_typeof(proposal) = 'object' and length(proposal::text) <= 60000),
  status           text not null default 'pending' check (status in ('pending','merged','kept_existing','separate')),
  note             text check (length(note) <= 4000),
  proposed_by_type text not null default '',
  proposed_by_name text not null default '',
  proposed_at      timestamptz not null default now(),
  decided_by       text references app.people (email),
  decided_by_name  text,
  decided_at       timestamptz
);
create unique index duplicate_holds_once on app.duplicate_holds (matched_deal_id, md5(proposal::text)) where status = 'pending';

create table app.notes (
  id         uuid primary key default gen_random_uuid(),
  deal_id    uuid not null references app.deals (id),
  body       text not null check (length(btrim(body)) between 1 and 10000),
  source     text check (length(source) <= 300),
  actor_type text not null default '',
  actor_name text not null default '',
  created_at timestamptz not null default now()
);
create index notes_deal on app.notes (deal_id);

create table app.open_questions (
  id               uuid primary key default gen_random_uuid(),
  deal_id          uuid not null references app.deals (id),
  question         text not null check (length(btrim(question)) between 1 and 1000),
  status           text not null default 'open' check (status in ('open','answered')),
  answer           text check (length(answer) <= 4000),
  asked_by_type    text not null default '',
  asked_by_name    text not null default '',
  asked_at         timestamptz not null default now(),
  answered_by_name text,
  answered_at      timestamptz,
  constraint answered_has_answer check (status = 'open' or length(btrim(coalesce(answer, ''))) > 0)
);
create index open_questions_deal on app.open_questions (deal_id);

create table app.deadlines (
  id         uuid primary key default gen_random_uuid(),
  deal_id    uuid not null references app.deals (id),
  label      text not null check (length(btrim(label)) between 1 and 200),
  due_on     date not null,
  source     text not null check (length(btrim(source)) between 1 and 300),
  status     text not null default 'open' check (status in ('open','done')),
  actor_type text not null default '',
  actor_name text not null default '',
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index deadlines_deal on app.deadlines (deal_id);

create table app.history (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default clock_timestamp(),
  -- Rows written by one action share a change_id.
  change_id   text not null default pg_current_xact_id()::text,
  deal_id     uuid references app.deals (id),
  actor_type  text not null check (actor_type in ('person','agent','system')),
  actor_name  text not null,
  actor_email text,
  action      text not null,
  field       text,
  old_value   text,
  new_value   text,
  source      text,
  note        text
);
create index history_deal on app.history (deal_id, id desc);
