-- For matching addresses only; what is stored and shown never changes.
--   "Peña" and "Pena" are the same street. So is a street spelled with Cyrillic or Greek letters that look Latin.
--   A letter that is still not A to Z after that means the check cannot be trusted, so people are told.

-- Accents off, full-width forms to plain ones, and Latin letters such as Ø to the letter they are read as.
create function app.fold_accents(p text) returns text language sql immutable as $$
  select replace(replace(replace(replace(replace(replace(replace(
    translate(regexp_replace(normalize(app.clean_text(p, false), NFKD), '[\u0300-\u036F]', '', 'g'), E'\u0110\u0111\u00D0\u00F0\u0126\u0127\u0131\u0141\u0142\u00D8\u00F8\u0166\u0167\u0251\u0261', 'DDDDHHILLOOTTAG'),
    E'\u00DF', 'SS'), E'\u1E9E', 'SS'), E'\u00C6', 'AE'), E'\u00E6', 'AE'), E'\u0152', 'OE'), E'\u0153', 'OE'), E'\u02BC', '''')
$$;

-- True when a letter outside A to Z is left. Digits, spaces, punctuation and symbols are not letters.
create function app.has_other_letters(p text) returns boolean language sql immutable as $$
  select coalesce(app.fold_accents(p) ~ '[^\u0001-\u00BF\u00D7\u00F7\u02B9-\u02BF\u2000-\u2BFF\u3000-\u3004\u3008-\u3020\uFE0E\uFE0F\U0001F000-\U0001FAFF]', false)
$$;

create function app.fold_for_match(p text) returns text language sql immutable as $$
  select translate(app.fold_accents(p), E'\u0410\u0430\u0412\u0432\u0415\u0435\u0405\u0455\u0406\u0456\u0408\u0458\u041A\u043A\u041C\u043C\u041D\u043D\u041E\u043E\u0420\u0440\u0421\u0441\u0422\u0442\u0423\u0443\u04AE\u04AF\u0425\u0445\u0500\u0501\u051A\u051B\u051C\u051D\u04BA\u04BB\u04C0\u04CF\u0391\u03B1\u0392\u03B2\u0395\u03B5\u0396\u03B6\u0397\u03B7\u0399\u03B9\u039A\u03BA\u039C\u039D\u03BD\u039F\u03BF\u03A1\u03C1\u03A4\u03C4\u03A5\u03C5\u03A7\u03C7\u03B3\u03F9\u03F2\u037F\u03F3', 'AABBEESSIIJJKKMMHHOOPPCCTTYYYYXXDDQQWWHHILAABBEEZZHNIIKKMNVOOPPTTYUXXYCCJJ')
$$;

-- Letters that cannot be mapped stay in the words, so two different streets do not become the same one.
create or replace function app.normalize_words(p text) returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(regexp_replace(upper(app.fold_for_match(coalesce(p, ''))), '[.''\u2018\u2019\u02B9-\u02BF]', '', 'g'),
    '[\u0001-\u0022\u0024-\u002F\u003A-\u0040\u005B-\u00BF\u00D7\u00F7\u2000-\u2BFF\u3000-\u3004\u3008-\u3020\uFE0E\uFE0F\U0001F000-\U0001FAFF]+', ' ', 'g')), '')
$$;

create or replace function app.normalize_street(p text) returns text language plpgsql immutable as $$
declare s text := upper(app.fold_for_match(coalesce(p, ''))); out text;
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

revoke execute on function app.fold_accents(text), app.has_other_letters(text), app.fold_for_match(text) from public;
grant execute on function app.clean_text(text, boolean), app.fold_accents(text), app.has_other_letters(text), app.fold_for_match(text) to app_human, app_agent;

-- Refile the deals already here. This changes how they are looked up, not what anyone recorded, so it is not history:
-- the triggers are off for these statements only. A deal that turns out to share an address with another keeps its old
-- key, because one address cannot be filed twice; its page then asks a person whether the two are the same.
alter table app.deals disable trigger user;
do $$
declare d record; k text;
begin
  for d in select x.id, x.property_key, x.separate_key, f.street, f.city, f.state
           from app.deals x join app.facts f on f.deal_id = x.id and f.field = 'address' and f.status = 'active'
           order by x.created_at, x.id loop
    k := app.property_key(d.street, d.city, d.state);
    continue when k is not distinct from d.property_key;
    if d.separate_key is not distinct from d.property_key or app.find_duplicate(d.street, d.city, d.state, d.id) is null then
      update app.deals set property_key = k, street_key = app.normalize_street(d.street), city_key = app.normalize_city(d.city),
        state_key = app.normalize_state(d.state),
        separate_key = case when d.separate_key is not null and d.separate_key = d.property_key then k else separate_key end
      where id = d.id;
    end if;
  end loop;
end $$;
alter table app.deals enable trigger user;
