-- ============================================================
--  Update 22: Meine Stats – «sBest Zwöi» 2026 (Turnier der besten
--  2. Mannschaften), 2./3. Mai 2026, Dreifachturnhalle Sarnen.
--  UHC Lions Konolfingen (Herren GF 2. Liga), Saison 2025/26:
--  Gruppe B, Rang 5 von 7, keine Finalrunde.
--
--  Neu: «ich» kann bei Spieler-Spielen auch «feld» sein
--  (= auf dem Feld gespielt statt im Tor).
--
--  Bricht ab (ohne etwas zu ändern), wenn Konolfingen/der
--  Meisterschafts-Block 2025/26 fehlt oder das Turnier schon
--  eingetragen ist.
-- ============================================================

-- 1) neuer Wert «feld» für ich
alter table public.ms_spiele drop constraint if exists ms_spiele_ich_check;
alter table public.ms_spiele add constraint ms_spiele_ich_check
  check (ich in ('dabei', 'nicht', 'tor', 'ersatz', 'feld'));

-- 2) Turnier eintragen
do $$
declare
  v_kon uuid;
  blk   uuid;
  hal   uuid;
  v     jsonb := '{}';
  k     text;
  n     text;
  id_   uuid;
  -- Kurzname im Turnier → Vereinsname in Meine Stats
  namen constant text[][] := array[
    ['Konolfingen',   'UHC Lions Konolfingen'],
    ['Thun',          'UHC Thun'],
    ['Uetigen',       'UHT Uetigen'],
    ['Corcelles',     'Corcelles-Cormondrèche'],
    ['Bern',          'Bern Capitals'],
    ['Uster',         'UHC Uster'],
    ['Appenzell',     'UHC Appenzell'],
    ['Ad Astra',      'Ad Astra Sarnen'],
    ['Pfannenstiel',  'UHC Pfannenstiel'],
    ['Herisau',       'UHC Herisau'],
    ['Sarganserland', 'UHC Sarganserland'],
    ['Limmattal',     'Unihockey Limmattal'],
    ['Red Devils',    'Red Devils March-Höfe Altendorf'],
    ['Eschenbach',    'UHC Eschenbach']];
