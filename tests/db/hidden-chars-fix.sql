-- A stand-in for the issue 21 fix, used only by the self-test on a throwaway database:
-- refuses hidden direction and zero-width characters in every free-text column, so the checks can be seen to pass.
do $$
declare t record; cls text := E'[\\u202A-\\u202E\\u2066-\\u2069\\u200B-\\u200F\\uFEFF]';
begin
  for t in select * from (values ('deals','name'),('deals','source'),('facts','street'),('facts','city'),('facts','state'),('facts','raw_text'),('facts','source'),
    ('notes','body'),('notes','source'),('open_questions','question'),('open_questions','answer'),('deadlines','label'),('deadlines','source'),
    ('stage_requests','reason'),('stage_decisions','note'),('duplicate_holds','note')) v(tab, col)
  loop execute format('alter table app.%I add constraint %I check (%I !~ %L)', t.tab, 'no_hidden_' || t.col, t.col, cls); end loop;
  execute format('alter table app.duplicate_holds add constraint no_hidden_proposal check (proposal::text !~ %L)', cls);
end $$;
