// « Dehors et présence » in « Domotique » (SPEC §5.4i): the outdoor weather and pollen once the household turns it on
// (its consent: the home's position, rounded to 0.1°, goes to Open-Meteo), the day's sun, and the phones followed for
// presence. The view is pure; `outsideWire` loads it and saves each change.
import { esc } from './view.js';

/**
 * @typedef {{meteo: boolean, attribution: string, why: string, conseil: {ok: boolean, pourquoi: string} | null,
 *   dehors: import('/core/outside.js').Outdoor | null, soleil: {lever: string | null, coucher: string | null},
 *   presence: {mode: 'arp' | 'off', phones: import('/core/outside.js').Phone[]}}} OutsideView
 */

const POLLEN = { aulne: 'aulne', bouleau: 'bouleau', graminees: 'graminées', armoise: 'armoise', olivier: 'olivier', ambroisie: 'ambroisie' };
const LEVEL = { faible: 'faible', moyen: 'moyen', eleve: 'élevé' };
const n1 = (/** @type {number} */ v) => String(Math.round(v * 10) / 10).replace('.', ',');

/** The section, or a placeholder while it loads. @param {OutsideView | null} o */
export function outsideHtml(o) {
  if (!o) return '<h2>Dehors et présence</h2><p class="hint">Chargement…</p>';
  const sun = o.soleil.lever && o.soleil.coucher ? `Soleil aujourd’hui : lever ${o.soleil.lever}, coucher ${o.soleil.coucher} (calculés ici, rien n’est envoyé).` : 'Le soleil ne se lève ou ne se couche pas aujourd’hui à cette latitude.';
  const m = o.dehors?.meteo, p = o.dehors?.pollen;
  const weather = !o.meteo
    ? `<p class="hint">Désactivée. L’activer envoie la position du logement, arrondie à 0,1° (une dizaine de km), à Open-Meteo toutes les 30 minutes au plus ; rien d’autre ne part.</p>
<button class="btn ghost" data-a="meteoOn">Activer la météo extérieure</button>`
    : `${m ? `<p><b>${n1(m.temperature)} °C</b>, ${Math.round(m.humidite)} % d’humidité${m.pluie > 0 ? `, pluie ${n1(m.pluie)} mm` : ''}, vent ${Math.round(m.vent)} km/h.${p ? ` Pollen : ${POLLEN[p.type]} ${LEVEL[p.niveau]} (${Math.round(p.valeur)} grains/m³).` : ''}</p>` : `<p class="late">${esc(o.why)}</p>`}
${o.conseil ? `<p class="${o.conseil.ok ? 'hint' : 'late'}">${esc(o.conseil.pourquoi)}</p>` : ''}
<p class="hint">${esc(o.attribution)}. La position envoyée est arrondie à 0,1°.</p>
<button class="btn ghost" data-a="meteoOff">Désactiver</button>`;
  const phones = o.presence.phones.map((ph) => `<div class="row"><span><b>${esc(ph.nom)}</b> : ${ph.present ? 'à la maison' : 'absent'} <span class="hint">${esc(ph.mac)}</span></span><span class="grow"></span><button class="btn ghost" data-a="delPhone" data-id="${esc(ph.id)}" aria-label="Ne plus suivre ${esc(ph.nom)}">×</button></div>`).join('');
  const mode = o.presence.mode === 'arp'
    ? '<p class="hint">Maison lit la table ARP du PC chaque minute : un téléphone vu est à la maison, un téléphone absent 15 minutes est parti. Les scènes « Quelqu’un rentre » et « Tout le monde est parti » suivent.</p>'
    : '<p class="late">La présence est désactivée sur ce serveur (MAISON_PRESENCE n’est pas « arp ») : les téléphones sont gardés, rien n’est lu.</p>';
  return `<h2>Dehors et présence</h2>
<p class="hint">${sun}</p>
<h3>Météo et pollen</h3>
${weather}
<h3>Présence</h3>
${mode}
${phones || '<p class="hint">Aucun téléphone suivi.</p>'}
<form class="row" id="phoneForm"><input name="nom" placeholder="Téléphone de…" maxlength="40" required aria-label="Nom du téléphone">
<input name="mac" placeholder="Adresse Wi-Fi (aa:bb:cc:dd:ee:ff)" required aria-label="Adresse Wi-Fi du téléphone"><button class="btn ghost">Suivre</button></form>
<p class="hint">L’adresse Wi-Fi est dans les réglages du téléphone (sur iPhone : Réglages, Wi-Fi, ⓘ du réseau de la maison, « Adresse Wi-Fi » ; garde l’adresse privée « fixe » pour ce réseau).</p>`;
}

/**
 * Loads the section and wires its buttons and form.
 * @param {{api: any, toast: (m: string) => void, fail: (e: unknown) => void}} ctx
 */
export function outsideWire({ api, toast, fail }) {
  const box = document.getElementById('outside');
  if (!box) return { load: async () => {} };
  /** @type {OutsideView | null} */
  let view = null;
  const draw = () => { box.innerHTML = outsideHtml(view); };
  const load = async () => {
    try { view = await api.outside(); } catch (e) { fail(e); }
    draw();
  };
  box.addEventListener('click', async (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-a]'));
    if (!b) return;
    try {
      if (b.dataset.a === 'meteoOn') { view = await api.patchOutside({ meteo: true }); toast('Météo extérieure activée'); }
      else if (b.dataset.a === 'meteoOff') { view = await api.patchOutside({ meteo: false }); toast('Météo extérieure désactivée'); }
      else if (b.dataset.a === 'delPhone') view = await api.removePhone(b.dataset.id);
      else return;
      draw();
    } catch (er) { fail(er); }
  });
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = /** @type {HTMLFormElement} */ (e.target), data = new FormData(f);
    try {
      view = await api.addPhone({ nom: String(data.get('nom') ?? ''), mac: String(data.get('mac') ?? '') });
      draw();
      toast('Téléphone suivi');
    } catch (er) { fail(er); }
  });
  draw();
  return { load };
}
