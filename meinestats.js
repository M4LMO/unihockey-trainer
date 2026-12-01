// ============================================================
//  Tool: Meine Stats – persönliche Statistik (nur Admin + Zuschauer:in)
//  Eigene Spiele als Trainer, als Spieler (Goalie) und als Fan,
//  Rangtabellen und Auswertungen. Unabhängig von den Teams der App.
//
//  Ansichten (Hash):
//    #/meinestats              Übersicht (Karriere-Total)
//    #/meinestats/spiele       Spiele pro Saison/Team (erfassen, ändern)
//    #/meinestats/analysen     Karte, Goalie, Rekorde, Saisons, Meilensteine, Duell, Kalender, Fan
//    #/meinestats/verwaltung   Vereine, Hallen, Papierkorb
// ============================================================
import { sb } from './supabase.js';
import { esc, toast, fehlerText } from './ui.js';
import { ladeIch, sperrGrund } from './kontext.js';
import * as M from './meinestats-logik.js';
import * as K from './meinestats-karte.js';

const TABS = { uebersicht: 'Übersicht', spiele: 'Spiele', analysen: 'Analysen', verwaltung: '⚙️' };
const TABELLEN = ['ms_vereine', 'ms_hallen', 'ms_abschnitte', 'ms_spiele', 'ms_tabellen'];   // ms_werdegang separat (darf fehlen)
const SPEICHER = 'tt-meinestats';
const AN = { goalie: '🥅 Goalie', rekorde: '🏆 Rekorde', saisons: '📈 Saisons', meilen: '🏅 Meilensteine', duell: '⚔️ Duell', kalender: '🗓️ Kalender', fan: '👀 Fan', karte: '🗺️ Karte' };
// Spalten der Rangtabelle (Editor)
const SPALTEN = [['rang', '#'], ['sp', 'Sp'], ['s', 'S'], ['u', 'U'], ['snv', 'SnV'], ['nnv', 'NnV'], ['n', 'N'], ['tore', 'T'], ['gegentore', 'GT'], ['punkte', 'P']];
const plural = (n, ein, mehr) => `${n} ${n === 1 ? ein : mehr}`;
const kpi = (wert, text, sub = '') => `<div><b>${wert}</b><small>${text}</small>${sub ? `<em>${sub}</em>` : ''}</div>`;
const heute = () => new Date().toISOString().slice(0, 10);

function getEinst() { try { return JSON.parse(localStorage.getItem(SPEICHER)) || {}; } catch { return {}; } }
function setEinst(neu) { try { localStorage.setItem(SPEICHER, JSON.stringify({ ...getEinst(), ...neu })); } catch {} }

