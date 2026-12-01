-- ============================================================
--  Update 23: Meine Stats – neue Spielart «Grümpel-/Spassturnier»
--  (spielart = 'spass'). Solche Spiele zählen in der Übersicht
--  nicht (weder Trainer noch Spieler), bleiben aber unter Spiele
--  und in den Analysen sichtbar.
--  «sBest Zwöi» wird auf diese Spielart umgestellt.
--  Mehrmals ausführen ist ok (ändert nichts mehr).
-- ============================================================
alter table public.ms_spiele drop constraint if exists ms_spiele_spielart_check;
alter table public.ms_spiele add constraint ms_spiele_spielart_check
  check (spielart in ('meisterschaft', 'cup', 'test', 'turnier', 'spass', 'ko', 'playoff', 'abstieg', 'laenderspiel'));

update public.ms_spiele s set spielart = 'spass'
from public.ms_abschnitte a
where a.id = s.abschnitt_id and a.kategorie = 'sBest Zwöi' and s.spielart = 'turnier';

-- Kontrolle: alle Grümpel-/Spassturnier-Spiele
select a.saison, a.kategorie, s.datum, s.zeit, s.spielart
from public.ms_spiele s join public.ms_abschnitte a on a.id = s.abschnitt_id
where s.spielart = 'spass'
order by s.datum, s.zeit;
