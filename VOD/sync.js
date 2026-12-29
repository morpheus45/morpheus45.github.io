/* PIPSILY — favoris et reprise de lecture partagés entre les appareils d'un compte
   (table Supabase user_data : une ligne par compte, lisible par lui seul).

   Les interfaces continuent d'écrire dans localStorage. Ce fichier compare, fusionne entrée par
   entrée (la plus récente gagne), puis émet « pf-sync » si l'appareil a reçu du nouveau.
   Retrait : l'entrée devient { x:1, date }, sinon un autre appareil la ferait revenir. Il se
   déduit du « miroir » (pf_sync_v1 : clé → date connue, négative si retirée).

   Chargé tel quel par toutes les interfaces, Chrome 61 compris (pas de copie dans legacy/) :
   ne pas y employer « ?. », « ?? » ni « {...objet} ». */
(function(w){
'use strict';
const P = 'pf_progress_v4', F = 'pf_favorites_v4', MIR = 'pf_sync_v1';
const OUBLI = 180 * 86400000;        // un retrait est retenu 180 jours
let db = null, uid = null, busy = false, rawVu = null, last = 0, ligneVue = null;

const ls    = k => localStorage.getItem(k);
const json  = k => { try { return JSON.parse(ls(k)); } catch(e){ return null; } };
const brut  = () => ls(P) + '\n' + ls(F);
const cle   = f => String(f && (f.key || f.k) || '');
const date  = e => e ? +(e.ts || e.at) || 0 : -1;
const carte = l => { const o = {}; (Array.isArray(l) ? l : []).forEach(f => { const k = cle(f); if(k && !o[k]) o[k] = f; }); return o; };
const vifs  = m => Object.keys(m).filter(k => !m[k].x);

// loc : contenu de l'appareil, null s'il est absent ou illisible (rien n'est alors pris pour un retrait)
function fusion(loc, mir, dist, now){
  const out = Object.assign({}, loc);
  Object.keys(out).forEach(k => { if(!out[k]) delete out[k]; });
  if(loc) Object.keys(mir || {}).forEach(k => {
    if(!out[k]) out[k] = { x: 1, ts: mir[k] < 0 ? -mir[k] : Math.max(now, mir[k] + 1) };
  });
  Object.keys(dist).forEach(k => { if(date(dist[k]) > date(out[k])) out[k] = dist[k]; });
  Object.keys(out).forEach(k => { if(out[k].x && now - date(out[k]) > OUBLI) delete out[k]; });
  return out;
}

async function sync(){
  if(busy || !uid) return;
  busy = true; last = Date.now();
  const lire = c => db.from('user_data').select(c).eq('user_id', uid).maybeSingle();
  try {
    // Rien de neuf ici : ne relire la ligne entière que si un autre appareil l'a changée
    if(ligneVue && brut() === rawVu){
      const r = await lire('updated_at');
      if(!r.data || r.data.updated_at === ligneVue) return;
    }
    for(let essai = 0; essai < 4; essai++){
      const r = await lire('progress,favorites,updated_at'), row = r.data;
      if(r.error) return;
      // De la lecture à l'écriture locale : aucun await, l'interface ne peut rien changer entre-temps
      const now = Date.now(), mir = json(MIR) || {}, lp = json(P), lf = json(F);
      const L = { p: lp && typeof lp === 'object' && !Array.isArray(lp) ? lp : null, f: Array.isArray(lf) ? carte(lf) : null };
      const D = { p: row && row.progress || {}, f: carte(row && row.favorites) };
      // Liste pleine (500) : l'interface coupe les plus anciens, ce ne sont pas des retraits
      const M = { p: fusion(L.p, mir.p, D.p, now), f: fusion(L.f, lf && lf.length >= 500 ? null : mir.f, D.f, now) };
      const recu  = c => vifs(M[c]).some(k => !L[c] || M[c][k] !== L[c][k]) || Object.keys(L[c] || {}).some(k => !M[c][k] || M[c][k].x);
      const aDire = c => Object.keys(M[c]).some(k => date(M[c][k]) > date(D[c][k]));
      const rp = recu('p'), rf = recu('f');
      if(rp){ const o = {}; vifs(M.p).forEach(k => { o[k] = M.p[k]; }); localStorage.setItem(P, JSON.stringify(o)); }
      if(rf) localStorage.setItem(F, JSON.stringify(vifs(M.f).map(k => M.f[k]).sort((a, b) => date(b) - date(a))));
      const dates = m => { const o = {}; Object.keys(m).forEach(k => { o[k] = m[k].x ? -date(m[k]) : date(m[k]); }); return o; };
      localStorage.setItem(MIR, JSON.stringify({ u: uid, p: dates(M.p), f: dates(M.f) }));
      const raw = brut();
      if(rp || rf) w.dispatchEvent(new Event('pf-sync'));

      const maj = {};
      if(aDire('p')) maj.progress = M.p;
      if(aDire('f')) maj.favorites = Object.keys(M.f).map(k => M.f[k].x ? { key: k, x: 1, at: date(M.f[k]) } : M.f[k]);
      if(!maj.progress && !maj.favorites){ rawVu = raw; ligneVue = row && row.updated_at; return; }
      maj.updated_at = new Date().toISOString();
      // Écrit seulement si personne n'a écrit depuis la lecture ; sinon on relit et on refusionne
      const t = db.from('user_data');
      const e = await (row ? t.update(maj).eq('user_id', uid).eq('updated_at', row.updated_at)
                           : t.insert(Object.assign({ user_id: uid }, maj))).select('updated_at');
      if(e.data && e.data.length){ rawVu = raw; ligneVue = e.data[0].updated_at; return; }
      if(e.error && e.error.code !== '23505') return;
    }
  } catch(e){ console.warn('[PIPSILY] synchro :', e && e.message); }
  finally { busy = false; }
}

// auth : ce que rend authGate()
function start(auth){
  const id = auth && auth.session && auth.session.user && auth.session.user.id;
  db = w.PIPSILY_AUTH && w.PIPSILY_AUTH.supabase;
  if(!db || !id || id === 'err' || uid) return;
  try {
    // Autre compte sur le même appareil : chacun garde ses listes, rien ne passe de l'un à l'autre
    const mir = json(MIR), cles = [P, F, MIR];
    if(mir && mir.u && mir.u !== id){
      const a = json('pf_sync_' + id) || [];
      try { localStorage.setItem('pf_sync_' + mir.u, JSON.stringify(cles.map(ls))); } catch(e){}
      cles.forEach((k, i) => { if(a[i]) localStorage.setItem(k, a[i]); else localStorage.removeItem(k); });
      localStorage.removeItem('pf_sync_' + id);
      w.dispatchEvent(new Event('pf-sync'));
    }
  } catch(e){ return; }
  uid = id;
  sync();
  // Un changement part dans les 5 s (au plus un envoi toutes les 30 s pendant une lecture) ;
  // sans changement, on regarde toutes les 2 min si un autre appareil a écrit.
  setInterval(() => {
    const t = Date.now() - last;
    if((t > 30000 && brut() !== rawVu) || (t > 120000 && !document.hidden)) sync();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if(!document.hidden || brut() !== rawVu) sync(); });
}

// Favoris de la liste qui désignent cet item : même clé, ou même type et même numéro. Les deux
// interfaces ne rangent pas une chaîne pareil (clé avec ou sans numéro, plusieurs qualités).
function favs(list, item, key){
  const ids = it => !it ? [] : [it.stream_id, it.series_id, it.id].concat(
    (it.variants || []).map(v => v.stream_id), (it._variants || []).map(v => v.item && v.item.id)).filter(Boolean).map(String);
  const type = key.split('||')[0], mine = ids(item);
  return list.filter(f => {
    const k = cle(f), p = k.split('||');
    return k === key || (p[0] === type && (mine.includes(p[1]) || (type === 'live' && ids(f.item).some(i => mine.includes(i)))));
  });
}

w.PF_SYNC = { start, favs, now: sync };
})(window);