function ladeCss() {
  if (document.querySelector('link[data-meinestats]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = 'meinestats.css' + (window.APP_V ? `?v=${encodeURIComponent(window.APP_V)}` : ''); l.dataset.meinestats = '1';
  document.head.appendChild(l);
}

async function ladeAlle(tab) {
  const rows = [];
  for (let von = 0; ; von += 1000) {
    const { data, error } = await sb.from(tab).select('*').range(von, von + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

// ================================================================
export async function mount(root) {
  ladeCss();
  const ich = await ladeIch().catch(() => null);
  if (!ich?.admin) {
    root.innerHTML = `<div class="home"><div class="hinweis"><p>🔒 Dieses Tool gibt es nur für den Admin.</p><a class="btn primary" href="#/">Zur Startseite</a></div></div>`;
    return () => {};
  }
  const ro = !!ich.nurLesen;

  const teile = location.hash.replace(/^#\/?/, '').split('/');
  let tab = TABS[teile[1]] ? teile[1] : teile[1] === 'auswertung' ? 'analysen' : 'uebersicht';   // «Auswertung» gibt es nicht mehr
  const E = getEinst();
  let bereich = M.BEREICHE[E.bereich] ? E.bereich : 'trainer';
  let anTab = AN[E.anTab] ? E.anTab : 'goalie';   // Unter-Tab in «Analysen» (gemerkt)
  const F = {                                                              // Auswahl in «Analysen»
    bereich: E.aBereich || 'alle',
    modus: M.MODI[E.modus] ? E.modus : 'meine',
    // abgewählte Spielarten merken (neue Spielarten sind so automatisch an); alte Einstellung «arten» übernehmen
    arten: Object.keys(M.SPIELARTEN).filter(k => Array.isArray(E.artenAus) ? !E.artenAus.includes(k)
      : Array.isArray(E.arten) ? E.arten.includes(k) || k === 'spass' : true),
    saison: '',
    team: '',        // '' | 'v:<vereinId>' (alle Teams des Vereins) | 't:<vereinId>|<team>'
    kategorie: '',
    suche: '',
    sort: 'anzahl',
    fusion: true,
    gModus: E.gModus === 'saison' ? 'saison' : 'ich',   // Goalie: nur meine Spiele / ganze Saison
    duell: '',         // Duell: gewählter Gegner (heutiger Verein)
    kalSaison: '',     // Kalender: gewählte Saison
    kalTag: '',        // Kalender: angetippter Tag
    fanWahl: null,     // Fan: angetipptes Team oder Liga { typ, key }    // Gegner-Bilanz: fusionierte Vereine unter dem heutigen Verein
    ho: 'halle',     // Hallen-Liste: 'halle' | 'ort'
    hSuche: '',
  };
  const offen = new Set();         // aufgeklappte Saison-Blöcke
  const unterZust = new Map();    // Unter-Blöcke (Turniere): id → auf/zu (von Hand)
  let ersterAufbau = true;
  let vwSuche = '';

  const D = { V: [], H: [], A: [], SP: [], TB: [], WG: [] };
  let junOffen = false;
  // Hallen-Karte (Analysen): Leaflet-Karte, letzte Ansicht, gewählte Halle, «Punkt setzen»-Modus, laufende Suche
  let karte = null, karteAnsicht = null, karteHalle = null, punktSetzen = null, geoLaeuft = false, geoStopp = false;
  let platzOffen = true;          // Liste «Noch genau platzieren» aufgeklappt?
  let geoKette = Promise.resolve();   // automatische Standort-Suche nacheinander (OpenStreetMap: max. 1 Anfrage/Sek.)
  // Neue oder geänderte Halle automatisch auf der Karte platzieren (im Hintergrund)
  function autoStandort(h) {
    if (ro || !hatGeo() || !h?.ort) return;
    geoKette = geoKette.then(async () => {
      try {
        const p = await K.sucheStandort(h);
        if (!p) { toast(`📍 ${M.halleText(h)}: kein Standort gefunden – unter Analysen → Karte von Hand setzen`); return; }
        const { error } = await sb.from('ms_hallen').update(p).eq('id', h.id);
        if (error) return;
        Object.assign(HM.get(h.id) || h, p);
        toast(p.geo === 'ort' ? `📍 ${M.halleText(h)}: nur Ortsmitte gefunden – bitte genau platzieren` : `📍 ${M.halleText(h)} auf der Karte platziert`, 'ok');
      } catch { /* offline – bleibt in der Liste «Noch genau platzieren» */ }
      await new Promise(r => setTimeout(r, 1100));
    });
  }
  function karteWeg() {
    if (!karte) return;
    karteAnsicht = { c: karte.getCenter(), z: karte.getZoom() };
    karte.remove(); karte = null;
  }   // Kapitel «Junioren-Werdegang» aufgeklappt?
  let VM = new Map(), HM = new Map(), AM = new Map();

  root.innerHTML = `<div class="ms"><p class="muted pad">Lade …</p></div>${dialogeHTML()}`;
  const box = root.querySelector('.ms');

  async function laden() {
    const [V, H, A, SP, TB] = await Promise.all(TABELLEN.map(ladeAlle));
    // Junioren-Werdegang (SQL 13) – fehlt die Tabelle noch, einfach leer
    const WG = await ladeAlle('ms_werdegang').catch(e => { if (/PGRST205|42P01|does not exist/i.test(`${e?.code} ${e?.message}`)) return null; throw e; });
    Object.assign(D, { V: V.sort((a, b) => a.name.localeCompare(b.name, 'de')), H, A, SP, TB, WG: WG || [], wgFehlt: !WG });
    VM = new Map(D.V.map(v => [v.id, v])); HM = new Map(H.map(h => [h.id, h])); AM = new Map(A.map(a => [a.id, a]));
    // Datalist nur noch für die Vereine in der Rangtabellen-Bearbeitung (sonst eigene Dropdowns)
    const dl = (id, werte) => { const el = root.querySelector(`#${id}`); if (el) el.innerHTML = [...new Set(werte.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')).map(w => `<option value="${esc(w)}">`).join(''); };
    dl('ms-dl-verein', D.V.map(v => v.name));
  }

  // Aktive (nicht im Papierkorb) Abschnitte + ihre Spiele
  const aktivA = () => D.A.filter(a => !a.geloescht_am);
  const spieleVon = id => M.sortiereSpiele(D.SP.filter(s => s.abschnitt_id === id));
  // Anzeige: neueste oben, Spiele ohne Datum (z.B. abgesagt) bleiben unten
  const neuesteZuerst = liste => [...liste.filter(s => s.datum).reverse(), ...liste.filter(s => !s.datum)];
  const aktiveSpiele = () => { const ids = new Set(aktivA().map(a => a.id)); return D.SP.filter(s => ids.has(s.abschnitt_id)); };
  const bereichVon = sp => AM.get(sp.abschnitt_id)?.bereich;
  const vName = id => VM.get(id)?.name ?? '';
  const vLand = id => { const l = VM.get(id)?.land; return l ? ` <span class="ms-land">${esc(l)}</span>` : ''; };
  // Spalte ms_werdegang.turnier vorhanden? (SQL 19) – leer: annehmen ja
  const hatWgTurnier = () => !D.WG.length || 'turnier' in D.WG[0];
  // Spalte nachfolger_id vorhanden? (SQL 18) – sonst Fusions-Felder ausblenden
  const hatFusion = () => !D.V.length || 'nachfolger_id' in D.V[0];
  // «ab 2025/26» → letzte Saison vor der Fusion «2024/25»
  const bisSaison = ab => { const k = M.saisonSchluessel(ab); return k ? M.saisonName(String(k - 1)) : ab; };
  // Fusionen: damaliger Name bleibt, dazu «→ heute …»
  const heuteVerein = id => M.heutigerVerein(VM, id);
  const heuteHinweis = id => { const h = id && heuteVerein(id); return h && h !== id ? ` <span class="ms-heute">→ heute ${esc(vName(h))}</span>` : ''; };
  const gegnerHTML = sp => sp.gegner_id ? `${esc(vName(sp.gegner_id))}${sp.gegner_zusatz ? ` ${esc(sp.gegner_zusatz)}` : ''}${vLand(sp.gegner_id)}${heuteHinweis(sp.gegner_id)}` : '<span class="muted">–</span>';
  const fanHTML = sp => (sp.heim_id || sp.gast_id)
    ? `${sp.heim_id ? esc(vName(sp.heim_id)) + vLand(sp.heim_id) + heuteHinweis(sp.heim_id) : '?'} – ${sp.gast_id ? esc(vName(sp.gast_id)) + vLand(sp.gast_id) + heuteHinweis(sp.gast_id) : '?'}`
    : '<span class="muted">Teams unbekannt</span>';
  const abschnittTitel = a => a.bereich === 'fan' ? `Fan-Spiele ${a.saison}` : [vName(a.verein_id), a.team].filter(Boolean).join(' – ') || 'Ohne Team';

  // ---- Live-Updates ---------------------------------------------
  let timer;
  // während der Standort-Suche nicht neu zeichnen (sonst flackert die Karte bei jeder gefundenen Halle)
  const spaeter = () => { clearTimeout(timer); timer = setTimeout(() => laden().then(() => { if (!geoLaeuft) zeichneTab(); }).catch(() => {}), 500); };
  const kanal = sb.channel('meinestats-live');
  for (const table of [...TABELLEN, 'ms_werdegang']) kanal.on('postgres_changes', { event: '*', schema: 'public', table }, spaeter);
  kanal.subscribe();
  const aufraeumen = () => { clearTimeout(timer); sb.removeChannel(kanal); karteWeg(); geoStopp = true; };

  try { await laden(); zeichne(); }
  catch (e) {
    const fehlt = /ms_|does not exist|PGRST205|42P01/i.test(`${e?.code} ${e?.message}`);
    box.innerHTML = `<p class="error pad">${fehlt ? 'Die Datenbank für «Meine Stats» ist noch nicht eingerichtet (SQL 09 ausführen).' : esc(fehlerText(e))}</p>`;
  }
  return aufraeumen;

  // ==============================================================
  function zeichne() {
    box.innerHTML = `
      <a href="#/" class="zurueck">← Hauptseite</a>
      ${ro ? `<div class="banner">${esc(sperrGrund(null, ich))}</div>` : ''}
      <div class="seg ms-tabs">${Object.entries(TABS).map(([k, t]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}" ${k === 'verwaltung' ? 'title="Verwaltung" aria-label="Verwaltung"' : ''}>${t}</button>`).join('')}</div>
      <div class="ms-tab"></div>
      ${!ro ? '<button class="fab ms-fab" title="Neue Saison / neues Team" aria-label="Neue Saison / neues Team" hidden>＋</button>' : ''}`;
    box.querySelector('.ms-tabs').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      tab = b.dataset.t;
      box.querySelectorAll('.ms-tabs button').forEach(x => x.classList.toggle('on', x === b));
      zeichneTab(); window.scrollTo(0, 0);
    };
    box.querySelector('.ms-fab')?.addEventListener('click', () => oeffneAbschnitt(null));
    zeichneTab();
  }

  function zeichneTab() {
    const ziel = box.querySelector('.ms-tab');
    if (!ziel) return;
    history.replaceState(null, '', tab === 'uebersicht' ? '#/meinestats' : `#/meinestats/${tab}`);
    const fab = box.querySelector('.ms-fab');
    if (fab) fab.hidden = tab !== 'spiele';
    ziel.onclick = null;
    karteWeg();
    if (tab === 'uebersicht') tabUebersicht(ziel);
    else if (tab === 'spiele') tabSpiele(ziel);
    else if (tab === 'analysen') tabAnalysen(ziel);
    else tabVerwaltung(ziel);
  }

  // ==============================================================
  //  ÜBERSICHT (Karriere-Total)
  // ==============================================================
  function tabUebersicht(ziel) {
    const alle = aktiveSpiele();
    const von = b => alle.filter(s => bereichVon(s) === b);
    // Grümpel-/Spassturniere zählen in der Übersicht nie, beim Spieler auch keine Testspiele (Hinweise in den Karten)
    const tr = von('trainer').filter(s => s.spielart !== 'spass'), spl = von('spieler').filter(s => s.spielart !== 'test' && s.spielart !== 'spass'), fan = von('fan').filter(s => !s.abgesagt);
    const trDabei = tr.filter(s => M.zaehlt(s, 'trainer', 'meine'));
    const bT = M.bilanz(trDabei);
    const imTor = spl.filter(s => M.zaehlt(s, 'spieler', 'meine'));
    const blatt = spl.filter(s => M.zaehlt(s, 'spieler', 'blatt'));
    const bS = M.bilanz(imTor);
    const ersteS = M.sortiereSpiele(blatt.filter(s => s.datum))[0];
    const aB = b => aktivA().filter(a => a.bereich === b);
    const teamsT = new Set(aB('trainer').map(a => `${a.verein_id}|${a.team}`)).size;
    const vereineS = new Set(aB('spieler').map(a => a.verein_id).filter(Boolean)).size;
    const live = fan.filter(s => s.livestream).length;
    const fanTeams = M.zaehle(fan.flatMap(s => [s.heim_id, s.gast_id]), x => x)[0];
    const ligen = new Set(fan.map(s => s.liga).filter(Boolean)).size;
    // Fan-Spiele werden erst seit dieser Saison erfasst (früheste Fan-Saison, kurz: «26/27»)
    const fanErste = aB('fan').map(a => M.saisonSchluessel(a.saison)).filter(Boolean).sort((x, y) => x - y)[0];
    const fanAb = fanErste ? `${String(fanErste % 100).padStart(2, '0')}/${String((fanErste + 1) % 100).padStart(2, '0')}` : '';
    // Grosse Zahl: nur Spiele als Trainer (dabei) oder Spieler (Matchblatt); Fan-Spiele separat darunter
    const hallen = new Set([...trDabei, ...blatt].map(s => s.halle_id).filter(Boolean)).size;
    const gespielt = trDabei.length + blatt.length;
    const zuletzt = M.sortiereSpiele([...trDabei, ...blatt, ...fan].filter(s => s.datum && s.datum <= heute())).reverse().slice(0, 6);
    const offeneSpiele = alle.filter(s => !s.abgesagt && s.datum && s.tore1 == null && bereichVon(s) !== 'fan').length;
    const sun = b => `${b.s}<small>S</small> ${b.u}<small>U</small> ${b.n}<small>N</small>`;

    ziel.innerHTML = `
      <section class="ms-karte ms-total">
        <div class="ms-gross"><b>${gespielt}</b><span>Spiele als Trainer oder Spieler (Aktiv-Bereich)</span></div>
        <p class="muted klein">${trDabei.length} als Trainer dabei · ${blatt.length} als Goalie auf dem Matchblatt · in ${hallen} Hallen</p>
        <p class="muted klein">ohne Grümpel-/Spassturniere</p>
        ${fan.length ? `<p class="muted klein">dazu ${plural(fan.length, 'Spiel', 'Spiele')} als Fan geschaut</p>` : ''}
      </section>

      ${laufbahnHTML()}

      <section class="ms-karte">
        <h3 class="gruppe">🎽 Als Trainer <span>${plural(teamsT, 'Team', 'Teams')}</span></h3>
        <p class="muted klein">Grümpel-/Spassturniere nicht eingerechnet</p>
        <div class="ms-kpis">
          ${kpi(trDabei.length, 'Spiele dabei', `von ${tr.filter(s => !s.abgesagt).length} Teamspielen`)}
          ${kpi(sun(bT), 'Bilanz', bT.snv || bT.nnv ? `davon ${bT.snv} S / ${bT.nnv} N n.V./n.P.` : '')}
          ${kpi(`${bT.quote}%`, 'Siegquote')}
          ${kpi(`${bT.t}:${bT.gt}`, 'Tore', `Ø ${M.zahl1(bT.schnittT)} : ${M.zahl1(bT.schnittGT)}`)}
        </div>
      </section>

      <section class="ms-karte">
        <h3 class="gruppe">🥅 Als Spieler (Goalie) <span>${plural(vereineS, 'Verein', 'Vereine')}</span></h3>
        <p class="muted klein">im Aktiv-Bereich, nicht Junioren · Testspiele und Grümpel-/Spassturniere nicht eingerechnet</p>
        <div class="ms-kpis">
          ${kpi(blatt.length, 'auf dem Matchblatt', `${imTor.length} im Tor · ${blatt.filter(s => s.ich === 'ersatz').length} Ersatz${blatt.some(s => s.ich === 'feld') ? ` · ${blatt.filter(s => s.ich === 'feld').length} Feld` : ''}`)}
          ${kpi(sun(bS), 'Bilanz im Tor', bS.snv || bS.nnv ? `davon ${bS.snv} S / ${bS.nnv} N n.V./n.P.` : '')}
          ${kpi(bS.gt, 'Gegentore', `Ø ${M.zahl1(bS.schnittGT)} pro Spiel im Tor`)}
          ${ersteS ? kpi(M.datumLang(ersteS.datum), 'Erstes Spiel', `${esc(vName(AM.get(ersteS.abschnitt_id)?.verein_id))} – ${esc(vName(ersteS.gegner_id))} ${esc(M.resultatText(ersteS))}`) : ''}
        </div>
      </section>

      ${werdegangHTML()}

      <section class="ms-karte">
        <h3 class="gruppe">👀 Als Fan <span>${plural(ligen, 'Liga', 'Ligen')}</span></h3>
        ${fanAb ? `<p class="muted klein">ab Saison ${esc(fanAb)}</p>` : ''}
        <div class="ms-kpis">
          ${kpi(fan.length, 'Spiele geschaut', `${fan.length - live} in der Halle · ${live} 📺 Livestream`)}
          ${fanTeams ? kpi(fanTeams.n, 'am meisten gesehen', esc(vName(fanTeams.key))) : ''}
          ${kpi(fan.reduce((a, s) => a + (s.tore1 ?? 0) + (s.tore2 ?? 0), 0), 'Tore gesehen')}
        </div>
      </section>

      ${zuletzt.length ? `<section class="ms-karte">
        <h3 class="gruppe">Zuletzt</h3>
        <ul class="ms-spiele">${zuletzt.map(s => spielZeile(s, { mitBereich: true })).join('')}</ul>
        ${offeneSpiele ? `<p class="muted klein">${plural(offeneSpiele, 'Spiel', 'Spiele')} ohne Resultat → unter «Spiele» nachtragen.</p>` : ''}
      </section>` : ''}
      ${!D.A.length ? `<div class="hinweis"><p>Noch keine Daten. Unter <b>Spiele</b> mit ＋ die erste Saison anlegen.</p></div>` : ''}`;
    ziel.querySelectorAll('.ms-spiele [data-sp]').forEach(b => b.addEventListener('click', () => oeffneSpiel(D.SP.find(s => s.id === b.dataset.sp))));
    const jun = ziel.querySelector('.ms-jun');
    if (jun) {
      jun.addEventListener('toggle', () => { junOffen = jun.open; });
      jun.addEventListener('click', e => {
        if (e.target.closest('.ms-wg-neu')) return oeffneWerdegang(null);
        const w = e.target.closest('[data-wg]');
        if (w) oeffneWerdegang(D.WG.find(x => x.id === w.dataset.wg));
      });
    }
  }

  // ---- Mein Unihockey: seit wann, wievielte Saison, Saisons gespielt (Junioren-Werdegang + Aktiv-Saisons) ----
  function laufbahnHTML() {
    const L = M.laufbahn(D.WG, aktivA().filter(a => a.bereich === 'spieler'));
    if (!L) return '';
    return `
      <section class="ms-karte">
        <h3 class="gruppe">🏑 Mein Unihockey</h3>
        <div class="ms-kpis">
          ${kpi(`seit ${esc(L.startName)}`, 'mit Unihockey begonnen')}
          ${kpi(`${L.komplett}. Saison`, `läuft aktuell (${esc(L.aktuellName)})`)}
          ${kpi(L.gespielt, 'Saisons gespielt', `${L.junioren} Junioren · ${L.aktiv} Aktiv${L.beide ? ` (${L.beide} davon beides)` : ''} · inkl. laufende`)}
        </div>
        <p class="muted klein">Aus Junioren-Werdegang und Aktiv-Saisons als Spieler (ohne reine Trainer-Saisons). Die Einstiegs-Saison ${esc(L.startName)} war nicht komplett und zählt nicht mit.</p>
      </section>`;
  }

  // ---- Junioren-Werdegang (ungefähr, isoliert – fliesst in keine andere Statistik ein) ----
  function werdegangHTML() {
    if (D.wgFehlt) return '';
    const liste = [...D.WG].sort((a, b) => M.saisonSchluessel(b.saison) - M.saisonSchluessel(a.saison)
      || String(a.erstellt_am || '').localeCompare(String(b.erstellt_am || '')));
    if (!liste.length && ro) return '';
    const saisons = new Set(liste.map(w => M.saisonName(w.saison))).size;
    const spiele = liste.reduce((n, w) => n + (w.spiele ?? 0), 0);
    // gleiche Saison zusammenfassen (z.B. in zwei Teams gespielt) → wird hervorgehoben
    const gruppen = [];
    for (const w of liste) {
      const k = M.saisonName(w.saison), g = gruppen.find(([x]) => x === k);
      g ? g[1].push(w) : gruppen.push([k, [w]]);
    }
    for (const [, ws] of gruppen) ws.sort((x, y) => !!x.turnier - !!y.turnier);   // Turniere unter dem Team
    // Turniere (z.B. Prague Games) – Spalte «turnier» seit SQL 19
    const turniere = [...liste].filter(w => w.turnier).sort((a, b) => M.saisonSchluessel(a.saison) - M.saisonSchluessel(b.saison))
      .map(w => `${w.liga || 'Turnier'} ${String(M.saisonSchluessel(w.saison) || w.saison)}`);
    const anzText = ws => {
      const t = ws.filter(w => !w.turnier).length, tu = ws.length - t;
      return [t > 1 && `${t} Teams`, t === 1 && tu && 'Team', tu && (tu > 1 ? `${tu} Turniere` : 'Turnier')].filter(Boolean).join(' + ');
    };
    return `
      <details class="ms-karte ms-jun" ${junOffen ? 'open' : ''}>
        <summary><h3 class="gruppe">🧒 Junioren-Werdegang <span>${plural(saisons, 'Saison', 'Saisons')}</span></h3></summary>
        <p class="ms-jun-hinweis">⚠️ Ungefähre Angaben, keine genauen Statistiken – zeigt den Werdegang. Fliesst in keine andere Zahl ein.</p>
        ${liste.length ? `<p class="muted klein">${plural(saisons, 'Saison', 'Saisons')}${spiele ? ` · ca. ${spiele} Spiele` : ''}</p>` : ''}
        ${turniere.length ? `<p class="klein ms-wg-turniere">🏆 Turniere: ${esc(turniere.join(', '))}</p>` : ''}
        ${!ro ? '<div><button class="btn primary small ms-wg-neu">＋ Eintrag</button></div>' : ''}
        <ul class="ms-wg">${gruppen.map(([saison, ws]) => `
          <li class="ms-wg-gruppe ${ws.length > 1 ? 'mehrere' : ''}">
            <span class="ms-wg-saison">${esc(saison)}${ws.length > 1 ? `<span class="ms-wg-anz">${esc(anzText(ws))}</span>` : ''}</span>
            <div class="ms-wg-teams">${ws.map(w => `
              <button class="ms-wg-zeile ${w.turnier ? 'turnier' : ''}" data-wg="${w.id}" ${ro ? 'tabindex="-1"' : ''}>
                <span class="ms-mitte">
                  <b>${w.turnier ? '🏆 ' : ''}${esc([vName(w.verein_id), w.team].filter(Boolean).join(' – ') || '–')}</b>
                  <small>${[w.ohne_meisterschaft ? 'ohne Meisterschaft' : w.liga && esc(w.liga), w.spiele != null && `ca. ${w.spiele} Spiele`].filter(Boolean).join(' · ')}</small>
                  ${w.notiz ? `<small class="ms-wg-notiz">${esc(w.notiz)}</small>` : ''}
                </span>
              </button>`).join('')}</div>
          </li>`).join('') || '<li class="muted klein">Noch keine Einträge.</li>'}</ul>
      </details>`;
  }

  function oeffneWerdegang(w) {
    if (ro) return;
    const dlg = root.querySelector('.ms-dlg-verein');
    const f = dlg.querySelector('form');
    f.innerHTML = `
      <div><h2>🧒 ${w ? 'Eintrag ändern' : '＋ Junioren-Eintrag'}</h2><p class="muted klein">Ungefähre Angaben genügen – alles ausser Saison ist freiwillig.</p></div>
      <label>Saison<input name="saison" placeholder="z.B. 2016/17" autocomplete="off"></label>
      <div class="ms-pick p-verein"><span class="lbl">Verein</span><input autocomplete="off" placeholder="Verein suchen …"><div class="ms-vor" hidden></div></div>
      <div class="ms-reihe">
        <label>Team / Stufe<input name="team" placeholder="z.B. Junioren C" autocomplete="off"></label>
        <label>Liga / Turnier<input name="liga" placeholder="z.B. Regional, Prague Games" autocomplete="off"></label>
      </div>
      ${hatWgTurnier() ? '<label class="ms-check"><input type="checkbox" name="turnier"> 🏆 Turnier (z.B. Prague Games) – Name bei «Liga / Turnier»</label>' : ''}
      <label class="ms-check"><input type="checkbox" name="ohne_meisterschaft"> Ohne Meisterschaft (nur Trainings/Turniere)</label>
      <label class="schmal">Anzahl Spiele (ca.)<input type="number" name="spiele" min="0" max="999" inputmode="numeric"></label>
      <label>Notiz<textarea name="notiz" rows="3" placeholder="z.B. auf dem Feld, 5 Tore · Wechsel ins Tor im Winter"></textarea></label>
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${w ? '<button type="button" class="btn danger btn-weg">🗑</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    const pV = vereinPicker(f.querySelector('.p-verein'), () => [...new Set(D.WG.map(x => x.verein_id).filter(Boolean))]);
    textAuswahl(f.saison, () => [...D.WG.map(x => x.saison), ...D.A.map(x => x.saison)]);
    textAuswahl(f.team, () => D.WG.map(x => x.team));
    textAuswahl(f.liga, () => D.WG.map(x => x.liga));
    f.saison.value = w?.saison || ''; pV.set(VM.get(w?.verein_id));
    f.team.value = w?.team || ''; f.liga.value = w?.liga || '';
    f.ohne_meisterschaft.checked = !!w?.ohne_meisterschaft;
    if (f.turnier) f.turnier.checked = !!w?.turnier;
    f.spiele.value = w?.spiele ?? ''; f.notiz.value = w?.notiz || '';
    const ligaSicht = () => { f.liga.disabled = f.ohne_meisterschaft.checked; };
    f.ohne_meisterschaft.onchange = ligaSicht; ligaSicht();
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };
    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      if (!confirm(`Eintrag ${w.saison} löschen?`)) return;
      const { error } = await sb.from('ms_werdegang').delete().eq('id', w.id);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Gelöscht'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      fehler('');
      const row = {
        saison: f.saison.value.trim(),
        team: f.team.value.trim() || null,
        ohne_meisterschaft: f.ohne_meisterschaft.checked,
        ...(f.turnier ? { turnier: f.turnier.checked } : {}),
        liga: f.ohne_meisterschaft.checked ? null : f.liga.value.trim() || null,
        spiele: f.spiele.value === '' ? null : Math.trunc(+f.spiele.value),
        notiz: f.notiz.value.trim() || null,
      };
      if (!row.saison) return fehler('Saison ausfüllen.');
      try {
        row.verein_id = await vereinAus(pV, 'Verein');
        const { error } = w ? await sb.from('ms_werdegang').update(row).eq('id', w.id) : await sb.from('ms_werdegang').insert(row);
        if (error) throw error;
        junOffen = true;
        dlg.close(); toast('Gespeichert', 'ok'); neu();
      } catch (err) { fehler(fehlerText(err)); }
    };
    dlg.showModal();
  }

  // Eine Spiel-Zeile (Liste)
  function spielZeile(s, { mitBereich = false } = {}) {
    const a = AM.get(s.abschnitt_id);
    const b = a?.bereich;
    const e = b === 'fan' ? null : M.ergebnis(s);
    const halle = M.halleText(HM.get(s.halle_id));
    const meta = [
      s.livestream ? '📺 Livestream' : halle && esc(halle),
      b === 'fan' && s.liga && esc(s.liga),
      s.spielart !== 'meisterschaft' && b !== 'fan' && `<span class="ms-art">${esc(M.SPIELARTEN[s.spielart] || 'Turnier')}</span>`,
      s.notiz && `<i>${esc(s.notiz)}</i>`,
    ].filter(Boolean).join(' · ');
    const ichT = b === 'trainer' ? (s.ich === 'nicht' ? '<span class="ms-ich nicht">nicht dabei</span>' : '')
      : b === 'spieler' ? (s.ich === 'tor' ? '<span class="ms-ich tor">🥅 im Tor</span>' : s.ich === 'ersatz' ? '<span class="ms-ich ersatz">Ersatz</span>' : s.ich === 'feld' ? '<span class="ms-ich feld">🏃 auf dem Feld</span>' : '<span class="ms-ich nicht">nicht dabei</span>')
      : '';
    const wer = mitBereich ? `<small class="ms-wer">${M.BEREICHE[b]?.icon || ''} ${esc(b === 'fan' ? '' : abschnittTitel(a))}</small>` : '';
    if (s.abgesagt && !s.datum && !s.gegner_id && !s.heim_id) {
      return `<li><button class="ms-sp abgesagt nur" data-sp="${s.id}" ${ro ? 'tabindex="-1"' : ''}><span class="ms-d"></span><span class="ms-mitte"><b>Abgesagt</b>${s.notiz ? `<small>${esc(s.notiz)}</small>` : ''}</span><span></span></button></li>`;
    }
    return `<li><button class="ms-sp ${s.abgesagt ? 'abgesagt' : ''} ${s.ich === 'nicht' ? 'ohne-mich' : ''}" data-sp="${s.id}">
      <span class="ms-d">${esc(M.datumKurz(s.datum))}<small>${esc(M.zeitKurz(s.zeit))}</small></span>
      <span class="ms-mitte">${wer}<b>${b === 'fan' ? fanHTML(s) : gegnerHTML(s)}</b>${meta ? `<small>${meta}</small>` : ''}</span>
      <span class="ms-rechts">${s.abgesagt ? '<span class="ms-res">abgesagt</span>' : `<span class="ms-res ${e || 'leer'}">${esc(M.resultatText(s)) || '–'}</span>`}${ichT}</span>
    </button></li>`;
  }

  // ==============================================================
  //  SPIELE (pro Saison/Team)
  // ==============================================================
  // Blöcke desselben Teams in derselben Saison (z.B. La Saga + Prague Games) zu EINEM Dropdown zusammenfassen.
  // Nur Anzeige – in der Datenbank bleiben es eigene Blöcke (mit eigener Gruppe, Spielen, Tabelle).
  function letztesDatum(a) { return spieleVon(a.id).filter(s => s.datum).at(-1)?.datum || ''; }
  function gruppiereBloecke(liste) {
    const gruppen = new Map();
    for (const a of liste) {
      const k = a.bereich === 'fan' ? a.id : `${a.bereich}|${a.verein_id}|${a.team || ''}|${M.saisonName(a.saison)}`;
      if (!gruppen.has(k)) gruppen.set(k, { key: k, bloecke: [] });
      gruppen.get(k).bloecke.push(a);
    }
    const neuestes = g => g.bloecke.map(letztesDatum).sort().at(-1) || '';
    for (const g of gruppen.values())   // innerhalb: neuestes Turnier zuerst (ohne Spiele ganz oben)
      g.bloecke.sort((x, y) => (letztesDatum(y) || '9999').localeCompare(letztesDatum(x) || '9999') || String(x.kategorie || '').localeCompare(String(y.kategorie || ''), 'de'));
    return [...gruppen.values()].sort((x, y) => M.saisonSchluessel(y.bloecke[0].saison) - M.saisonSchluessel(x.bloecke[0].saison)
      || neuestes(y).localeCompare(neuestes(x)));
  }
  // Unter-Block offen? Meisterschaft ja, Turniere usw. zugeklappt (wie Werdegang) – ausser von Hand geöffnet oder gerade bearbeitet
  function unterOffen(a) {
    if (unterZust.has(a.id)) return unterZust.get(a.id);
    return offen.has(a.id) || !a.kategorie || a.kategorie === 'Meisterschaft';
  }
  function gruppeOffen(g) { return offen.has(g.key) || g.bloecke.some(a => offen.has(a.id)); }

  function tabSpiele(ziel) {
    const gruppen = gruppiereBloecke(aktivA().filter(a => a.bereich === bereich));
    if (ersterAufbau && gruppen[0]) { offen.add(gruppen[0].key); ersterAufbau = false; }
    ziel.innerHTML = `
      <div class="seg ms-bereich">${Object.entries(M.BEREICHE).map(([k, b]) => `<button data-b="${k}" class="${bereich === k ? 'on' : ''}">${b.icon} ${b.name}</button>`).join('')}</div>
      <div class="ms-bloecke">${gruppen.map(gruppeHTML).join('') || `<div class="hinweis"><p>Noch nichts erfasst.</p>${!ro ? '<button class="btn primary ms-neu-a">＋ Saison / Team anlegen</button>' : ''}</div>`}</div>`;
    ziel.querySelector('.ms-bereich').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      bereich = b.dataset.b; setEinst({ bereich });
      const l = gruppiereBloecke(aktivA().filter(a => a.bereich === bereich));
      if (l[0] && !l.some(gruppeOffen)) offen.add(l[0].key);
      tabSpiele(ziel);
    };
    ziel.querySelector('.ms-neu-a')?.addEventListener('click', () => oeffneAbschnitt(null));
    ziel.querySelectorAll('details[data-g]').forEach(d => d.addEventListener('toggle', () => {
      const ids = d.dataset.ids.split(',');
      if (d.open) offen.add(d.dataset.g); else { offen.delete(d.dataset.g); ids.forEach(id => offen.delete(id)); }
    }));
    ziel.querySelectorAll('details[data-u]').forEach(d => d.addEventListener('toggle', () => { unterZust.set(d.dataset.u, d.open); }));
    ziel.onclick = e => {
      const sp = e.target.closest('[data-sp]');
      if (sp) return oeffneSpiel(D.SP.find(s => s.id === sp.dataset.sp));
      const k = e.target.closest('button[data-act]'); if (!k) return;
      const a = AM.get(k.dataset.a);
      if (k.dataset.act === 'spiel') oeffneSpiel(null, a);
      if (k.dataset.act === 'edit') oeffneAbschnitt(a);
      if (k.dataset.act === 'tabelle') oeffneTabelle(a, k.dataset.titel ?? null);
    };
  }

  // Kurz-Info (Bilanz, dabei, Ränge) über einen oder mehrere Blöcke
  function blockInfo(bloecke) {
    const a = bloecke[0], fan = a.bereich === 'fan';
    const gezaehlt = bloecke.flatMap(x => spieleVon(x.id)).filter(s => !s.abgesagt);
    if (fan) return `${plural(gezaehlt.length, 'Spiel', 'Spiele')} · ${gezaehlt.filter(s => s.livestream).length} 📺`;
    const bTeam = M.bilanz(gezaehlt);
    const meine = gezaehlt.filter(s => M.zaehlt(s, a.bereich, 'meine'));
    const raenge = bloecke.flatMap(x => M.schlussrang(D.TB, x.id));
    let info = `${bTeam.sp} Sp · ${bTeam.s}S ${bTeam.u}U ${bTeam.n}N`;
    if (a.bereich === 'trainer') info += ` · ich ${meine.length}× dabei`;
    if (a.bereich === 'spieler') {
      info += ` · ${meine.length}× im Tor, ${gezaehlt.filter(s => s.ich === 'ersatz').length}× Ersatz`;
      const feld = gezaehlt.filter(s => s.ich === 'feld').length;
      if (feld) info += `, ${feld}× Feld`;
    }
    if (raenge.length) info += ` · ${raenge.map(r => `${r.rang}./${r.von}`).join(', ')}`;
    return info;
  }

  // Ein Dropdown pro Team + Saison (ein oder mehrere Blöcke)
  function gruppeHTML(g) {
    const bl = g.bloecke, a = bl[0], mehrere = bl.length > 1;
    const kats = [...new Set(bl.map(x => x.kategorie).filter(Boolean))];
    const saisons = [...new Set(bl.map(x => x.saison))];
    // Staff nur einmal oben, wenn bei allen gleich
    const staffGleich = mehrere && bl.every(x => (x.staff || '') === (a.staff || '')) ? a.staff : null;
    return `
      <details class="ms-block" data-g="${esc(g.key)}" data-ids="${bl.map(x => x.id).join(',')}" ${gruppeOffen(g) ? 'open' : ''}>
        <summary>
          <span class="ms-saison">${esc(saisons.join(' / '))}${kats.length ? ` · ${esc(kats.join(' + '))}` : ''}</span>
          <b>${esc(abschnittTitel(a))}</b>
          <small>${blockInfo(bl)}</small>
        </summary>
        <div class="ms-block-inhalt">
          ${staffGleich ? `<p class="ms-meta"><span>${esc(staffGleich).replace(/\n/g, '<br>')}</span></p>` : ''}
          ${bl.map(x => blockInhaltHTML(x, { unter: mehrere, ohneStaff: !!staffGleich })).join('')}
        </div>
      </details>`;
  }

  // Inhalt eines Blocks (Gruppe, Knöpfe, Notiz, Spiele, Tabellen) – bei mehreren mit eigenem Kopf
  function blockInhaltHTML(a, { unter = false, ohneStaff = false } = {}) {
    const sp = spieleVon(a.id);
    const fan = a.bereich === 'fan';
    // Spiele gruppiert nach Teil (z.B. «La Saga Tenero», «Prague Games») – neueste oben
    let zuletztTeil = null;
    const zeilen = neuesteZuerst(sp).map(s => {
      const kopf = (s.teil || '') !== (zuletztTeil || '') && s.teil ? `<li class="ms-teil">${esc(s.teil)}</li>` : '';
      zuletztTeil = s.teil || zuletztTeil;
      return kopf + spielZeile(s);
    }).join('');
    const titel = [...new Set(D.TB.filter(z => z.abschnitt_id === a.id).map(z => z.titel))];
    const staff = ohneStaff ? '' : a.staff;
    const inhalt = `
          ${a.gruppe || staff ? `<p class="ms-meta">${a.gruppe ? `<b>${esc(a.gruppe)}</b>` : ''}${staff ? `<span>${esc(staff).replace(/\n/g, '<br>')}</span>` : ''}</p>` : ''}
          ${!ro ? `<div class="ms-aktionen">
            <button class="btn primary small" data-act="spiel" data-a="${a.id}">＋ Spiel</button>
            ${!fan ? `<button class="btn ghost small" data-act="tabelle" data-a="${a.id}">＋ Rangtabelle</button>` : ''}
            <button class="btn ghost small" data-act="edit" data-a="${a.id}">✏️ ${fan ? 'Saison' : unter ? (a.kategorie || 'Block') : 'Saison/Team'}</button>
          </div>` : ''}
          ${a.notiz ? `<p class="ms-notiz">${esc(a.notiz)}</p>` : ''}
          <ul class="ms-spiele">${zeilen || '<li class="muted klein">Noch keine Spiele.</li>'}</ul>
          ${titel.map(t => tabelleHTML(a, t)).join('')}`;
    if (!unter) return inhalt;
    return `
        <details class="ms-unter" data-u="${a.id}" ${unterOffen(a) ? 'open' : ''}>
          <summary class="ms-unter-kopf">${esc(a.kategorie || 'Ohne Kategorie')}${a.saison ? ` <small>${esc(a.saison)}</small>` : ''}<small>${blockInfo([a])}</small></summary>
          <div class="ms-unter-inhalt">${inhalt}</div>
        </details>`;
  }

  // Rangtabelle anzeigen (leere Spalten weglassen)
  function tabelleHTML(a, titel) {
    const z = D.TB.filter(x => x.abschnitt_id === a.id && x.titel === titel).sort((x, y) => (x.rang ?? 99) - (y.rang ?? 99));
    const hat = k => z.some(x => x[k] != null);
    const sp = [['sp', 'Sp'], ['s', 'S'], ['u', 'U'], ['snv', 'SnV'], ['nnv', 'NnV'], ['n', 'N']].filter(([k]) => hat(k));
    const tore = hat('tore') || hat('gegentore');
    return `
      <div class="ms-tab-box">
        <div class="ms-tab-kopf"><b>🏆 ${esc(titel || 'Rangtabelle')}</b>
          ${!ro ? `<button class="btn ghost small" data-act="tabelle" data-a="${a.id}" data-titel="${esc(titel)}">✏️</button>` : ''}</div>
        <div class="ms-scroll"><table class="ms-rang">
          <thead><tr><th>#</th><th class="l">Team</th>${sp.map(([, t]) => `<th>${t}</th>`).join('')}${tore ? '<th>Tore</th><th>+/-</th>' : ''}${hat('punkte') ? '<th>P</th>' : ''}</tr></thead>
          <tbody>${z.map(x => `<tr class="${x.eigenes ? 'eigen' : ''}">
            <td>${x.rang ?? ''}</td>
            <td class="l">${esc(vName(x.verein_id) || '?')}${x.team ? ` <small>${esc(x.team)}</small>` : ''}</td>
            ${sp.map(([k]) => `<td>${x[k] ?? ''}</td>`).join('')}
            ${tore ? `<td>${x.tore ?? ''}:${x.gegentore ?? ''}</td><td>${x.tore != null && x.gegentore != null ? (x.tore - x.gegentore > 0 ? '+' : '') + (x.tore - x.gegentore) : ''}</td>` : ''}
            ${hat('punkte') ? `<td><b>${x.punkte ?? ''}</b></td>` : ''}
          </tr>`).join('')}</tbody>
        </table></div>
      </div>`;
  }

  // ==============================================================
  //  AUSWERTUNG
  // ==============================================================
  // Auswahl-Leiste (Bereich, Saison, Kategorie, Team, Zählen, Spielarten) – gemeinsam für Auswertung und Analysen.
  // Zeichnet die Leiste + <div class="ms-aw"> in ziel; neu() zeichnet bei einer Änderung neu.
  // Rückgabe: gefilterte Spiele usw. oder null (keine Spiele)
  // opt.bereich: Bereich fix (z.B. 'spieler' für Goalie, Umschalter ausgeblendet); opt.modus: Zählweise fix (Auswahl ausgeblendet)
  function filterLeiste(ziel, neu, vorgabe = {}) {
    // vorgabe.ohneFan: nur 🎽+🥅 / Trainer / Spieler wählbar (Alle/Fan → 🎽+🥅)
    const fb = vorgabe.bereich || (vorgabe.ohneFan && ['alle', 'fan'].includes(F.bereich) ? 'eigene' : F.bereich), fm = vorgabe.modus || F.modus;
    // 'eigene' = Trainer + Spieler zusammen (ohne Fan)
    const bListe = fb === 'alle' ? ['trainer', 'spieler', 'fan'] : fb === 'eigene' ? ['trainer', 'spieler'] : [fb];
    const abschnitte = aktivA().filter(a => bListe.includes(a.bereich));
    // Auswahl-Listen hängen voneinander ab: jede Liste zeigt nur, was zu den anderen Auswahlen passt
    const katVon = a => a.kategorie || 'Ohne Kategorie';
    const teamKey = a => `t:${a.verein_id}|${a.team || ''}`;
    const passtSaison = a => !F.saison || M.saisonName(a.saison) === F.saison;
    const passtKat = a => !F.kategorie || (a.bereich !== 'fan' && katVon(a) === F.kategorie);
    const passtTeam = a => !F.team || (a.bereich !== 'fan' && (F.team.startsWith('v:') ? a.verein_id === F.team.slice(2) : teamKey(a) === F.team));
    let saisons, kategorien, vereinOpt, teamOpt;
    for (let runde = 0; runde < 3; runde++) {   // ungültige Auswahl zurücksetzen, bis alles zusammenpasst
      saisons = [...new Set(abschnitte.filter(a => passtKat(a) && passtTeam(a)).map(a => M.saisonName(a.saison)))]
        .sort((x, y) => M.saisonSchluessel(y) - M.saisonSchluessel(x));
      kategorien = [...new Set(abschnitte.filter(a => a.bereich !== 'fan' && passtSaison(a) && passtTeam(a)).map(katVon))]
        .sort((x, y) => x.localeCompare(y, 'de'));
      const mitTeam = abschnitte.filter(a => a.bereich !== 'fan' && a.verein_id && passtSaison(a) && passtKat(a));
      vereinOpt = [...new Set(mitTeam.map(a => a.verein_id))].map(id => ({ v: `v:${id}`, t: `${vName(id)} (alle Teams)` }))
        .sort((x, y) => x.t.localeCompare(y.t, 'de'));
      teamOpt = [...new Map(mitTeam.map(a => [teamKey(a), `${vName(a.verein_id)}${a.team ? ` – ${a.team}` : ''}`])).entries()]
        .map(([v, t]) => ({ v, t })).sort((x, y) => x.t.localeCompare(y.t, 'de'));
      let ok = true;
      if (F.saison && !saisons.includes(F.saison)) { F.saison = ''; ok = false; }
      if (F.kategorie && !kategorien.includes(F.kategorie)) { F.kategorie = ''; ok = false; }
      if (F.team && ![...vereinOpt, ...teamOpt].some(o => o.v === F.team)) { F.team = ''; ok = false; }
      if (ok) break;
    }
    const aIds = new Set(abschnitte.filter(a => passtSaison(a) && passtKat(a) && passtTeam(a)).map(a => a.id));
    // Spielarten: nur die anzeigen, die in dieser Auswahl vorkommen (mit Anzahl)
    const artAnz = M.zaehle(D.SP.filter(s => aIds.has(s.abschnitt_id) && M.zaehlt(s, bereichVon(s), fm)), s => s.spielart);
    const artN = k => artAnz.find(x => x.key === k)?.n || 0;
    const opt = (wert, aktuell, text) => `<option value="${esc(wert)}" ${wert === aktuell ? 'selected' : ''}>${esc(text)}</option>`;
    const spiele = D.SP.filter(s => aIds.has(s.abschnitt_id) && F.arten.includes(s.spielart) && M.zaehlt(s, bereichVon(s), fm));
    const eigene = spiele.filter(s => bereichVon(s) !== 'fan');
    const fan = spiele.filter(s => bereichVon(s) === 'fan');
    const mitEigenen = fb !== 'fan';
    const mitFan = fb === 'alle' || fb === 'fan';

    ziel.innerHTML = `
      ${vorgabe.bereich ? '' : `<div class="seg ms-bereich ms-f-bereich">${[['alle', 'Alle'], ['eigene', '🎽+🥅'], ...Object.entries(M.BEREICHE).map(([k, b]) => [k, `${b.icon} ${b.name}`])].filter(([k]) => !vorgabe.ohneFan || !['alle', 'fan'].includes(k)).map(([k, t]) => `<button data-b="${k}" class="${fb === k ? 'on' : ''}" ${k === 'eigene' ? 'title="Trainer + Spieler (ohne Fan)"' : ''}>${t}</button>`).join('')}</div>`}
      <div class="ms-filter">
        <label class="sel-wrap">Saison
          <select class="f-saison"><option value="">Alle</option>${saisons.map(s => opt(s, F.saison, s)).join('')}</select>
        </label>
        ${mitEigenen ? `<label class="sel-wrap">Kategorie
          <select class="f-kat"><option value="">Alle</option>${kategorien.map(k => opt(k, F.kategorie, k)).join('')}</select>
        </label>
        <label class="sel-wrap ms-modus">Team
          <select class="f-team"><option value="">Alle Teams</option>
            ${vereinOpt.length && teamOpt.length > vereinOpt.length ? `<optgroup label="Verein">${vereinOpt.map(o => opt(o.v, F.team, o.t)).join('')}</optgroup>` : ''}
            <optgroup label="Team">${teamOpt.map(o => opt(o.v, F.team, o.t)).join('')}</optgroup>
          </select>
        </label>` : ''}
        ${mitEigenen && !vorgabe.modus ? `<label class="sel-wrap ms-modus">Zählen
          <select class="f-modus">${Object.entries(M.MODI).map(([k, t]) => `<option value="${k}" ${F.modus === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <small class="muted ms-modus-hilfe">${F.modus === 'blatt' ? '🎽 dabei · 🥅 im Tor, auf dem Feld oder Ersatz' : F.modus === 'meine' ? '🎽 dabei · 🥅 nur im Tor' : '🎽🥅 auch ohne mich'}</small>
        </label>` : ''}
      </div>
      <div class="ms-arten">${Object.entries(M.SPIELARTEN).filter(([k]) => artN(k)).map(([k, t]) => `<button class="chip ${F.arten.includes(k) ? 'on' : ''}" data-art="${k}">${t} <small>${artN(k)}</small></button>`).join('')}</div>
      <div class="ms-aw"></div>`;

    if (!vorgabe.bereich) ziel.querySelector('.ms-f-bereich').onclick = e => { const b = e.target.closest('button'); if (!b) return; F.bereich = b.dataset.b; setEinst({ aBereich: F.bereich }); neu(); };
    ziel.querySelector('.f-saison').onchange = e => { F.saison = e.target.value; neu(); };
    ziel.querySelector('.f-kat')?.addEventListener('change', e => { F.kategorie = e.target.value; neu(); });
    ziel.querySelector('.f-team')?.addEventListener('change', e => { F.team = e.target.value; neu(); });
    ziel.querySelector('.f-modus')?.addEventListener('change', e => { F.modus = e.target.value; setEinst({ modus: F.modus }); neu(); });
    ziel.querySelector('.ms-arten').onclick = e => {
      const b = e.target.closest('[data-art]'); if (!b) return;
      F.arten = F.arten.includes(b.dataset.art) ? F.arten.filter(x => x !== b.dataset.art) : [...F.arten, b.dataset.art];
      setEinst({ artenAus: Object.keys(M.SPIELARTEN).filter(k => !F.arten.includes(k)) }); neu();
    };
    const aw = ziel.querySelector('.ms-aw');
    if (!spiele.length) { aw.innerHTML = '<p class="muted pad leer">Keine Spiele für diese Auswahl.</p>'; return null; }
    return { aw, spiele, eigene, fan, abschnitte, aIds, mitEigenen, mitFan };

  }

  // ==============================================================
  //  ANALYSEN – 🗺️ Hallen-Karte (weitere Analysen folgen)
  // ==============================================================
  function hatGeo() { return !D.H.length || 'lat' in D.H[0]; }
  // ==============================================================
  //  ANALYSEN – Unter-Tabs
  // ==============================================================
  function tabAnalysen(ziel) {
    karteWeg();
    ziel.innerHTML = `
      <div class="seg ms-an-tabs">${Object.entries(AN).map(([k, t]) => `<button data-an="${k}" class="${anTab === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="ms-an"></div>`;
    ziel.querySelector('.ms-an-tabs').onclick = e => {
      const b = e.target.closest('[data-an]'); if (!b) return;
      anTab = b.dataset.an; setEinst({ anTab }); tabAnalysen(ziel);
    };
    const inhalt = ziel.querySelector('.ms-an');
    const neu = () => tabAnalysen(ziel);
    if (anTab === 'goalie') anGoalie(inhalt, neu);
    else if (anTab === 'rekorde') anRekorde(inhalt, neu);
    else if (anTab === 'saisons') anSaisons(inhalt, neu);
    else if (anTab === 'meilen') anMeilen(inhalt, neu);
    else if (anTab === 'duell') anDuell(inhalt, neu);
    else if (anTab === 'kalender') anKalender(inhalt, neu);
    else if (anTab === 'fan') anFan(inhalt, neu);
    else anKarte(inhalt, neu);   // 'karte'
    inhalt.addEventListener('click', e => {
      const b = e.target.closest('[data-sp]');
      if (b && !e.defaultPrevented && !b.closest('.ms-map-info')) oeffneSpiel(D.SP.find(sp => sp.id === b.dataset.sp));
    });
  }

  // Einfaches Liniendiagramm (SVG, passt sich der Breite an). serien: [{ name, farbe, werte: [Zahl|null] }]
  // opt: einheit (z.B. '%'), max (fixes Maximum), rang (1 oben, Werte als «5.»), text(v) für Punkt-Beschriftung
  function linienChart(labels, serien, { einheit = '', max: maxFix = null, rang = false, text = null } = {}) {
    const W = 360, H = 190, l = 30, r = 24, o = 18, u = 34;
    const alle = serien.flatMap(x => x.werte).filter(v => v != null);
    if (!alle.length) return '<p class="muted klein">Keine Daten.</p>';
    const max = maxFix ?? (rang ? Math.max(2, ...alle) : Math.max(1, ...alle) * 1.15);
    const x = i => l + (labels.length < 2 ? (W - l - r) / 2 : i * (W - l - r) / (labels.length - 1));
    // Rang: 1 oben, etwas Rand unten, damit die Beschriftung nicht in die Saison-Namen läuft
    const y = rang ? v => o + (H - o - u - 14) * ((v - 1) / (max - 1)) : v => o + (H - o - u) * (1 - v / max);
    const schritt = rang ? (max > 8 ? 2 : 1) : max > 40 ? 25 : max > 12 ? 5 : max > 6 ? 2 : 1;
    const ticks = rang ? Array.from({ length: Math.floor((max - 1) / schritt) + 1 }, (_, i) => 1 + i * schritt)
      : Array.from({ length: Math.floor(max / schritt) + 1 }, (_, i) => i * schritt);
    const raster = ticks.map(v => `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" class="ms-ch-raster"/><text x="${l - 4}" y="${y(v) + 3}" class="ms-ch-y">${rang ? v + '.' : v}</text>`).join('');
    const xl = labels.map((t, i) => `<text x="${x(i)}" y="${H - u + 14}" class="ms-ch-x">${esc(t)}</text>`).join('');
    const beschr = v => text ? text(v) : rang ? `${v}.` : `${M.zahl1(v)}${einheit}`;
    const linien = serien.map((se, si) => {
      const pkt = se.werte.map((v, i) => v == null ? null : [x(i), y(v), v]).filter(Boolean);
      return `<polyline points="${pkt.map(p => p.slice(0, 2).join(',')).join(' ')}" fill="none" stroke="${se.farbe}" stroke-width="2.5" stroke-linejoin="round"/>`
        + pkt.map(([px, py, v]) => `<circle cx="${px}" cy="${py}" r="4" fill="${se.farbe}"/><text x="${rang ? px + (si ? 10 : -10) : px}" y="${rang ? py - 7 : si ? py + 15 : py - 8}" class="ms-ch-wert" fill="${se.farbe}">${beschr(v)}</text>`).join('');
    }).join('');
    return `<svg class="ms-chart" viewBox="0 0 ${W} ${H}" role="img">${raster}${xl}${linien}</svg>
      ${serien.length > 1 ? `<div class="ms-ch-leg">${serien.map(se => `<span><i style="background:${se.farbe}"></i>${esc(se.name)}</span>`).join('')}</div>` : ''}`;
  }
  function sunHTML(b) { return `<span class="s">${b.s}</span>-<span class="u">${b.u}</span>-<span class="n">${b.n}</span>`; }
  // echte Farbe statt var(--team) – SVG-Attribute verstehen CSS-Variablen nicht überall
  function teamFarbe() { return getComputedStyle(document.documentElement).getPropertyValue('--team').trim() || '#e11d48'; }
  function kurzSaison(n) { return String(n).replace(/^20(\d\d)\/(\d\d)$/, '$1/$2'); }

  // ---- 🥅 Goalie-Entwicklung ----------------------------------------
  function anGoalie(ziel, neu) {
    const R = filterLeiste(ziel, neu, { bereich: 'spieler', modus: 'alle' });
    if (!R) return;
    const { aw, spiele } = R;
    const ich = spiele.filter(s => s.ich === 'tor'), andere = spiele.filter(s => s.ich !== 'tor');
    const saisonen = [...new Set(spiele.map(s => M.saisonVon(s, AM)))].sort((a, b) => M.saisonSchluessel(a) - M.saisonSchluessel(b));
    const proSaison = (l, se) => M.bilanz(l.filter(s => M.saisonVon(s, AM) === se));
    const bI = M.bilanz(ich);
    const gtGruppen = [['0–2', 0, 2], ['3–4', 3, 4], ['5–6', 5, 6], ['7–8', 7, 8], ['9 und mehr', 9, 99]];
    const umschalter = `<div class="seg ms-g-modus">${[['ich', 'Nur meine Spiele'], ['saison', 'Ganze Saison (Vergleich)']].map(([k, t]) => `<button data-gm="${k}" class="${F.gModus === k ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    let html = '';
    if (F.gModus !== 'saison') {
      const mitRes = ich.filter(s => M.ergebnis(s));
      const beste = [...mitRes].sort((a, b) => a.tore2 - b.tore2 || String(b.datum).localeCompare(String(a.datum))).slice(0, 3);
      const schwer = [...mitRes].sort((a, b) => b.tore2 - a.tore2 || String(b.datum).localeCompare(String(a.datum))).slice(0, 3);
      html = `
        <section class="ms-karte">${umschalter}
          <div class="ms-kpis klein">${kpi(ich.length, 'Spiele im Tor')}${kpi(sunHTML(bI), 'Bilanz')}${kpi(`${bI.quote}%`, 'Siegquote')}${kpi(M.zahl1(bI.schnittGT), 'Ø Gegentore')}</div>
          <h4>Ø Gegentore pro Saison</h4>
          ${linienChart(saisonen.map(kurzSaison), [{ name: 'Ich', farbe: teamFarbe(), werte: saisonen.map(se => { const b = proSaison(ich, se); return b.sp ? b.schnittGT : null; }) }])}
          <div class="ms-scroll"><table class="ms-tab"><thead><tr><th class="l">Saison</th><th>Sp</th><th>S-U-N</th><th>GT</th><th>Ø GT</th></tr></thead>
            <tbody>${saisonen.map(se => { const b = proSaison(ich, se); return b.sp ? `<tr><td class="l"><b>${esc(se)}</b></td><td>${b.sp}</td><td>${sunHTML(b)}</td><td>${b.gt}</td><td>${M.zahl1(b.schnittGT)}</td></tr>` : ''; }).join('')}</tbody></table></div>
        </section>
        <section class="ms-karte"><h3 class="gruppe">Gegentore pro Spiel</h3>
          ${balkenListe(gtGruppen.map(([t, a, b]) => ({ t: `${t} Gegentore`, n: mitRes.filter(s => s.tore2 >= a && s.tore2 <= b).length })))}
        </section>
        <section class="ms-karte"><h3 class="gruppe">✨ Beste Spiele <span>wenigste Gegentore</span></h3>
          <ul class="ms-spiele">${beste.map(s => spielZeile(s, { mitBereich: true })).join('')}</ul></section>
        <section class="ms-karte"><h3 class="gruppe">😅 Am meisten zu tun <span>meiste Gegentore</span></h3>
          <ul class="ms-spiele">${schwer.map(s => spielZeile(s, { mitBereich: true })).join('')}</ul></section>`;
    } else {
      const bA = M.bilanz(andere);
      html = `
        <section class="ms-karte">${umschalter}
          <p class="muted klein">«Andere Goalies» = alle Teamspiele, in denen du nicht im Tor warst (Feld, Ersatz oder nicht dabei). Nur Spiele mit Resultat.</p>
          <div class="ms-vergleich">
            <div><b>🥅 Ich</b>${kpi(bI.sp, 'Spiele')}${kpi(sunHTML(bI), 'Bilanz')}${kpi(`${bI.quote}%`, 'Siegquote')}${kpi(M.zahl1(bI.schnittGT), 'Ø Gegentore')}</div>
            <div><b>👥 Andere Goalies</b>${kpi(bA.sp, 'Spiele')}${kpi(sunHTML(bA), 'Bilanz')}${kpi(`${bA.quote}%`, 'Siegquote')}${kpi(M.zahl1(bA.schnittGT), 'Ø Gegentore')}</div>
          </div>
          <h4>Ø Gegentore pro Saison</h4>
          ${linienChart(saisonen.map(kurzSaison), [
            { name: 'Ich', farbe: teamFarbe(), werte: saisonen.map(se => { const b = proSaison(ich, se); return b.sp ? b.schnittGT : null; }) },
            { name: 'Andere Goalies', farbe: '#2563eb', werte: saisonen.map(se => { const b = proSaison(andere, se); return b.sp ? b.schnittGT : null; }) },
          ])}
          <div class="ms-scroll"><table class="ms-tab"><thead><tr><th class="l">Saison</th><th>Ich Sp</th><th>S-U-N</th><th>Ø GT</th><th>Andere Sp</th><th>S-U-N</th><th>Ø GT</th></tr></thead>
            <tbody>${saisonen.map(se => { const a = proSaison(ich, se), b = proSaison(andere, se); return `<tr><td class="l"><b>${esc(se)}</b></td>
              <td>${a.sp}</td><td>${a.sp ? sunHTML(a) : ''}</td><td>${a.sp ? M.zahl1(a.schnittGT) : ''}</td>
              <td>${b.sp}</td><td>${b.sp ? sunHTML(b) : ''}</td><td>${b.sp ? M.zahl1(b.schnittGT) : ''}</td></tr>`; }).join('')}</tbody></table></div>
        </section>`;
    }
    aw.innerHTML = html;
    aw.querySelector('.ms-g-modus').onclick = e => { const b = e.target.closest('[data-gm]'); if (!b) return; F.gModus = b.dataset.gm; setEinst({ gModus: F.gModus }); neu(); };
  }

  // ---- 🏆 Rekorde, Serien, knappe Spiele, Lieblings-/Angstgegner ------
  function anRekorde(ziel, neu) {
    const R = filterLeiste(ziel, neu, { ohneFan: true });
    if (!R) return;
    const { aw, eigene } = R;
    const spielKarte = (titel, s) => s ? `<div class="ms-rek"><h4>${titel}</h4><ul class="ms-spiele">${spielZeile(s, { mitBereich: true })}</ul></div>` : '';
    const serieText = x => x.n ? `${x.n} <small>${x.von.datum ? `${esc(M.datumLang(x.von.datum))} – ${esc(M.datumLang(x.bis.datum))}` : ''}</small>` : '–';
    let html = '';
    if (eigene.some(s => M.ergebnis(s))) {
      const r = M.rekorde(eigene), se = M.serien(eigene);
      const kn = M.bilanz(M.knapp(eigene)), nv = M.bilanz(M.verlaengerung(eigene));
      const gr = M.gegnerRangliste(eigene, F.fusion ? heuteVerein : id => id);
      const AKT = { s: 'Siege', u: 'Unentschieden', n: 'Niederlagen' };
      const gegnerZeile = g => `<li><span>${esc(vName(g.id))}${vLand(g.id)}</span><span class="ms-g-zahlen"><b>${g.sp}</b> Sp · ${sunHTML(g)}</span></li>`;
      html += `
        <section class="ms-karte"><h3 class="gruppe">🏆 Rekord-Spiele</h3>
          ${spielKarte('Höchster Sieg', r.hoechsterSieg)}${spielKarte('Höchste Niederlage', r.hoechsteNiederlage)}
          ${spielKarte('Torreichstes Spiel', r.torreichstes)}${spielKarte('Meiste eigene Tore', r.meisteTore)}
        </section>
        <section class="ms-karte"><h3 class="gruppe">🔥 Serien <span>chronologisch</span></h3>
          <div class="ms-kpis klein ms-serien">
            ${kpi(serieText(se.sieg), 'Siege in Serie')}${kpi(serieText(se.niederlage), 'Niederlagen in Serie')}
            ${kpi(serieText(se.ungeschlagen), 'ungeschlagen in Serie')}${kpi(serieText(se.ohneSieg), 'ohne Sieg in Serie')}
            ${se.aktuell.n ? kpi(`${se.aktuell.n} ${AKT[se.aktuell.art]}`, 'aktuelle Serie', `seit ${esc(M.datumLang(se.aktuell.von.datum))}`) : ''}
          </div>
          <p class="muted klein">Über alle ausgewählten Spiele hinweg (auch über Teams und Saisons) – für einzelne Teams oben das Team wählen.</p>
        </section>
        <section class="ms-karte"><h3 class="gruppe">😬 Knappe Spiele</h3>
          <div class="ms-kpis klein">
            ${kpi(sunHTML(kn), `max. 1 Tor Differenz (${kn.sp} Sp)`, `${kn.quote}% Siege`)}
            ${kpi(sunHTML(nv), `nach Verlängerung / Penaltys (${nv.sp} Sp)`, `${nv.quote}% Siege`)}
          </div>
        </section>
        ${gr.liebling.length || gr.angst.length ? `<section class="ms-karte"><h3 class="gruppe">💚 Lieblingsgegner & 😈 Angstgegner <span>ab 3 Spielen</span></h3>
          <div class="ms-zwei">
            <div><h4>💚 Lieblingsgegner</h4><ul class="ms-rangl">${gr.liebling.map(gegnerZeile).join('') || '<li class="muted klein">–</li>'}</ul></div>
            <div><h4>😈 Angstgegner</h4><ul class="ms-rangl">${gr.angst.map(gegnerZeile).join('') || '<li class="muted klein">–</li>'}</ul></div>
          </div></section>` : ''}`;
    }
    aw.innerHTML = html || '<p class="muted pad leer">Keine Spiele mit Resultat für diese Auswahl.</p>';
  }

  // ---- 📈 Saisons: Vergleich + Rang-Verlauf -----------------------------
  function anSaisons(ziel, neu) {
    const R = filterLeiste(ziel, neu, { ohneFan: true });
    if (!R) return;
    const { aw, eigene, abschnitte, aIds } = R;
    if (!eigene.length) { aw.innerHTML = '<p class="muted pad leer">Saison-Vergleich gibt es nur für Trainer-/Spieler-Spiele.</p>'; return; }
    const saisonen = [...new Set(eigene.map(s => M.saisonVon(s, AM)))].sort((a, b) => M.saisonSchluessel(a) - M.saisonSchluessel(b));
    const b = se => M.bilanz(eigene.filter(s => M.saisonVon(s, AM) === se));
    const werte = f => saisonen.map(se => { const x = b(se); return x.sp ? f(x) : null; });
    // Schlussrang pro Saison: nur Meisterschaft (Turnier-Gruppen sind nicht vergleichbar)
    const rangVon = (bereich, se) => {
      const a = abschnitte.find(x => x.bereich === bereich && aIds.has(x.id) && M.saisonName(x.saison) === se && (!x.kategorie || x.kategorie === 'Meisterschaft'));
      return a ? M.schlussrang(D.TB, a.id)[0] || null : null;
    };
    const bereiche = ['trainer', 'spieler'].filter(k => eigene.some(s => bereichVon(s) === k));
    const rangSerien = bereiche.map(k => ({ name: M.BEREICHE[k].name, farbe: k === 'trainer' ? teamFarbe() : '#2563eb', werte: saisonen.map(se => rangVon(k, se)?.rang ?? null) }))
      .filter(x => x.werte.some(v => v != null));
    // pro Saison eine Zeile + darunter die einzelnen Teams/Turniere (mit Schlussrang)
    const zeilen = saisonen.slice().reverse().map(se => {
      const x = b(se);
      const teams = M.sortiereAbschnitte(abschnitte.filter(a => a.bereich !== 'fan' && aIds.has(a.id) && M.saisonName(a.saison) === se))
        .map(a => ({ a, b: M.bilanz(eigene.filter(sp => sp.abschnitt_id === a.id)), r: M.schlussrang(D.TB, a.id) })).filter(z => z.b.sp);
      const zeile = (titel, y, r, klasse) => `<tr class="${klasse}"><td class="l">${titel}</td><td>${y.sp}</td><td>${sunHTML(y)}</td><td>${y.quote}%</td><td>${M.zahl1(y.schnittT)}</td><td>${M.zahl1(y.schnittGT)}</td><td>${r.map(q => `${q.rang}/${q.von}`).join(' ')}</td></tr>`;
      return zeile(`<b>${esc(se)}</b>`, x, [], 'ms-se')
        + teams.map(t => zeile(`${M.BEREICHE[t.a.bereich].icon} ${esc(abschnittTitel(t.a))}${t.a.kategorie && t.a.kategorie !== 'Meisterschaft' ? ` <small>${esc(t.a.kategorie)}</small>` : ''}`, t.b, t.r, 'ms-se-team')).join('');
    }).join('');
    const besteS = saisonen.filter(se => b(se).sp >= 3).sort((x, y) => b(y).quote - b(x).quote)[0];
    aw.innerHTML = `
      <section class="ms-karte"><h3 class="gruppe">📈 Siegquote pro Saison</h3>
        ${linienChart(saisonen.map(kurzSaison), [{ name: 'Siegquote', farbe: teamFarbe(), werte: werte(x => x.quote) }], { einheit: '%', max: 100 })}
        ${besteS ? `<p class="muted klein">Beste Saison: <b>${esc(besteS)}</b> mit ${b(besteS).quote}% Siegen (ab 3 Spielen).</p>` : ''}
      </section>
      <section class="ms-karte"><h3 class="gruppe">⚽ Ø Tore und Gegentore pro Spiel</h3>
        ${linienChart(saisonen.map(kurzSaison), [
          { name: 'Ø Tore', farbe: '#15803d', werte: werte(x => x.schnittT) },
          { name: 'Ø Gegentore', farbe: '#dc2626', werte: werte(x => x.schnittGT) },
        ])}
      </section>
      ${rangSerien.length ? `<section class="ms-karte"><h3 class="gruppe">🏆 Schlussrang (Meisterschaft) <span>oben = besser</span></h3>
        ${linienChart(saisonen.map(kurzSaison), rangSerien, { rang: true })}
      </section>` : ''}
      <section class="ms-karte"><h3 class="gruppe">Alle Saisons & Teams</h3>
        <div class="ms-scroll"><table class="ms-tab">
          <thead><tr><th class="l">Saison</th><th>Sp</th><th>S-U-N</th><th>Siege</th><th>Ø T</th><th>Ø GT</th><th>Rang</th></tr></thead>
          <tbody>${zeilen}</tbody></table></div>
        <p class="muted klein">Fett = ganze Saison, darunter die einzelnen Teams/Turniere. Rang aus der erfassten Rangtabelle. Gilt für die Auswahl oben.</p>
      </section>`;
  }

  // ---- 🏅 Meilensteine ---------------------------------------------------
  function anMeilen(ziel, neu) {
    const R = filterLeiste(ziel, neu, { ohneFan: true });
    if (!R) return;
    const { aw, spiele } = R;
    const gruppen = [];
    const bereiche = ['trainer', 'spieler', 'fan'].filter(k => spiele.some(s => bereichVon(s) === k));
    if (bereiche.length > 1) gruppen.push({ titel: '⭐ Gesamt (Auswahl oben)', liste: spiele });
    for (const k of bereiche) gruppen.push({ titel: `${M.BEREICHE[k].icon} ${M.BEREICHE[k].lang}`, liste: spiele.filter(s => bereichVon(s) === k) });
    // Premieren: erstes Spiel pro Team (Verein + Team) – nur Trainer/Spieler
    const premieren = new Map();
    for (const s of M.sortiereSpiele(spiele.filter(x => x.datum && bereichVon(x) !== 'fan'))) {
      const a = AM.get(s.abschnitt_id), k = `${a.bereich}|${a.verein_id}|${a.team || ''}`;
      if (!premieren.has(k)) premieren.set(k, { a, s });
    }
    aw.innerHTML = gruppen.map(g => {
      const m = M.meilensteine(g.liste);
      return `<section class="ms-karte"><h3 class="gruppe">${esc(g.titel)} <span>${plural(m.anzahl, 'Spiel', 'Spiele')}</span></h3>
        ${m.naechster ? `<div class="ms-naechster">🎯 Nächster Meilenstein: <b>${m.naechster}. Spiel</b> – noch ${plural(m.fehlen, 'Spiel', 'Spiele')}
          <span class="ms-balken"><i style="width:${Math.round(100 * m.anzahl / m.naechster)}%"></i></span></div>` : ''}
        <ul class="ms-meilen">${m.erreicht.slice().reverse().map(x => `<li><span class="ms-meilen-n">${x.n}.</span><ul class="ms-spiele">${spielZeile(x.spiel, { mitBereich: true })}</ul></li>`).join('')}</ul>
      </section>`;
    }).join('') + (premieren.size ? `<section class="ms-karte"><h3 class="gruppe">🎉 Premieren <span>erstes Spiel pro Team</span></h3>
      <ul class="ms-meilen">${[...premieren.values()].reverse().map(({ a, s }) => `<li><span class="ms-meilen-n">${M.BEREICHE[a.bereich].icon}</span><div><b class="ms-prem">${esc(abschnittTitel(a))}</b><ul class="ms-spiele">${spielZeile(s)}</ul></div></li>`).join('')}</ul>
    </section>` : '');
  }

  // ---- ⚔️ Duell: Geschichte gegen einen Gegner ---------------------------
  function anDuell(ziel, neu) {
    const R = filterLeiste(ziel, neu, { ohneFan: true });
    if (!R) return;
    const { aw, eigene } = R;
    const gruppe = F.fusion ? heuteVerein : id => id;
    const alleG = M.gegnerBilanz(eigene, gruppe).sort((a, b) => b.anzahl - a.anzahl || vName(a.id).localeCompare(vName(b.id), 'de'));
    if (!alleG.length) { aw.innerHTML = '<p class="muted pad leer">Keine Gegner in dieser Auswahl (Duelle gibt es nur für Trainer-/Spieler-Spiele).</p>'; return; }
    if (!alleG.some(g => g.id === F.duell)) F.duell = alleG[0].id;
    const g = alleG.find(x => x.id === F.duell);
    const chrono = g.spiele.filter(s => M.ergebnis(s));
    const se = M.serien(chrono), r = M.rekorde(chrono);
    const letzte = g.spiele.filter(s => s.datum).at(-1);
    // Tordifferenz pro Spiel als Balken (älteste links)
    const W = 360, H = 150, mitte = 75, maxD = Math.max(1, ...chrono.map(s => Math.abs(s.tore1 - s.tore2)));
    const bw = Math.min(28, (W - 20) / Math.max(1, chrono.length) - 4);
    const balken = chrono.map((s, i) => {
      const d = s.tore1 - s.tore2, h = Math.max(3, Math.abs(d) / maxD * 60), xx = 10 + i * ((W - 20) / chrono.length) + 2;
      const farbe = d > 0 ? '#15803d' : d < 0 ? '#dc2626' : '#d97706';
      return `<rect x="${xx}" y="${d >= 0 ? mitte - h : mitte}" width="${bw}" height="${h}" rx="3" fill="${farbe}" data-sp="${s.id}"><title>${esc(M.datumLang(s.datum))}: ${esc(M.resultatText(s))}</title></rect>`
        + (chrono.length <= 12 ? `<text x="${xx + bw / 2}" y="${d >= 0 ? mitte - h - 4 : mitte + h + 11}" class="ms-ch-wert" fill="${farbe}">${esc(M.resultatText(s).replace(/ n\.[VP]\./, '*'))}</text>` : '');
    }).join('');
    const AKT = { s: 'Siege', u: 'Unentschieden', n: 'Niederlagen' };
    aw.innerHTML = `
      <section class="ms-karte"><h3 class="gruppe">Alle Gegner <span class="ms-g-anz"></span></h3>
        <div class="ms-filter">
          <input class="ms-g-suche" type="search" placeholder="Gegner suchen …" value="${esc(F.suche)}" autocomplete="off">
          <select class="ms-g-sort" aria-label="Sortieren">
            <option value="anzahl" ${F.sort === 'anzahl' ? 'selected' : ''}>Meiste Spiele</option>
            <option value="quote" ${F.sort === 'quote' ? 'selected' : ''}>Beste Bilanz</option>
            <option value="schlecht" ${F.sort === 'schlecht' ? 'selected' : ''}>Schlechteste Bilanz</option>
            <option value="name" ${F.sort === 'name' ? 'selected' : ''}>A–Z</option>
          </select>
        </div>
        ${D.V.some(v => v.nachfolger_id) ? `<label class="ms-check klein"><input type="checkbox" class="ms-g-fusion" ${F.fusion ? 'checked' : ''}> Fusionen zusammenfassen (unter dem heutigen Verein)</label>` : ''}
        <ul class="ms-duell-liste"></ul>
      </section>
      <section class="ms-karte ms-duell"><h3 class="gruppe">⚔️ Duell: ${esc(vName(g.id))}${vLand(g.id)}</h3>
        ${g.teile.length ? `<p class="muted klein">Fusioniert: ${g.teile.map(t => esc(vName(t.id))).join(', ')}</p>` : ''}
        <div class="ms-kpis klein">
          ${kpi(g.anzahl, 'Spiele')}${kpi(sunHTML(g), 'Bilanz')}${kpi(`${g.t}:${g.gt}`, 'Tore')}
          ${se.aktuell.n ? kpi(`${se.aktuell.n} ${AKT[se.aktuell.art]}`, 'aktuelle Serie') : ''}
          ${letzte ? kpi(M.datumLang(letzte.datum), 'letzte Begegnung', esc(M.resultatText(letzte))) : ''}
        </div>
        ${chrono.length ? `<h4>Tordifferenz pro Spiel <span class="muted klein">(älteste links, * = n.V./n.P.)</span></h4>
          <svg class="ms-chart" viewBox="0 0 ${W} ${H}" role="img"><line x1="6" x2="${W - 6}" y1="${mitte}" y2="${mitte}" class="ms-ch-raster"/>${balken}</svg>` : ''}
        ${r.hoechsterSieg ? `<div class="ms-rek"><h4>Höchster Sieg</h4><ul class="ms-spiele">${spielZeile(r.hoechsterSieg, { mitBereich: true })}</ul></div>` : ''}
        ${r.hoechsteNiederlage ? `<div class="ms-rek"><h4>Höchste Niederlage</h4><ul class="ms-spiele">${spielZeile(r.hoechsteNiederlage, { mitBereich: true })}</ul></div>` : ''}
      </section>
      <section class="ms-karte"><h3 class="gruppe">Alle Spiele <span>neueste oben</span></h3>
        <ul class="ms-spiele">${neuesteZuerst(g.spiele).map(s => spielZeile(s, { mitBereich: true })).join('')}</ul></section>`;
    // Gegner-Liste (Suche/Sortierung ohne die ganze Seite neu zu zeichnen)
    const ul = aw.querySelector('.ms-duell-liste');
    const zeichneListe = () => {
      const q = M.norm(F.suche), pq = x => x.sp ? (x.s - x.n) / x.sp : 0;
      const l = alleG.filter(x => !q || M.norm([vName(x.id), ...x.teile.map(t => vName(t.id))].join(' ')).includes(q))
        .sort(F.sort === 'name' ? (x, y) => vName(x.id).localeCompare(vName(y.id), 'de')
          : F.sort === 'quote' ? (x, y) => pq(y) - pq(x) || y.sp - x.sp
          : F.sort === 'schlecht' ? (x, y) => pq(x) - pq(y) || y.sp - x.sp
          : (x, y) => y.anzahl - x.anzahl || vName(x.id).localeCompare(vName(y.id), 'de'));
      aw.querySelector('.ms-g-anz').textContent = plural(l.length, 'Gegner', 'Gegner');
      ul.innerHTML = l.map(x => `<li><button class="${x.id === g.id ? 'on' : ''}" data-duell="${x.id}">
        <span class="ms-g-name">${esc(vName(x.id))}${vLand(x.id)}${x.teile.length ? ' <span class="ms-heute">fusioniert</span>' : ''}</span>
        <span class="ms-g-zahlen"><b>${x.anzahl}</b> Sp · ${sunHTML(x)} · ${x.t}:${x.gt}</span></button></li>`).join('') || '<li class="muted klein">Kein Gegner gefunden.</li>';
    };
    zeichneListe();
    aw.querySelector('.ms-g-suche').addEventListener('input', e => { F.suche = e.target.value; zeichneListe(); });
    aw.querySelector('.ms-g-sort').addEventListener('change', e => { F.sort = e.target.value; zeichneListe(); });
    aw.querySelector('.ms-g-fusion')?.addEventListener('change', e => { F.fusion = e.target.checked; neu(); });
    ul.addEventListener('click', e => {
      const b = e.target.closest('[data-duell]'); if (!b) return;
      F.duell = b.dataset.duell; neu();
      setTimeout(() => ziel.querySelector('.ms-duell')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    });
  }

  // ---- 👀 Fan: Ligen, Teams, Halle/Livestream ----------------------------
  function anFan(ziel, neu) {
    const R = filterLeiste(ziel, neu, { bereich: 'fan' });
    if (!R) return;
    const { aw, fan } = R;
    const mitRes = fan.filter(s => s.tore1 != null && s.tore2 != null);
    const tore = mitRes.reduce((n, s) => n + s.tore1 + s.tore2, 0);
    const heim = mitRes.filter(s => s.tore1 > s.tore2).length, gast = mitRes.filter(s => s.tore1 < s.tore2).length;
    const live = fan.filter(s => s.livestream).length;
    const ligen = M.zaehle(fan, s => s.liga);
    const teams = M.zaehle(fan.flatMap(s => [s.heim_id, s.gast_id]), x => x);
    // Auswahl (Team oder Liga) → alle Spiele dazu
    if (F.fanWahl && !(F.fanWahl.typ === 'team' ? teams : ligen).some(x => x.key === F.fanWahl.key)) F.fanWahl = null;
    const mx = Math.max(1, ...[...ligen, ...teams].map(x => x.n));
    const liste = (typ, werte, name) => `<ul class="ms-duell-liste ms-fan-liste">${werte.map(x => `<li><button data-fan="${typ}" data-key="${esc(x.key)}" class="${F.fanWahl?.typ === typ && F.fanWahl.key === x.key ? 'on' : ''}">
      <span class="ms-g-name">${name(x.key)}</span><span class="ms-balken"><i style="width:${Math.round(100 * x.n / mx)}%"></i></span><b>${x.n}</b></button></li>`).join('') || '<li class="muted klein">–</li>'}</ul>`;
    let wahlHTML = '';
    if (F.fanWahl) {
      const { typ, key } = F.fanWahl;
      const sp = fan.filter(s => typ === 'team' ? s.heim_id === key || s.gast_id === key : s.liga === key);
      let zusatz = '';
      if (typ === 'team') {   // Bilanz aus Sicht des Teams
        const r = sp.filter(s => s.tore1 != null && s.tore2 != null).map(s => { const t = s.heim_id === key ? s.tore1 - s.tore2 : s.tore2 - s.tore1; return t > 0 ? 's' : t < 0 ? 'n' : 'u'; });
        const b = { s: r.filter(x => x === 's').length, u: r.filter(x => x === 'u').length, n: r.filter(x => x === 'n').length };
        if (r.length) zusatz = ` · ${sunHTML(b)} <small>aus Sicht des Teams</small>`;
      }
      wahlHTML = `<section class="ms-karte ms-fan-wahl"><h3 class="gruppe">${typ === 'team' ? '❤️' : '🏆'} ${esc(typ === 'team' ? vName(key) : key)}
          <button class="btn ghost small ms-fan-zu" aria-label="Auswahl schliessen">✕</button></h3>
        <p class="klein">${plural(sp.length, 'Spiel', 'Spiele')}${zusatz}</p>
        <ul class="ms-spiele">${neuesteZuerst(M.sortiereSpiele(sp)).map(s => spielZeile(s)).join('')}</ul></section>`;
    }
    aw.innerHTML = `
      <section class="ms-karte"><h3 class="gruppe">👀 Als Fan <span>${plural(fan.length, 'Spiel', 'Spiele')}</span></h3>
        <div class="ms-kpis klein">
          ${kpi(fan.length - live, 'in der Halle')}${kpi(live, '📺 Livestream')}${kpi(ligen.length, 'Ligen')}
          ${kpi(tore, 'Tore gesehen', mitRes.length ? `Ø ${M.zahl1(tore / mitRes.length)} pro Spiel` : '')}
          ${mitRes.length ? kpi(`${Math.round(100 * heim / mitRes.length)}%`, 'Heimsiege', `${heim} Heim · ${gast} Gast · ${mitRes.length - heim - gast} unentsch.`) : ''}
        </div>
      </section>
      ${wahlHTML}
      <section class="ms-karte"><h3 class="gruppe">🏆 Ligen / Wettbewerbe <span>antippen</span></h3>${liste('liga', ligen, k => esc(k))}</section>
      <section class="ms-karte"><h3 class="gruppe">❤️ Teams <span>antippen</span></h3>${liste('team', teams, k => esc(vName(k)) + vLand(k))}</section>`;
    aw.onclick = e => {
      if (e.target.closest('.ms-fan-zu')) { F.fanWahl = null; return neu(); }
      const b = e.target.closest('[data-fan]'); if (!b) return;
      F.fanWahl = { typ: b.dataset.fan, key: b.dataset.key }; neu();
      setTimeout(() => ziel.querySelector('.ms-fan-wahl')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    };
  }

  // ---- 🗓️ Kalender pro Saison ------------------------------------------
  function anKalender(ziel, neu) {
    const R = filterLeiste(ziel, neu, { ohneFan: true });
    if (!R) return;
    const { aw, spiele } = R;
    const saisonen = [...new Set(spiele.filter(s => s.datum).map(s => M.saisonVon(s, AM)))].sort((a, b) => M.saisonSchluessel(b) - M.saisonSchluessel(a));
    if (!saisonen.length) { aw.innerHTML = '<p class="muted pad leer">Keine Spiele mit Datum.</p>'; return; }
    if (F.saison && saisonen.includes(F.saison)) F.kalSaison = F.saison;
    if (!saisonen.includes(F.kalSaison)) F.kalSaison = saisonen[0];
    const se = F.kalSaison;
    const sp = spiele.filter(s => s.datum && M.saisonVon(s, AM) === se);
    const tage = M.proTag(sp);
    const k = M.saisonSchluessel(se);
    // Monate der Spiele (von – bis), mindestens Juli bis Juni der Saison wenn Spiele darin
    const monate = [...new Set([...tage.keys()].map(d => d.slice(0, 7)))].sort();
    const von = monate[0], bis = monate.at(-1);
    const liste = [];
    for (let [y, m] = von.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= bis; m === 12 ? (y++, m = 1) : m++) liste.push([y, m]);
    // Farbe nach Bereich (Trainer / Spieler / Fan); mehrere Bereiche am gleichen Tag → zweifarbig
    const farbe = l => { const b = ['trainer', 'spieler', 'fan'].filter(k => l.some(sp => bereichVon(sp) === k)); return b.length > 1 ? `mix ${b.join(' ')}` : b[0]; };
    const mixStil = l => {
      const F2 = { trainer: '#e11d48', spieler: '#15803d', fan: '#2563eb' };
      const b = ['trainer', 'spieler', 'fan'].filter(k => l.some(sp => bereichVon(sp) === k));
      return b.length > 1 ? ` style="background:linear-gradient(135deg, ${F2[b[0]]} 50%, ${F2[b[1]]} 50%)"` : '';
    };
    const monat = ([y, m]) => {
      const erster = (new Date(y, m - 1, 1).getDay() + 6) % 7, anzahl = new Date(y, m, 0).getDate();
      const zellen = Array.from({ length: erster }, () => '<i></i>');
      for (let t = 1; t <= anzahl; t++) {
        const d = `${y}-${String(m).padStart(2, '0')}-${String(t).padStart(2, '0')}`, l = tage.get(d);
        zellen.push(l ? `<button class="ms-kal-tag ${farbe(l)} ${d === F.kalTag ? 'on' : ''}"${mixStil(l)} data-tag="${d}" title="${esc(M.datumLang(d))}">${t}${l.length > 1 ? `<sup>${l.length}</sup>` : ''}</button>` : `<i class="leer">${t}</i>`);
      }
      return `<div class="ms-kal-monat"><b>${M.MONATE[m - 1]} ${y}</b><div class="ms-kal-grid">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(w => `<span>${w}</span>`).join('')}${zellen.join('')}</div></div>`;
    };
    const doppel = [...tage.values()].filter(l => l.length > 1).length;
    const pause = M.laengstePause(tage.keys());
    const tagSpiele = F.kalTag && tage.get(F.kalTag);
    aw.innerHTML = `
      <section class="ms-karte"><h3 class="gruppe">🗓️ Kalender</h3>
        ${F.saison ? '' : `<div class="seg ms-kal-saison">${saisonen.map(x => `<button data-ks="${esc(x)}" class="${x === se ? 'on' : ''}">${esc(kurzSaison(x))}</button>`).join('')}</div>`}
        <div class="ms-kpis klein">${kpi(tage.size, 'Spieltage')}${kpi(sp.length, 'Spiele')}${kpi(doppel, 'Tage mit 2+ Spielen')}
          ${pause.tage ? kpi(`${pause.tage} Tage`, 'längste Pause', `${esc(M.datumLang(pause.von))} – ${esc(M.datumLang(pause.bis))}`) : ''}</div>
        <div class="ms-kal-leg">${['trainer', 'spieler', 'fan'].filter(k => sp.some(x => bereichVon(x) === k)).map(k => `<span><i class="${k}"></i>${M.BEREICHE[k].icon} ${M.BEREICHE[k].name}</span>`).join('')}</div>
        <div class="ms-kal">${liste.map(monat).join('')}</div>
        <div class="ms-kal-info">${tagSpiele ? `<h4>${esc(M.datumLang(F.kalTag))}</h4><ul class="ms-spiele">${M.sortiereSpiele(tagSpiele).map(s => spielZeile(s, { mitBereich: true })).join('')}</ul>` : '<p class="muted klein">Tag antippen → Spiele an diesem Tag.</p>'}</div>
      </section>`;
    aw.querySelector('.ms-kal-saison')?.addEventListener('click', e => { const b = e.target.closest('[data-ks]'); if (!b) return; F.kalSaison = b.dataset.ks; F.kalTag = ''; neu(); });
    aw.querySelector('.ms-kal').addEventListener('click', e => {
      const b = e.target.closest('[data-tag]'); if (!b) return;
      F.kalTag = b.dataset.tag; neu();
      setTimeout(() => ziel.querySelector('.ms-kal-info')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
    });
  }

  function anKarte(ziel, neu) {
    const R = filterLeiste(ziel, neu);   // Karte: alle Bereiche inkl. Fan (Hallen als Zuschauer)
    if (!R) return;
    const { aw, spiele } = R;
    if (!hatGeo()) { aw.innerHTML = '<p class="muted pad">Für die Karte zuerst SQL 21 ausführen (Standorte der Hallen).</p>'; return; }
    // Spiele pro Halle (Livestream hat keine Halle)
    const proHalle = new Map();
    for (const sp of spiele) if (sp.halle_id && !sp.livestream) {
      if (!proHalle.has(sp.halle_id)) proHalle.set(sp.halle_id, []);
      proHalle.get(sp.halle_id).push(sp);
    }
    const hallen = [...proHalle.keys()].map(id => HM.get(id)).filter(Boolean);
    const mitOrt = hallen.filter(h => h.lat != null && h.lon != null);
    const ohneOrt = hallen.filter(h => h.lat == null || h.lon == null);
    const nichtGesucht = D.H.filter(h => h.lat == null && !h.geo);
    // Hallen, die noch genau platziert werden müssen (unabhängig von der Auswahl oben)
    const spieleInHalle = id => aktiveSpiele().filter(sp => sp.halle_id === id && !sp.abgesagt).length;
    const zuPlatzieren = D.H.filter(h => h.geo === 'ort' || h.lat == null).sort((a, b) => spieleInHalle(b.id) - spieleInHalle(a.id) || M.halleText(a).localeCompare(M.halleText(b), 'de'));
    aw.innerHTML = `
      <section class="ms-karte">
        <h3 class="gruppe">🗺️ Hallen-Karte <span>${plural(hallen.length, 'Halle', 'Hallen')}</span></h3>
        <div class="ms-map"></div>
        ${ohneOrt.length || (!ro && nichtGesucht.length) ? `<div class="ms-geo">
          <p class="klein">${ohneOrt.length ? `📍 ${plural(ohneOrt.length, 'Halle hat', 'Hallen haben')} noch keinen Standort.` : ''}
            ${!ro && nichtGesucht.length ? ` Die App kann die Standorte über OpenStreetMap suchen (nur «Halle, Ort» wird gesendet, ca. 1–2 Sek. pro Halle).` : ''}</p>
          ${!ro && nichtGesucht.length ? `<button class="btn primary small ms-geo-los">📍 ${plural(nichtGesucht.length, 'Standort', 'Standorte')} suchen</button>` : ''}
          <p class="klein ms-geo-status" hidden></p>
        </div>` : ''}
        ${zuPlatzieren.length ? `<details class="ms-platz" ${platzOffen ? 'open' : ''}>
          <summary>📍 Noch genau platzieren <span class="badge">${zuPlatzieren.length}</span></summary>
          <p class="muted klein">Diese Hallen sitzen nur in der Ortsmitte (Halle bei OpenStreetMap nicht gefunden) oder haben noch keinen Standort.${!ro ? ' «📍 Setzen» antippen, dann auf der Karte an die richtige Stelle tippen.' : ''}</p>
          <ul class="ms-platz-liste">${zuPlatzieren.map(h => `<li>
            <span><b>${esc(M.halleText(h))}</b><small>${h.lat == null ? 'ohne Standort' : 'Ortsmitte'} · ${plural(spieleInHalle(h.id), 'Spiel', 'Spiele')}</small></span>
            ${!ro ? `<button class="btn ghost small" data-setzen="${h.id}">📍 Setzen</button>` : ''}</li>`).join('')}</ul>
        </details>` : ''}
        <div class="ms-map-info"></div>
      </section>
      <section class="ms-karte"><h3 class="gruppe">Alle Hallen & Orte <span class="ms-h-anz"></span></h3>
        <div class="ms-filter">
          <div class="seg ms-ho">${[['halle', 'Hallen'], ['ort', 'Orte']].map(([k, t]) => `<button data-ho="${k}" class="${F.ho === k ? 'on' : ''}">${t}</button>`).join('')}</div>
          <input class="ms-h-suche" type="search" placeholder="Halle oder Ort suchen …" value="${esc(F.hSuche)}" autocomplete="off">
        </div>
        <ul class="ms-duell-liste ms-hallen-liste"></ul>
        <p class="muted klein">Antippen zeigt die Spiele oben unter der Karte.</p>
      </section>`;

    // Halle gewählt → Infos + alle Spiele dort
    const info = aw.querySelector('.ms-map-info');
    const zeigeHalle = id => {
      karteHalle = id;
      const h = HM.get(id), liste = proHalle.get(id) || [];
      if (!h || !liste.length) { info.innerHTML = '<p class="muted klein">Punkt antippen → alle Spiele in dieser Halle.</p>'; return; }
      const b = M.bilanz(liste.filter(sp => bereichVon(sp) !== 'fan'));
      const proB = ['trainer', 'spieler', 'fan'].map(k => [k, liste.filter(sp => bereichVon(sp) === k).length]).filter(([, n]) => n);
      info.innerHTML = `
        <div class="ms-map-kopf">
          <div><b>${esc(M.halleText(h))}</b>
            <small>${plural(liste.length, 'Spiel', 'Spiele')}${b.sp ? ` · <span class="s">${b.s}</span>-<span class="u">${b.u}</span>-<span class="n">${b.n}</span> · ${b.t}:${b.gt}` : ''} · ${proB.map(([k, n]) => `${M.BEREICHE[k].icon}${n}`).join(' ')}
            ${h.geo === 'ort' ? ' · 📍 nur Ortsmitte' : h.geo === 'hand' ? ' · 📍 von Hand gesetzt' : ''}</small></div>
          ${!ro ? `<button class="btn ghost small ms-punkt">📍 Punkt setzen</button>` : ''}
        </div>
        <ul class="ms-spiele">${neuesteZuerst(M.sortiereSpiele(liste)).map(sp => spielZeile(sp, { mitBereich: true })).join('')}</ul>`;
      info.querySelector('.ms-punkt')?.addEventListener('click', () => {
        punktSetzen = id;
        toast('Jetzt auf der Karte auf den richtigen Ort tippen');
        aw.querySelector('.ms-map').classList.add('setzen');
      });
    };
    info.addEventListener('click', e => { const b = e.target.closest('[data-sp]'); if (b) oeffneSpiel(D.SP.find(sp => sp.id === b.dataset.sp)); });
    zeigeHalle(proHalle.has(karteHalle) ? karteHalle : null);
    // Liste aller Hallen bzw. Orte (inkl. Livestream) – antippen zeigt die Spiele unter der Karte
    const LIVE = '📺 Livestream';
    const zeigeGruppe = (titel, liste) => {
      karteHalle = null;
      const b = M.bilanz(liste.filter(sp => bereichVon(sp) !== 'fan'));
      info.innerHTML = `<div class="ms-map-kopf"><div><b>${esc(titel)}</b>
          <small>${plural(liste.length, 'Spiel', 'Spiele')}${b.sp ? ` · ${sunHTML(b)} · ${b.t}:${b.gt}` : ''}</small></div></div>
        <ul class="ms-spiele">${neuesteZuerst(M.sortiereSpiele(liste)).map(sp => spielZeile(sp, { mitBereich: true })).join('')}</ul>`;
    };
    const hl = aw.querySelector('.ms-hallen-liste');
    const zeichneH = () => {
      const mitOrtSp = spiele.filter(sp => sp.halle_id || sp.livestream);
      const key = sp => sp.livestream ? LIVE : F.ho === 'ort' ? HM.get(sp.halle_id)?.ort : sp.halle_id;
      const name = k => k === LIVE || F.ho === 'ort' ? k : M.halleText(HM.get(k));
      const gruppen = new Map();
      for (const sp of mitOrtSp) { const k = key(sp); if (!k) continue; if (!gruppen.has(k)) gruppen.set(k, []); gruppen.get(k).push(sp); }
      const q = M.norm(F.hSuche);
      const l = [...gruppen.entries()].map(([k, liste]) => ({ k, liste, t: name(k) })).filter(x => !q || M.norm(x.t).includes(q))
        .sort((x, y) => y.liste.length - x.liste.length || x.t.localeCompare(y.t, 'de'));
      aw.querySelector('.ms-h-anz').textContent = `${plural(new Set(mitOrtSp.filter(x => x.halle_id).map(x => x.halle_id)).size, 'Halle', 'Hallen')} · ${plural(new Set(mitOrtSp.filter(x => x.halle_id).map(x => HM.get(x.halle_id)?.ort)).size, 'Ort', 'Orte')}`;
      hl.innerHTML = l.map(x => { const b = M.bilanz(x.liste.filter(sp => bereichVon(sp) !== 'fan')); return `<li><button data-hk="${esc(x.k)}">
        <span class="ms-g-name">${esc(x.t)}</span><span class="ms-g-zahlen"><b>${x.liste.length}</b> Sp${b.sp ? ` · ${sunHTML(b)}` : ''}</span></button></li>`; }).join('')
        || '<li class="muted klein">Nichts gefunden.</li>';
      hl.onclick = e => {
        const b = e.target.closest('[data-hk]'); if (!b) return;
        const x = l.find(y => String(y.k) === b.dataset.hk); if (!x) return;
        if (F.ho === 'halle' && x.k !== LIVE && proHalle.has(x.k)) zeigeHalle(x.k); else zeigeGruppe(x.t, x.liste);
        info.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    };
    zeichneH();
    aw.querySelector('.ms-h-suche').addEventListener('input', e => { F.hSuche = e.target.value; zeichneH(); });
    aw.querySelector('.ms-ho').addEventListener('click', e => {
      const b = e.target.closest('[data-ho]'); if (!b) return;
      F.ho = b.dataset.ho; aw.querySelectorAll('.ms-ho button').forEach(x => x.classList.toggle('on', x === b)); zeichneH();
    });
    const platz = aw.querySelector('.ms-platz');
    platz?.addEventListener('toggle', () => { platzOffen = platz.open; });
    platz?.addEventListener('click', e => {
      const b = e.target.closest('[data-setzen]'); if (!b) return;
      punktSetzen = b.dataset.setzen;
      const map = aw.querySelector('.ms-map');
      map.classList.add('setzen');
      map.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast(`${M.halleText(HM.get(punktSetzen))}: jetzt auf der Karte an die richtige Stelle tippen`);
    });

    // Standorte suchen (Admin)
    aw.querySelector('.ms-geo-los')?.addEventListener('click', async e => {
      if (geoLaeuft) return;
      geoLaeuft = true; geoStopp = false;
      e.target.disabled = true;
      const st = aw.querySelector('.ms-geo-status'); st.hidden = false;
      let ok = 0;
      await K.sucheAlle(nichtGesucht, {
        abbruch: () => geoStopp,
        fortschritt: (i, n, h, fehler) => { st.textContent = fehler ? `⚠️ ${M.halleText(h)}: ${fehler.message}` : `Suche ${i}/${n}: ${M.halleText(h)} …`; },
        gefunden: async (h, p) => {
          const { error } = await sb.from('ms_hallen').update({ lat: p.lat, lon: p.lon, geo: p.geo }).eq('id', h.id);
          if (!error) { Object.assign(h, p); ok++; }
        },
      });
      geoLaeuft = false;
      toast(`${ok} Standorte gefunden`, 'ok');
      if (tab === 'analysen' && anTab === 'karte') neu();
    });

    // Karte zeichnen
    K.ladeLeaflet().then(L => {
      const el = aw.querySelector('.ms-map');
      if (!el || !el.isConnected) return;
      karteWeg();
      karte = L.map(el, { scrollWheelZoom: false, tap: true });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      }).addTo(karte);
      const punkte = [];
      const punktFarbe = getComputedStyle(document.documentElement).getPropertyValue('--team').trim() || '#e11d48';
      // grosse Punkte zuerst, damit kleine darüber liegen und antippbar bleiben
      for (const h of [...mitOrt].sort((a, b) => proHalle.get(b.id).length - proHalle.get(a.id).length)) {
        const liste = proHalle.get(h.id);
        const m = L.circleMarker([h.lat, h.lon], {
          radius: K.radius(liste.length), color: '#fff', weight: 2, fillColor: punktFarbe, fillOpacity: .85,
        }).addTo(karte);
        m.bindTooltip(`${M.halleText(h)} · ${liste.length}`, { direction: 'top' });
        m.on('click', () => { zeigeHalle(h.id); info.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
        punkte.push([h.lat, h.lon]);
      }
      // Ansicht: wie zuletzt, sonst alle Hallen in der Schweiz (Ausland per Herauszoomen)
      const ch = punkte.filter(([la, lo]) => la > 45.7 && la < 47.9 && lo > 5.8 && lo < 10.6);
      if (karteAnsicht) karte.setView(karteAnsicht.c, karteAnsicht.z);
      else if (ch.length) karte.fitBounds(ch, { padding: [24, 24], maxZoom: 12 });
      else if (punkte.length) karte.fitBounds(punkte, { padding: [24, 24], maxZoom: 12 });
      else karte.setView([46.8, 8.2], 7);
      if (punkte.length > ch.length) {
        const knopf = L.control({ position: 'topright' });
        knopf.onAdd = () => {
          const d = L.DomUtil.create('button', 'ms-map-alle');
          d.type = 'button'; d.textContent = `🌍 Alle (${punkte.length - ch.length} im Ausland)`;
          L.DomEvent.on(d, 'click', ev => { L.DomEvent.stop(ev); karte.fitBounds(punkte, { padding: [24, 24] }); });
          return d;
        };
        knopf.addTo(karte);
      }
      // «Punkt setzen»: nächster Tipp auf die Karte speichert den Standort
      karte.on('click', async ev => {
        if (!punktSetzen) return;
        const id = punktSetzen; punktSetzen = null;
        aw.querySelector('.ms-map')?.classList.remove('setzen');
        const { error } = await sb.from('ms_hallen').update({ lat: ev.latlng.lat, lon: ev.latlng.lng, geo: 'hand' }).eq('id', id);
        if (error) return toast(fehlerText(error), 'error');
        Object.assign(HM.get(id), { lat: ev.latlng.lat, lon: ev.latlng.lng, geo: 'hand' });
        toast('Standort gespeichert', 'ok');
        karteHalle = id;
        neu();
      });
    }).catch(() => { const el = aw.querySelector('.ms-map'); if (el) el.innerHTML = '<p class="muted pad">Karte konnte nicht geladen werden (Internet?).</p>'; });
  }

  function balkenListe(werte, max = 0) {
    const mx = Math.max(1, ...werte.map(w => w.n));
    const zeile = w => `<li><span class="t">${esc(w.t)}${w.sub ? ` <small>${w.sub}</small>` : ''}</span><span class="ms-balken"><i style="width:${Math.round(100 * w.n / mx)}%"></i></span><b>${w.n}</b></li>`;
    if (!werte.length) return '<p class="muted klein">–</p>';
    if (!max || werte.length <= max) return `<ul class="ms-bl">${werte.map(zeile).join('')}</ul>`;
    return `<ul class="ms-bl">${werte.slice(0, max).map(zeile).join('')}</ul>
      <details class="ms-mehr"><summary>Alle ${werte.length} anzeigen</summary><ul class="ms-bl">${werte.slice(max).map(zeile).join('')}</ul></details>`;
  }

  // ==============================================================
  //  VERWALTUNG (Vereine, Hallen, Papierkorb)
  // ==============================================================
  // «→ Unihockey Emme (ab 2025/26)» bzw. «entstanden aus …»
  function fusionText(v) {
    const teile = [];
    if (v.nachfolger_id && VM.get(v.nachfolger_id)) teile.push(`→ fusioniert in ${esc(vName(v.nachfolger_id))}${v.fusion_ab ? ` (ab ${esc(v.fusion_ab)})` : ''}`);
    const aus = D.V.filter(x => x.nachfolger_id === v.id).map(x => x.name);
    if (aus.length) teile.push(`entstanden aus ${esc(aus.join(', '))}`);
    return teile.map(t => `<small class="muted">${t}</small>`).join('');
  }

  function tabVerwaltung(ziel) {
    const nutzV = id => D.SP.filter(s => s.gegner_id === id || s.heim_id === id || s.gast_id === id).length
      + D.TB.filter(z => z.verein_id === id).length + D.A.filter(a => a.verein_id === id).length + D.WG.filter(w => w.verein_id === id).length;
    const nutzH = id => D.SP.filter(s => s.halle_id === id).length;
    const korb = D.A.filter(a => a.geloescht_am);
    const q = M.norm(vwSuche);
    const passt = t => !q || M.norm(t).includes(q);
    const vereine = D.V.filter(v => passt(v.name));
    const hallen = [...D.H].sort((a, b) => M.halleText(a).localeCompare(M.halleText(b), 'de')).filter(h => passt(M.halleText(h)));
    ziel.innerHTML = `
      <p class="muted klein ms-vw-info">Jeder Verein und jede Halle gibt es nur einmal – so stimmen die Statistiken.
        Namen hier ändern = überall geändert. Doppelte Einträge mit <b>Zusammenführen</b> vereinen.</p>
      <input class="ms-vw-suche" type="search" placeholder="Suchen …" value="${esc(vwSuche)}" autocomplete="off">
      <section class="ms-karte">
        <h3 class="gruppe">🏒 Vereine & Teams <span>${D.V.length}</span>${!ro ? '<button class="btn ghost small ms-neu-v">＋ Verein</button>' : ''}</h3>
        <ul class="vw-liste ms-vw">${vereine.map(v => `
          <li><button class="ms-vw-zeile" data-v="${v.id}" ${ro ? 'disabled' : ''}>
            <span class="vw-name">${esc(v.name)}${vLand(v.id)}${fusionText(v)}</span>
            <span class="badge">${nutzV(v.id)}</span>
          </button></li>`).join('') || '<li class="muted">Keine.</li>'}</ul>
      </section>
      <section class="ms-karte">
        <h3 class="gruppe">🏟 Hallen <span>${D.H.length}</span>${!ro ? '<button class="btn ghost small ms-neu-h">＋ Halle</button>' : ''}</h3>
        <ul class="vw-liste ms-vw">${hallen.map(h => `
          <li><button class="ms-vw-zeile" data-h="${h.id}" ${ro ? 'disabled' : ''}>
            <span class="vw-name">${esc(h.ort)}${h.name ? `<small class="muted">${esc(h.name)}</small>` : ''}${hatGeo() && (h.geo === 'ort' || h.lat == null) ? `<small class="ms-geo-mark">📍 ${h.lat == null ? 'ohne Standort' : 'Ortsmitte'}</small>` : ''}</span>
            <span class="badge">${nutzH(h.id)}</span>
          </button></li>`).join('') || '<li class="muted">Keine.</li>'}</ul>
      </section>
      ${korb.length ? `<section class="ms-karte">
        <h3 class="gruppe">🗑 Papierkorb</h3>
        <ul class="vw-liste">${korb.map(a => `
          <li><span class="vw-name">${M.BEREICHE[a.bereich].icon} ${esc(a.saison)} ${esc(abschnittTitel(a))}
            <small class="muted">${plural(D.SP.filter(s => s.abschnitt_id === a.id).length, 'Spiel', 'Spiele')} · gelöscht am ${new Date(a.geloescht_am).toLocaleDateString('de-CH')}</small></span>
            ${!ro ? `<button class="btn ghost small" data-zurueck="${a.id}">↩︎</button><button class="btn danger small" data-weg="${a.id}">Endgültig</button>` : ''}
          </li>`).join('')}</ul>
      </section>` : ''}`;
    const suche = ziel.querySelector('.ms-vw-suche');
    suche.addEventListener('input', e => { vwSuche = e.target.value; const pos = suche.selectionStart; tabVerwaltung(ziel); const n = ziel.querySelector('.ms-vw-suche'); n.focus(); n.setSelectionRange(pos, pos); });
    ziel.onclick = async e => {
      if (ro) return;
      if (e.target.closest('.ms-neu-v')) return oeffneVerein(null);
      if (e.target.closest('.ms-neu-h')) return oeffneHalle(null);
      const v = e.target.closest('[data-v]'); if (v) return oeffneVerein(VM.get(v.dataset.v));
      const h = e.target.closest('[data-h]'); if (h) return oeffneHalle(HM.get(h.dataset.h));
      const z = e.target.closest('[data-zurueck]');
      if (z) {
        const { error } = await sb.from('ms_abschnitte').update({ geloescht_am: null }).eq('id', z.dataset.zurueck);
        if (error) return toast(fehlerText(error), 'error');
        toast('Wiederhergestellt ↩︎', 'ok'); return neu();
      }
      const w = e.target.closest('[data-weg]');
      if (w) {
        const a = AM.get(w.dataset.weg);
        const n = D.SP.filter(s => s.abschnitt_id === a.id).length;
        const ok = await frage({
          titel: `⚠️ ${a.saison} ${abschnittTitel(a)} endgültig löschen?`,
          html: `<div class="warnung"><b>Das kann NICHT rückgängig gemacht werden!</b> Gelöscht werden ${plural(n, 'Spiel', 'Spiele')} und die Rangtabellen.</div>`,
          knopf: 'Endgültig löschen', tippen: a.saison,
        });
        if (!ok) return;
        const { error } = await sb.from('ms_abschnitte').delete().eq('id', a.id);
        if (error) return toast(fehlerText(error), 'error');
        toast('Endgültig gelöscht'); return neu();
      }
    };
  }

  async function neu() { await laden(); zeichneTab(); }

  // ==============================================================
  //  AUSWAHL-FELD (Verein / Halle) mit Vorschlägen
  // ==============================================================
  // Dropdown wie bei Heim/Gast: antippen → ganze Liste (scrollbar), passende Vorschläge zuerst;
  // tippen → Treffer. leer = Vorschläge oben, alle = komplette Liste darunter
  function machePicker(wrap, { suche, text, sub = () => '', leer = () => [], alle = () => [] }) {
    const inp = wrap.querySelector('input'), vor = wrap.querySelector('.ms-vor');
    let liste = [];
    const zeige = () => {
      const q = inp.value.trim();
      const exaktWert = q && alle().some(t => M.norm(text(t)) === M.norm(q));
      let trenner = -1;
      if (!q || exaktWert) {   // nichts getippt oder schon ein bekannter Wert → alles zeigen
        const v = leer(), oben = new Set(v.map(t => M.norm(text(t)))), rest = alle().filter(t => !oben.has(M.norm(text(t))));
        liste = [...v, ...rest];
        if (v.length && rest.length) trenner = v.length;
      } else liste = suche(q);
      const exakt = liste.some(t => M.norm(text(t)) === M.norm(q));
      vor.innerHTML = liste.map((t, i) => `${i === trenner ? '<span class="ms-vor-kopf">Alle</span>' : ''}<button type="button" data-i="${i}" class="${q && M.norm(text(t)) === M.norm(q) ? 'akt' : ''}">${esc(text(t))}${sub(t, q)}</button>`).join('')
        + (q && !exakt ? `<button type="button" class="neu" data-neu>＋ «${esc(q)}» neu</button>` : '');
      vor.hidden = !vor.innerHTML || document.activeElement !== inp;
      const akt = vor.querySelector('.akt');
      vor.scrollTop = akt ? akt.offsetTop - 40 : 0;
    };
    inp.addEventListener('input', () => { wrap.dataset.id = ''; zeige(); });
    inp.addEventListener('focus', zeige);
    inp.addEventListener('blur', () => setTimeout(() => { vor.hidden = true; }, 150));
    // Esc schliesst zuerst nur die Liste (nicht das ganze Fenster)
    inp.addEventListener('keydown', e => { if (e.key === 'Escape' && !vor.hidden) { e.preventDefault(); e.stopPropagation(); vor.hidden = true; } });
    vor.addEventListener('mousedown', e => e.preventDefault());
    vor.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.i != null) {
        const t = liste[+b.dataset.i]; wrap.dataset.id = t.id; inp.value = text(t);
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      }
      vor.hidden = true;
    });
    return {
      set(item) { wrap.dataset.id = item?.id || ''; inp.value = item ? text(item) : ''; },
      text: () => inp.value.trim(),
      id: () => wrap.dataset.id || null,
    };
  }
  // Gleiches Dropdown für ein normales Textfeld (Liga, Kategorie, Saison, Team …)
  // werte: () => Liste bisheriger Werte; vorne: () => Werte, die zuoberst stehen sollen
  function textAuswahl(inp, werte, vorne = () => []) {
    if (!inp) return;
    const wrap = document.createElement('div');
    wrap.className = 'ms-pick';
    inp.before(wrap);
    wrap.append(inp);
    wrap.insertAdjacentHTML('beforeend', '<div class="ms-vor" hidden></div>');
    const liste = () => [...new Set(werte().filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true })).map(w => ({ id: w, w }));
    machePicker(wrap, {
      text: x => x.w,
      alle: liste,
      leer: () => { const l = liste(); return [...new Set(vorne().filter(Boolean))].map(w => l.find(x => x.w === w)).filter(Boolean); },
      suche: q => { const n = M.norm(q); return liste().filter(x => M.norm(x.w).includes(n)).sort((a, b) => M.norm(b.w).startsWith(n) - M.norm(a.w).startsWith(n)); },
    });
  }
  function aliasSub(v, q) {
    return v.land ? ` <small>${esc(v.land)}</small>` : '';
  }
  function vereinPicker(wrap, leerIds) {
    return machePicker(wrap, { suche: q => M.sucheVereine(D.V, q, 500), text: v => v.name, sub: aliasSub, alle: () => D.V,
      leer: () => (leerIds?.() || []).map(id => VM.get(id)).filter(Boolean) });
  }
  function hallenPicker(wrap, leerIds) {
    return machePicker(wrap, { suche: q => M.sucheHallen(D.H, q, 500), text: M.halleText,
      alle: () => [...D.H].sort((a, b) => M.halleText(a).localeCompare(M.halleText(b), 'de')),
      leer: () => (leerIds?.() || []).map(id => HM.get(id)).filter(Boolean) });
  }
  // Häufigste Werte zuerst – zuerst aus diesem Block, dann aus den anderen Saisons desselben Teams
  function vorschlaege(a, felder) {
    const gleichesTeam = x => x.bereich === a.bereich && x.verein_id === a.verein_id && (x.team || '') === (a.team || '');
    const andere = aktivA().filter(x => x.id !== a.id && gleichesTeam(x)).map(x => x.id);
    const ids = liste => M.zaehle(D.SP.filter(s => liste.includes(s.abschnitt_id)).flatMap(s => felder.map(f => s[f])), x => x).map(x => x.key);
    return [...new Set([...ids([a.id]), ...ids(andere)])];
  }

  // Verein aus Picker holen – unbekannter Name → nachfragen und neu anlegen
  async function vereinAus(p, was) {
    if (p.id()) return p.id();
    const t = p.text(); if (!t) return null;
    const v = M.findeVerein(D.V, t); if (v) return v.id;
    if (!confirm(`«${t}» gibt es noch nicht als Verein.\n\nNeu anlegen? (Prüfe vorher die Vorschläge, damit derselbe Verein nicht doppelt vorkommt.)`)) throw new Error(`${was}: bitte einen Verein aus der Liste wählen.`);
    const { data, error } = await sb.from('ms_vereine').insert({ name: t }).select().single();
    if (error) throw error;
    D.V.push(data); VM.set(data.id, data);
    return data.id;
  }
  async function halleAus(p) {
    if (p.id()) return p.id();
    const t = p.text(); if (!t) return null;
    const h = M.findeHalle(D.H, t); if (h) return h.id;
    const { ort, name } = M.teileHalle(t);
    if (!confirm(`Neue Halle anlegen?\n\nOrt: ${ort}\nHalle: ${name || '(leer)'}\n\nTipp: «Ort, Halle» mit Komma eingeben.`)) throw new Error('Halle: bitte aus der Liste wählen.');
    const { data, error } = await sb.from('ms_hallen').insert({ ort, name }).select().single();
    if (error) throw error;
    D.H.push(data); HM.set(data.id, data);
    autoStandort(data);
    return data.id;
  }

  // ==============================================================
  //  DIALOG: Spiel
  // ==============================================================
  function oeffneSpiel(sp, abschnitt) {
    if (!sp && ro) return;
    if (sp && ro) return;   // Zuschauer:in: nur ansehen
    const a = abschnitt || AM.get(sp?.abschnitt_id);
    if (!a) return;
    const b = a.bereich, fan = b === 'fan';
    const dlg = root.querySelector('.ms-dlg-spiel');
    const f = dlg.querySelector('form');
    const vorher = spieleVon(a.id).filter(s => !s.abgesagt).at(-1);
    const teile = [...new Set(spieleVon(a.id).map(s => s.teil).filter(Boolean))];
    const ichOpt = Object.entries(M.ICH[b] || {});
    f.innerHTML = `
      <div><h2>${sp ? 'Spiel ändern' : '＋ Spiel'}</h2><p class="muted klein">${M.BEREICHE[b].icon} ${esc(a.saison)}${a.kategorie ? ` · ${esc(a.kategorie)}` : ''} · ${esc(abschnittTitel(a))}</p></div>
      ${teile.length || a.kategorie && a.kategorie !== 'Meisterschaft' ? `<label>Teil (optional, z.B. Turnier)<input name="teil" autocomplete="off" placeholder="z.B. La Saga Tenero"></label>` : ''}
      <div class="ms-reihe">
        <label>Datum<input type="date" name="datum"></label>
        <label class="schmal">Zeit<input type="time" name="zeit"></label>
      </div>
      <div class="ms-pick p-halle"><span class="lbl">Ort, Halle</span><input autocomplete="off" placeholder="z.B. Konolfingen, SLM Arena"><div class="ms-vor" hidden></div></div>
      <label class="ms-check"><input type="checkbox" name="livestream"> 📺 Livestream (statt Halle)</label>
      ${fan ? `
        <div class="ms-pick p-heim"><span class="lbl">Heim</span><input autocomplete="off" placeholder="Verein suchen …"><div class="ms-vor" hidden></div></div>
        <div class="ms-pick p-gast"><span class="lbl">Gast</span><input autocomplete="off" placeholder="Verein suchen …"><div class="ms-vor" hidden></div></div>
        <label>Liga / Wettbewerb<input name="liga" autocomplete="off" placeholder="z.B. M L-UPL, W Cup"></label>`
      : `<div class="ms-reihe">
          <div class="ms-pick p-gegner"><span class="lbl">Gegner</span><input autocomplete="off" placeholder="Verein suchen …"><div class="ms-vor" hidden></div></div>
          <label class="schmal">Zusatz<input name="gegner_zusatz" placeholder="z.B. U17" autocomplete="off"></label>
        </div>`}
      <div class="ms-reihe ms-res-reihe">
        <label class="schmal">${fan ? 'Heim' : 'Wir'}<input type="number" name="tore1" min="0" max="99" inputmode="numeric"></label>
        <span class="ms-doppel">:</span>
        <label class="schmal">${fan ? 'Gast' : 'Gegner'}<input type="number" name="tore2" min="0" max="99" inputmode="numeric"></label>
        <label>Entscheid<select name="entscheid"><option value="">regulär</option><option value="nv">n. Verlängerung</option><option value="np">n. Penaltys</option></select></label>
      </div>
      <label>Spielart<select name="spielart">${Object.entries(M.SPIELARTEN).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
      ${ichOpt.length ? `<div><span class="lbl">Ich</span><div class="seg ms-ich-wahl">${ichOpt.map(([k, t]) => `<label><input type="radio" name="ich" value="${k}">${t}</label>`).join('')}</div></div>` : ''}
      <label class="ms-check"><input type="checkbox" name="abgesagt"> Abgesagt / nicht gespielt</label>
      <label>Notiz<input name="notiz" autocomplete="off" placeholder="z.B. The Game!!, out 1/8-Final"></label>
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${sp ? '<button type="button" class="btn danger btn-weg">Löschen</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    const pH = hallenPicker(f.querySelector('.p-halle'), () => vorschlaege(a, ['halle_id']));
    const pG = !fan ? vereinPicker(f.querySelector('.p-gegner'), () => vorschlaege(a, ['gegner_id'])) : null;
    const pHeim = fan ? vereinPicker(f.querySelector('.p-heim'), () => vorschlaege(a, ['heim_id', 'gast_id'])) : null;
    const pGast = fan ? vereinPicker(f.querySelector('.p-gast'), () => vorschlaege(a, ['heim_id', 'gast_id'])) : null;
    textAuswahl(f.teil, () => teile);
    // Liga: bisherige Ligen, die von diesem Block zuerst
    textAuswahl(f.liga, () => D.SP.map(x => x.liga), () => M.zaehle(spieleVon(a.id), x => x.liga).map(x => x.key));
    const s = sp || {
      teil: vorher?.teil || '', spielart: vorher?.spielart || (fan ? 'meisterschaft' : 'meisterschaft'),
      liga: vorher?.liga || '', ich: b === 'trainer' ? 'dabei' : b === 'spieler' ? 'tor' : null,
    };
    if (f.teil) f.teil.value = s.teil || '';
    f.datum.value = s.datum || '';
    f.zeit.value = M.zeitKurz(s.zeit);
    pH.set(HM.get(s.halle_id));
    f.livestream.checked = !!s.livestream;
    if (pG) { pG.set(VM.get(s.gegner_id)); f.gegner_zusatz.value = s.gegner_zusatz || ''; }
    if (fan) { pHeim.set(VM.get(s.heim_id)); pGast.set(VM.get(s.gast_id)); f.liga.value = s.liga || ''; }
    f.tore1.value = s.tore1 ?? ''; f.tore2.value = s.tore2 ?? '';
    f.entscheid.value = s.entscheid || '';
    f.spielart.value = M.SPIELARTEN[s.spielart] ? s.spielart : s.spielart === 'ko' ? 'turnier' : 'meisterschaft';
    f.querySelectorAll('[name=ich]').forEach(r => { r.checked = r.value === s.ich; });
    f.abgesagt.checked = !!s.abgesagt;
    f.notiz.value = s.notiz || '';
    const halleSichtbar = () => { f.querySelector('.p-halle').hidden = f.livestream.checked; };
    f.livestream.onchange = halleSichtbar; halleSichtbar();
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };

    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      if (!confirm('Dieses Spiel löschen?')) return;
      const { error } = await sb.from('ms_spiele').delete().eq('id', sp.id);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Spiel gelöscht'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      fehler('');
      const t1 = f.tore1.value === '' ? null : +f.tore1.value, t2 = f.tore2.value === '' ? null : +f.tore2.value;
      if ((t1 == null) !== (t2 == null)) return fehler('Resultat: beide Zahlen ausfüllen (oder beide leer lassen).');
      if (f.entscheid.value && t1 === t2) return fehler('Nach Verlängerung/Penaltys kann es nicht unentschieden stehen.');
      const knopf = f.querySelector('.btn.primary'); knopf.disabled = true;
      try {
        const row = {
          abschnitt_id: a.id,
          teil: f.teil?.value.trim() || null,
          datum: f.datum.value || null,
          zeit: f.zeit.value || null,
          livestream: f.livestream.checked,
          halle_id: f.livestream.checked ? null : await halleAus(pH),
          tore1: t1, tore2: t2,
          entscheid: f.entscheid.value || null,
          spielart: f.spielart.value,
          ich: f.querySelector('[name=ich]:checked')?.value || null,
          abgesagt: f.abgesagt.checked,
          notiz: f.notiz.value.trim() || null,
        };
        if (fan) { row.heim_id = await vereinAus(pHeim, 'Heim'); row.gast_id = await vereinAus(pGast, 'Gast'); row.liga = f.liga.value.trim() || null; }
        else { row.gegner_id = await vereinAus(pG, 'Gegner'); row.gegner_zusatz = f.gegner_zusatz.value.trim() || null; }
        const { error } = sp ? await sb.from('ms_spiele').update(row).eq('id', sp.id) : await sb.from('ms_spiele').insert(row);
        if (error) throw error;
        offen.add(a.id);
        dlg.close(); toast('Gespeichert', 'ok'); neu();
      } catch (err) { fehler(fehlerText(err)); }
      knopf.disabled = false;
    };
    dlg.showModal();
  }

  // ==============================================================
  //  DIALOG: Saison/Team (Abschnitt)
  // ==============================================================
  function oeffneAbschnitt(a) {
    if (ro) return;
    const dlg = root.querySelector('.ms-dlg-abschnitt');
    const f = dlg.querySelector('form');
    const b0 = a?.bereich || bereich;
    f.innerHTML = `
      <h2>${a ? 'Saison/Team ändern' : '＋ Saison / Team'}</h2>
      <label>Bereich<select name="bereich">${Object.entries(M.BEREICHE).map(([k, x]) => `<option value="${k}" ${k === b0 ? 'selected' : ''}>${x.icon} ${x.lang}</option>`).join('')}</select></label>
      <div class="ms-reihe">
        <label>Saison / Jahr<input name="saison" placeholder="z.B. 2026/27 oder 2026" autocomplete="off" required></label>
        <label class="n-fan">Kategorie<input name="kategorie" placeholder="Meisterschaft" autocomplete="off"></label>
      </div>
      <div class="ms-pick p-verein n-fan"><span class="lbl">Mein Verein</span><input autocomplete="off" placeholder="z.B. UHC Lions Konolfingen"><div class="ms-vor" hidden></div></div>
      <div class="ms-reihe n-fan">
        <label>Team / Liga<input name="team" placeholder="z.B. Herren GF 3. Liga" autocomplete="off"></label>
        <label>Gruppe<input name="gruppe" placeholder="z.B. Gruppe 1" autocomplete="off"></label>
      </div>
      <label class="n-fan">Staff (eine Zeile pro Funktion)<textarea name="staff" rows="3" placeholder="HC: …&#10;AC: …"></textarea></label>
      <label>Notiz<textarea name="notiz" rows="3" placeholder="z.B. Zusammenfassung, «Keine Tabelle ersichtlich»"></textarea></label>
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${a ? '<button type="button" class="btn danger btn-weg">🗑</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    const pV = vereinPicker(f.querySelector('.p-verein'), () => [...new Set(aktivA().filter(x => x.bereich === f.bereich.value && x.verein_id).map(x => x.verein_id))]);
    // Dropdowns; Team und Gruppe: Werte des gewählten Vereins (und Teams) zuoberst
    const meinVerein = () => pV.id() || M.findeVerein(D.V, pV.text())?.id || null;
    textAuswahl(f.saison, () => D.A.map(x => x.saison));
    textAuswahl(f.kategorie, () => ['Meisterschaft', 'Prague Games', ...D.A.map(x => x.kategorie)]);
    textAuswahl(f.team, () => D.A.map(x => x.team), () => aktivA().filter(x => x.verein_id === meinVerein()).map(x => x.team));
    textAuswahl(f.gruppe, () => D.A.map(x => x.gruppe),
      () => aktivA().filter(x => x.verein_id === meinVerein() && (!f.team.value.trim() || x.team === f.team.value.trim())).map(x => x.gruppe));
    f.saison.value = a?.saison || '';
    f.kategorie.value = a?.kategorie || (a ? '' : 'Meisterschaft');
    pV.set(VM.get(a?.verein_id));
    f.team.value = a?.team || ''; f.gruppe.value = a?.gruppe || '';
    f.staff.value = a?.staff || ''; f.notiz.value = a?.notiz || '';
    const fanSicht = () => f.querySelectorAll('.n-fan').forEach(x => { x.hidden = f.bereich.value === 'fan'; });
    f.bereich.onchange = fanSicht; fanSicht();
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };
    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      const n = spieleVon(a.id).length;
      const ok = await frage({
        titel: `🗑 ${a.saison} ${abschnittTitel(a)} in den Papierkorb?`,
        html: `<div class="warnung">${plural(n, 'Spiel', 'Spiele')} und die Rangtabellen verschwinden aus allen Ansichten und Statistiken.</div>
          <p class="klein muted">Nichts wird gelöscht – unter <b>Verwaltung → Papierkorb</b> kannst du alles wiederherstellen.</p>`,
        knopf: 'In den Papierkorb',
      });
      if (!ok) return;
      const { error } = await sb.from('ms_abschnitte').update({ geloescht_am: new Date().toISOString() }).eq('id', a.id);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Liegt im Papierkorb'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      fehler('');
      const fan = f.bereich.value === 'fan';
      const row = {
        bereich: f.bereich.value,
        saison: f.saison.value.trim(),
        kategorie: fan ? null : f.kategorie.value.trim() || null,
        team: fan ? null : f.team.value.trim() || null,
        gruppe: fan ? null : f.gruppe.value.trim() || null,
        staff: fan ? null : f.staff.value.trim() || null,
        notiz: f.notiz.value.trim() || null,
      };
      if (!row.saison) return fehler('Saison oder Jahr ausfüllen.');
      try {
        row.verein_id = fan ? null : await vereinAus(pV, 'Mein Verein');
        const r = a ? await sb.from('ms_abschnitte').update(row).eq('id', a.id).select().single()
          : await sb.from('ms_abschnitte').insert(row).select().single();
        if (r.error) throw r.error;
        offen.add(r.data.id);
        bereich = row.bereich; setEinst({ bereich });
        dlg.close(); toast('Gespeichert', 'ok');
        if (tab !== 'spiele') { tab = 'spiele'; zeichne(); }
        neu();
      } catch (err) { fehler(fehlerText(err)); }
    };
    dlg.showModal();
  }

  // ==============================================================
  //  DIALOG: Rangtabelle
  // ==============================================================
  function oeffneTabelle(a, titel) {
    if (ro) return;
    const dlg = root.querySelector('.ms-dlg-tabelle');
    const f = dlg.querySelector('form');
    const neuT = titel == null;
    const alt = neuT ? [] : D.TB.filter(z => z.abschnitt_id === a.id && z.titel === titel).sort((x, y) => (x.rang ?? 99) - (y.rang ?? 99));
    const zeile = (z = {}) => `<tr>
      <td><input name="rang" type="number" min="1" inputmode="numeric" value="${z.rang ?? ''}"></td>
      <td><input name="verein" list="ms-dl-verein" class="breit" value="${esc(vName(z.verein_id))}" placeholder="Verein" autocomplete="off"></td>
      <td><input name="team" class="mittel" value="${esc(z.team || '')}" placeholder="z.B. U14" autocomplete="off"></td>
      ${SPALTEN.slice(1).map(([k]) => `<td><input name="${k}" type="number" inputmode="numeric" value="${z[k] ?? ''}"></td>`).join('')}
      <td><input name="eigenes" type="radio" ${z.eigenes ? 'checked' : ''} aria-label="Mein Team"></td>
      <td><button type="button" class="btn ghost small z-weg" aria-label="Zeile entfernen">✕</button></td>
    </tr>`;
    f.innerHTML = `
      <div><h2>🏆 Rangtabelle</h2><p class="muted klein">${esc(a.saison)} · ${esc(abschnittTitel(a))}</p></div>
      <label>Titel (bei mehreren Tabellen, sonst leer)<input name="titel" value="${esc(titel || '')}" placeholder="z.B. Gruppe 1, Tenero U14B" autocomplete="off"></label>
      <p class="muted klein">Vereine aus der Liste wählen (wird beim Tippen vorgeschlagen). ◉ = mein Team. Leere Felder sind ok.</p>
      <div class="ms-scroll"><table class="ms-edit">
        <thead><tr>${SPALTEN.slice(0, 1).map(([, t]) => `<th>${t}</th>`).join('')}<th>Verein</th><th>Zusatz</th>${SPALTEN.slice(1).map(([, t]) => `<th>${t}</th>`).join('')}<th>◉</th><th></th></tr></thead>
        <tbody>${(alt.length ? alt : [{}, {}, {}, {}, {}, {}, {}, {}]).map(zeile).join('')}</tbody>
      </table></div>
      <div><button type="button" class="btn ghost small z-neu">＋ Zeile</button></div>
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${!neuT ? '<button type="button" class="btn danger btn-weg">🗑</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    const tbody = f.querySelector('tbody');
    textAuswahl(f.titel, () => D.TB.filter(z => z.abschnitt_id === a.id).map(z => z.titel));
    // Radio-Gruppe über alle Zeilen (nur eine «mein Team»)
    tbody.addEventListener('change', e => { if (e.target.name === 'eigenes') tbody.querySelectorAll('[name=eigenes]').forEach(r => { if (r !== e.target) r.checked = false; }); });
    f.querySelector('.z-neu').onclick = () => {
      tbody.insertAdjacentHTML('beforeend', zeile({ rang: tbody.rows.length + 1 }));
    };
    tbody.addEventListener('click', e => { if (e.target.closest('.z-weg')) e.target.closest('tr').remove(); });
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };
    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    const loescheAlt = () => sb.from('ms_tabellen').delete().eq('abschnitt_id', a.id).eq('titel', titel);
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      if (!confirm('Diese Rangtabelle löschen?')) return;
      const { error } = await loescheAlt();
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Tabelle gelöscht'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      fehler('');
      const nt = f.titel.value.trim();
      if (nt !== (titel ?? '') && D.TB.some(z => z.abschnitt_id === a.id && z.titel === nt)) return fehler('Eine Tabelle mit diesem Titel gibt es schon.');
      const zahl = v => v === '' ? null : Math.trunc(+v);
      const zeilen = [...tbody.rows].map(tr => {
        const g = n => tr.querySelector(`[name=${n}]`);
        return { tr, verein: g('verein').value.trim(), team: g('team').value.trim() || null, eigenes: g('eigenes').checked,
          ...Object.fromEntries(SPALTEN.map(([k]) => [k, zahl(g(k).value)])) };
      }).filter(z => z.verein || z.sp != null || z.punkte != null);
      const unbekannt = [...new Set(zeilen.filter(z => z.verein && !M.findeVerein(D.V, z.verein)).map(z => z.verein))];
      if (zeilen.some(z => !z.verein)) return fehler('Jede Zeile braucht einen Verein.');
      if (unbekannt.length && !confirm(`Diese Vereine gibt es noch nicht und werden neu angelegt:\n\n${unbekannt.join('\n')}\n\nOk?`)) return;
      const knopf = f.querySelector('.btn.primary'); knopf.disabled = true;
      try {
        for (const name of unbekannt) {
          const { data, error } = await sb.from('ms_vereine').insert({ name }).select().single();
          if (error) throw error;
          D.V.push(data);
        }
        const rows = zeilen.map(({ tr, verein, ...z }) => ({ ...z, abschnitt_id: a.id, titel: nt, verein_id: M.findeVerein(D.V, verein).id }));
        if (!neuT) { const { error } = await loescheAlt(); if (error) throw error; }
        if (rows.length) { const { error } = await sb.from('ms_tabellen').insert(rows); if (error) throw error; }
        offen.add(a.id);
        dlg.close(); toast('Tabelle gespeichert', 'ok'); neu();
      } catch (err) { fehler(fehlerText(err)); }
      knopf.disabled = false;
    };
    dlg.showModal();
  }

  // ==============================================================
  //  DIALOG: Verein / Halle (inkl. Zusammenführen)
  // ==============================================================
  function oeffneVerein(v) {
    const dlg = root.querySelector('.ms-dlg-verein');
    const f = dlg.querySelector('form');
    f.innerHTML = `
      <h2>${v ? 'Verein ändern' : '＋ Verein'}</h2>
      <label>Name<input name="name" required autocomplete="off"></label>
      <label>Land (leer = Schweiz)<input name="land" placeholder="z.B. CZE, FIN, SWE" maxlength="10" autocomplete="off"></label>
      ${hatFusion() ? `<div class="ms-fusion">
        <div class="ms-pick p-nachfolger"><span class="lbl">Fusioniert in (heutiger Verein, sonst leer)</span><input autocomplete="off" placeholder="z.B. Unihockey Emme"><div class="ms-vor" hidden></div></div>
        <label>ab Saison<input name="fusion_ab" placeholder="z.B. 2025/26" autocomplete="off"></label>
        <p class="muted klein">Die Spiele behalten den damaligen Namen. In der Gegner-Bilanz erscheint alles unter dem heutigen Verein.</p>
      </div>` : ''}
      ${v ? `<details class="ms-merge"><summary>🔗 Mit anderem Verein zusammenführen …</summary>
        <p class="muted klein">Alle Spiele und Tabellen von «${esc(v.name)}» gehen an den gewählten Verein. «${esc(v.name)}» wird danach gelöscht.</p>
        <div class="ms-pick p-ziel"><span class="lbl">Zusammenführen mit</span><input autocomplete="off" placeholder="Verein suchen …"><div class="ms-vor" hidden></div></div>
        <button type="button" class="btn ghost small btn-merge">Zusammenführen</button>
      </details>` : ''}
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${v ? '<button type="button" class="btn danger btn-weg">🗑</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    f.name.value = v?.name || ''; f.land.value = v?.land || '';
    textAuswahl(f.land, () => D.V.map(x => x.land));
    const pN = hatFusion() ? machePicker(f.querySelector('.p-nachfolger'), { suche: q => M.sucheVereine(D.V.filter(x => x.id !== v?.id), q, 500), text: x => x.name, sub: aliasSub, alle: () => D.V.filter(x => x.id !== v?.id) }) : null;
    if (pN) { pN.set(VM.get(v?.nachfolger_id)); f.fusion_ab.value = v?.fusion_ab || ''; textAuswahl(f.fusion_ab, () => [...D.V.map(x => x.fusion_ab), ...D.A.map(x => M.saisonName(x.saison))]); }
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };
    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    const pZ = v ? machePicker(f.querySelector('.p-ziel'), { suche: q => M.sucheVereine(D.V.filter(x => x.id !== v.id), q), text: x => x.name, sub: aliasSub }) : null;
    f.querySelector('.btn-merge')?.addEventListener('click', async () => {
      const ziel = VM.get(pZ.id()) || M.findeVerein(D.V.filter(x => x.id !== v.id), pZ.text());
      if (!ziel) return fehler('Ziel-Verein aus der Liste wählen.');
      if (!confirm(`«${v.name}» mit «${ziel.name}» zusammenführen?\n\nAlles von «${v.name}» gehört danach zu «${ziel.name}».`)) return;
      try {
        // Ziel war als Nachfolger von v eingetragen → sonst zeigt es danach auf sich selbst
        if (ziel.nachfolger_id === v.id) { const r0 = await sb.from('ms_vereine').update({ nachfolger_id: null, fusion_ab: null }).eq('id', ziel.id); if (r0.error) throw r0.error; }
        for (const [tab, spalten] of [['ms_spiele', ['gegner_id', 'heim_id', 'gast_id']], ['ms_tabellen', ['verein_id']], ['ms_abschnitte', ['verein_id']], ...(D.wgFehlt ? [] : [['ms_werdegang', ['verein_id']]]), ...(hatFusion() ? [['ms_vereine', ['nachfolger_id']]] : [])])
          for (const sp of spalten) { const { error } = await sb.from(tab).update({ [sp]: ziel.id }).eq(sp, v.id); if (error) throw error; }
        const r = await sb.from('ms_vereine').delete().eq('id', v.id); if (r.error) throw r.error;
        dlg.close(); toast(`Zusammengeführt mit ${ziel.name}`, 'ok'); neu();
      } catch (err) { fehler(fehlerText(err)); }
    });
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      if (!confirm(`«${v.name}» löschen?`)) return;
      const { error } = await sb.from('ms_vereine').delete().eq('id', v.id);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Gelöscht'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      const name = f.name.value.trim();
      if (!name) return fehler('Name ausfüllen.');
      const doppelt = D.V.find(x => x.id !== v?.id && M.norm(name) === M.norm(x.name));
      if (doppelt) return fehler(`«${doppelt.name}» gibt es schon – stattdessen «Zusammenführen» verwenden.`);
      const row = { name, land: f.land.value.trim().toUpperCase() || null };
      if (pN) {
        const nId = pN.id() || (pN.text() ? M.findeVerein(D.V, pN.text())?.id : null);
        if (pN.text() && !nId) return fehler('«Fusioniert in»: bitte einen bestehenden Verein aus der Liste wählen (zuerst anlegen, falls nötig).');
        if (nId && v && M.heutigerVerein(new Map([...VM, [v.id, { ...v, nachfolger_id: nId }]]), nId) === v.id) return fehler('Das ergäbe einen Kreis – ein Verein kann nicht in sich selbst fusionieren.');
        row.nachfolger_id = nId || null;
        row.fusion_ab = nId ? f.fusion_ab.value.trim() || null : null;
      }
      const { error } = v ? await sb.from('ms_vereine').update(row).eq('id', v.id) : await sb.from('ms_vereine').insert(row);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Gespeichert', 'ok'); neu();
    };
    dlg.showModal();
  }

  function oeffneHalle(h) {
    const dlg = root.querySelector('.ms-dlg-verein');
    const f = dlg.querySelector('form');
    f.innerHTML = `
      <h2>${h ? 'Halle ändern' : '＋ Halle'}</h2>
      <label>Ort<input name="ort" required autocomplete="off"></label>
      <label>Halle (darf leer sein)<input name="name" autocomplete="off"></label>
      ${h ? `<details class="ms-merge"><summary>🔗 Mit anderer Halle zusammenführen …</summary>
        <p class="muted klein">Alle Spiele in «${esc(M.halleText(h))}» gehen an die gewählte Halle, diese hier wird gelöscht.</p>
        <div class="ms-pick p-ziel"><span class="lbl">Zusammenführen mit</span><input autocomplete="off" placeholder="Halle suchen …"><div class="ms-vor" hidden></div></div>
        <button type="button" class="btn ghost small btn-merge">Zusammenführen</button>
      </details>` : ''}
      <p class="form-error error" hidden></p>
      <div class="dlg-actions">
        ${h ? '<button type="button" class="btn danger btn-weg">🗑</button><span class="ms-luecke"></span>' : ''}
        <button type="button" class="btn ghost btn-abbr">Abbrechen</button>
        <button class="btn primary">Speichern</button>
      </div>`;
    f.ort.value = h?.ort || ''; f.name.value = h?.name || '';
    textAuswahl(f.ort, () => D.H.map(x => x.ort));
    textAuswahl(f.name, () => D.H.map(x => x.name), () => D.H.filter(x => x.ort === f.ort.value.trim()).map(x => x.name));
    const fehler = msg => { const el = f.querySelector('.form-error'); el.textContent = msg; el.hidden = !msg; };
    f.querySelector('.btn-abbr').onclick = () => dlg.close();
    const pZ = h ? machePicker(f.querySelector('.p-ziel'), { suche: q => M.sucheHallen(D.H.filter(x => x.id !== h.id), q), text: M.halleText }) : null;
    f.querySelector('.btn-merge')?.addEventListener('click', async () => {
      const ziel = HM.get(pZ.id()) || M.findeHalle(D.H.filter(x => x.id !== h.id), pZ.text());
      if (!ziel) return fehler('Ziel-Halle aus der Liste wählen.');
      if (!confirm(`«${M.halleText(h)}» mit «${M.halleText(ziel)}» zusammenführen?`)) return;
      let r = await sb.from('ms_spiele').update({ halle_id: ziel.id }).eq('halle_id', h.id);
      if (!r.error) r = await sb.from('ms_hallen').delete().eq('id', h.id);
      if (r.error) return fehler(fehlerText(r.error));
      dlg.close(); toast('Zusammengeführt', 'ok'); neu();
    });
    f.querySelector('.btn-weg')?.addEventListener('click', async () => {
      const n = D.SP.filter(s => s.halle_id === h.id).length;
      if (!confirm(n ? `«${M.halleText(h)}» wird in ${plural(n, 'Spiel', 'Spielen')} verwendet – dort wird die Halle leer. Trotzdem löschen?` : `«${M.halleText(h)}» löschen?`)) return;
      const { error } = await sb.from('ms_hallen').delete().eq('id', h.id);
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Gelöscht'); neu();
    });
    f.onsubmit = async e => {
      e.preventDefault();
      const row = { ort: f.ort.value.trim(), name: f.name.value.trim() };
      if (!row.ort) return fehler('Ort ausfüllen.');
      // Ort/Name geändert → Standort neu suchen lassen (ausser von Hand gesetzt)
      if (h && hatGeo() && h.geo !== 'hand' && (row.ort !== h.ort || row.name !== h.name)) Object.assign(row, { lat: null, lon: null, geo: null });
      const { data, error } = h ? await sb.from('ms_hallen').update(row).eq('id', h.id).select().single() : await sb.from('ms_hallen').insert(row).select().single();
      if (error) return fehler(fehlerText(error));
      dlg.close(); toast('Gespeichert', 'ok'); neu();
      if (data && hatGeo() && data.lat == null && data.geo !== 'hand') autoStandort(data);   // neu oder Ort/Name geändert
    };
    dlg.showModal();
  }

  // ---- Bestätigungs-Dialog (wie Hauptseite) ----------------------
  function frage({ titel, html, knopf, tippen }) {
    const fd = root.querySelector('.ms-dlg-frage');
    return new Promise(resolve => {
      fd.querySelector('.f-titel').textContent = titel;
      fd.querySelector('.f-inhalt').innerHTML = html;
      const ja = fd.querySelector('.btn-ja');
      const feld = fd.querySelector('.f-tippen');
      const inp = feld.querySelector('input');
      ja.textContent = knopf;
      feld.hidden = !tippen;
      inp.value = '';
      if (tippen) feld.querySelector('.f-soll').textContent = tippen;
      const pruefe = () => { ja.disabled = !!tippen && inp.value.trim() !== tippen; };
      pruefe();
      inp.oninput = pruefe;
      const fertig = wert => { fd.close(); resolve(wert); };
      ja.onclick = () => fertig(true);
      fd.querySelector('.btn-nein').onclick = () => fertig(false);
      fd.oncancel = () => resolve(false);
      fd.showModal();
    });
  }
}

function dialogeHTML() {
  return `
  <datalist id="ms-dl-verein"></datalist>
  <dialog class="dlg ms-dlg ms-dlg-spiel"><form class="dlg-body ms-form" novalidate></form></dialog>
  <dialog class="dlg ms-dlg ms-dlg-abschnitt"><form class="dlg-body ms-form" novalidate></form></dialog>
  <dialog class="dlg ms-dlg ms-dlg-tabelle"><form class="dlg-body ms-form" novalidate></form></dialog>
  <dialog class="dlg ms-dlg ms-dlg-verein"><form class="dlg-body ms-form" novalidate></form></dialog>
  <dialog class="dlg ms-dlg ms-dlg-frage">
    <div class="dlg-body">
      <h2 class="f-titel"></h2>
      <div class="f-inhalt"></div>
      <label class="f-tippen" hidden><span>Zur Bestätigung <b class="f-soll"></b> eintippen</span>
        <input autocomplete="off" autocapitalize="off" spellcheck="false">
      </label>
      <div class="dlg-actions">
        <button type="button" class="btn ghost btn-nein">Abbrechen</button>
        <button type="button" class="btn btn-ja">Löschen</button>
      </div>
    </div>
  </dialog>`;
}
