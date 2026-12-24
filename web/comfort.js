// « Confort » (SPEC §5.4j): the crossed alerts, each with its measurement, its threshold and what set it off; the
// comfort score of each room, part by part; the ideal bedroom's last night. The view is pure; `comfortWire` loads it
// when the tab opens and keeps the tab's count of alerts.
import { esc } from './view.js';

/**
 * @typedef {{meteo: boolean, dehors: {temperature: number, humidite: number} | null,
 *   alertes: import('/core/comfort.js').Alert[], pieces: import('/core/comfort.js').RoomComfort[],
 *   chambres: import('/core/comfort.js').Bedroom[]}} ComfortView
 */

const SRC = { capteur: 'capteur', manuel: 'saisi', estimation: 'estimation' };
const fmtDay = (/** @type {string} */ d) => d.split('-').reverse().slice(0, 2).join('/');

/** A score's word. @param {number} s */
export function scoreWord(s) {
  return s >= 80 ? 'bon' : s >= 60 ? 'correct' : s >= 40 ? 'moyen' : 'mauvais';
}

/** One alert, explained. @param {import('/core/comfort.js').Alert} a */
function alertHtml(a) {
  return `<article class="card"><div class="card-h"><h3>${esc(a.titre)}</h3><span class="chip">${esc(SRC[a.source] ?? a.source)}</span></div>
<p class="why"><b>Mesure :</b> ${esc(a.mesure)}<br><b>Seuil :</b> ${esc(a.seuil)}<br><b>Déclencheur :</b> ${esc(a.declencheur)}</p>
<p class="late">${esc(a.conseil)}</p></article>`;
}

/** A room's score and its parts. @param {import('/core/comfort.js').RoomComfort} r */
function roomHtml(r) {
  const head = r.score === null ? '<span class="chip">rien de mesuré</span>' : `<span class="chip">${r.score}/100 · ${scoreWord(r.score)}</span>`;
  const parts = r.parts.map((p) => `<li><b>${esc(p.label)}</b> ${p.score}/100 : ${esc(p.valeur)} <span class="hint">(cible ${esc(p.cible)} ; ${esc(SRC[p.source] ?? p.source)}${p.source === 'estimation' ? '' : ` le ${fmtDay(p.date)}`})</span></li>`).join('');
  return `<article class="card"><div class="card-h"><h3>${esc(r.piece)}</h3>${head}</div>
${parts ? `<ul class="comfort-parts">${parts}</ul>` : '<p class="hint">Note une température ou une humidité dans le panneau de la pièce (Plan), ou place un capteur (Domotique).</p>'}</article>`;
}

/** A bedroom's night. @param {import('/core/comfort.js').Bedroom} b */
function bedroomHtml(b) {
  const crit = b.criteres.map((c) => `<li><b>${esc(c.label)}</b> ${esc(c.valeur)} <span class="hint">(cible ${esc(c.cible)})</span> ${c.ok ? '<span class="chip">bien</span>' : '<span class="late">à revoir</span>'}</li>`).join('');
  return `<article class="card"><div class="card-h"><h3>${esc(b.piece)}</h3><span class="hint">nuit du ${fmtDay(b.nuit)}${b.enCours ? ' (en cours)' : ''}</span></div>
${crit ? `<ul class="comfort-parts">${crit}</ul>` : '<p class="hint">Aucune mesure cette nuit : un capteur de température, de CO2 ou de lumière dans la chambre la suit.</p>'}</article>`;
}

/** The tab's content, or a placeholder while it loads. @param {ComfortView | null} v */
export function comfortHtml(v) {
  if (!v) return '<h2>Confort</h2><p class="hint">Chargement…</p>';
  const meteo = v.meteo
    ? v.dehors ? `Dehors : ${String(Math.round(v.dehors.temperature * 10) / 10).replace('.', ',')} °C : la condensation se calcule sur les vitres.` : 'La météo extérieure ne répond pas : la condensation se lit sur l’humidité seule.'
    : 'Météo extérieure désactivée : la condensation se lit sur l’humidité seule, la saison de chauffe sur le mois (Domotique, « Dehors et présence », pour l’activer).';
  const chambres = v.chambres.length ? `<div class="cards">${v.chambres.map(bedroomHtml).join('')}</div>` : '<p class="hint">Aucune pièce n’a l’usage « chambre » sur le plan.</p>';
  return `<h2>Alertes</h2>
<p class="hint">Calculées sur les mesures des deux dernières heures (capteurs, ou saisies du jour). Chacune dit sa mesure, son seuil et ce qui l’a déclenchée. ${esc(meteo)}</p>
${v.alertes.length ? `<div class="cards">${v.alertes.map(alertHtml).join('')}</div>` : '<p>Aucune alerte en ce moment.</p>'}
<h2 style="margin-top:24px">Confort par pièce</h2>
<p class="hint">Température, humidité, air (CO2), bruit et lumière, chacun sur 100, d’après la dernière mesure des 7 derniers jours ; la lumière est l’estimation de la zone la plus claire ce mois-ci.</p>
${v.pieces.length ? `<div class="cards">${v.pieces.map(roomHtml).join('')}</div>` : '<p class="hint">Aucune pièce sur le plan.</p>'}
<h2 style="margin-top:24px">Chambre idéale</h2>
<p class="hint">La nuit de 22 h à 7 h : 16 à 19 °C, CO2 sous 1 000 ppm, sombre (5 lx au plus), calme (35 dB au plus). Le matin, la carte en dit une ligne.</p>
${chambres}`;
}

/**
 * Loads the tab and keeps its count of alerts.
 * @param {{api: any, fail: (e: unknown) => void}} ctx
 */
export function comfortWire({ api, fail }) {
  const box = document.getElementById('comfort'), count = document.getElementById('alertCount');
  /** @type {ComfortView | null} */
  let view = null;
  const draw = () => {
    if (box) box.innerHTML = comfortHtml(view);
    if (count) { const n = view?.alertes.length ?? 0; count.hidden = !n; count.textContent = String(n); }
  };
  /** `quiet`: at the page's start, offline says nothing (the tab says so when opened). */
  const load = async (quiet = false) => {
    try { view = await api.comfort(); } catch (e) { if (!quiet) fail(e); }
    draw();
  };
  draw();
  return { load };
}