begin
  select id into v_kon from public.ms_vereine where name = 'UHC Lions Konolfingen';
  if v_kon is null then raise exception 'Verein UHC Lions Konolfingen nicht gefunden – nichts geändert.'; end if;
  if not exists (select 1 from public.ms_abschnitte where bereich = 'spieler' and saison = '2025/26'
                 and verein_id = v_kon and geloescht_am is null) then
    raise exception 'Spieler-Saison 2025/26 bei Konolfingen nicht gefunden – nichts geändert.';
  end if;
  if exists (select 1 from public.ms_abschnitte where bereich = 'spieler' and saison = '2025/26' and verein_id = v_kon
             and kategorie = 'sBest Zwöi' and geloescht_am is null) then
    raise exception 'sBest Zwöi 2025/26 ist schon eingetragen – nichts geändert.';
  end if;

  -- Vereine suchen (gross/klein egal) oder neu anlegen
  for i in 1 .. array_length(namen, 1) loop
    k := namen[i][1]; n := namen[i][2];
    select id into id_ from public.ms_vereine where lower(name) = lower(n) limit 1;
    if id_ is null then
      insert into public.ms_vereine (name) values (n) returning id into id_;
    end if;
    v := v || jsonb_build_object(k, id_);
  end loop;

  -- Halle
  insert into public.ms_hallen (ort, name) values ('Sarnen', 'Dreifachturnhalle') on conflict (ort, name) do nothing;
  select id into hal from public.ms_hallen where ort = 'Sarnen' and name = 'Dreifachturnhalle';

  -- Block (gleiches Team wie die Meisterschaft → gleiches Dropdown)
  insert into public.ms_abschnitte (bereich, saison, kategorie, verein_id, team, notiz)
  values ('spieler', '2025/26', 'sBest Zwöi', v_kon, 'Herren GF 2. Liga',
          'Turnier der besten 2. Mannschaften, 2./3. Mai 2026 in Sarnen. Gruppe B: Rang 5 von 7, keine Finalrunde. '
          || 'Halbfinals: Herisau – Uster 2:3, Thun – Sarganserland 3:2. Final: Thun – Uster 4:2, '
          || 'kleiner Final: Herisau – Sarganserland 4:3.')
  returning id into blk;

  -- Spiele (tore1 = wir, tore2 = Gegner)
  insert into public.ms_spiele (abschnitt_id, datum, zeit, halle_id, gegner_id, tore1, tore2, spielart, liga, ich, notiz) values
    (blk, '2026-05-02', '09:40', hal, (v->>'Thun')::uuid,         1, 8, 'turnier', null, 'tor',    'Gruppe B · Sporthalle (SH)'),
    (blk, '2026-05-02', '11:40', hal, (v->>'Uster')::uuid,        2, 3, 'turnier', null, 'tor',    'Gruppe B · Dreifachhalle (DFH)'),
    (blk, '2026-05-02', '14:20', hal, (v->>'Appenzell')::uuid,    4, 3, 'turnier', null, 'ersatz', 'Gruppe B · Sporthalle (SH)'),
    (blk, '2026-05-02', '15:40', hal, (v->>'Uetigen')::uuid,      2, 3, 'turnier', null, 'ersatz', 'Gruppe B · Dreifachhalle (DFH)'),
    (blk, '2026-05-03', '09:00', hal, (v->>'Ad Astra')::uuid,     4, 3, 'turnier', null, 'feld',   'Gruppe B · Sporthalle (SH)'),
    (blk, '2026-05-03', '10:20', hal, (v->>'Pfannenstiel')::uuid, 3, 4, 'turnier', null, 'feld',   'Gruppe B · Dreifachhalle (DFH)');

  -- Gruppentabellen (S/U/N aus den Resultaten berechnet)
  insert into public.ms_tabellen (abschnitt_id, titel, rang, verein_id, eigenes, sp, s, u, n, tore, gegentore, punkte)
  select blk, t.titel, t.rang, (v->>t.k)::uuid, t.k = 'Konolfingen', 6, t.s, t.u, t.n, t.tore, t.gt, t.p
  from (values
    ('Gruppe A', 1, 'Herisau',       4, 1, 1, 30, 18,  9),
    ('Gruppe A', 2, 'Sarganserland', 4, 1, 1, 20, 13,  9),
    ('Gruppe A', 3, 'Bern',          3, 2, 1, 27, 20,  8),
    ('Gruppe A', 4, 'Limmattal',     3, 1, 2, 23, 25,  7),
    ('Gruppe A', 5, 'Red Devils',    3, 0, 3, 22, 20,  6),
    ('Gruppe A', 6, 'Eschenbach',    0, 2, 4, 17, 30,  2),
    ('Gruppe A', 7, 'Corcelles',     0, 1, 5, 11, 24,  1),
    ('Gruppe B', 1, 'Thun',          5, 1, 0, 30, 15, 11),
    ('Gruppe B', 2, 'Uster',         4, 2, 0, 24, 12, 10),
    ('Gruppe B', 3, 'Ad Astra',      3, 1, 2, 24, 17,  7),
    ('Gruppe B', 4, 'Pfannenstiel',  3, 0, 3, 22, 21,  6),
    ('Gruppe B', 5, 'Konolfingen',   2, 0, 4, 16, 24,  4),
    ('Gruppe B', 6, 'Uetigen',       1, 1, 4, 15, 25,  3),
    ('Gruppe B', 7, 'Appenzell',     0, 1, 5,  9, 26,  1)
  ) as t(titel, rang, k, s, u, n, tore, gt, p);
end $$;

-- Kontrolle: 6 Spiele
select s.datum, s.zeit, v.name as gegner, s.tore1 || ':' || s.tore2 as resultat, s.ich
from public.ms_spiele s
join public.ms_abschnitte a on a.id = s.abschnitt_id
left join public.ms_vereine v on v.id = s.gegner_id
where a.kategorie = 'sBest Zwöi' and a.geloescht_am is null
order by s.datum, s.zeit;
