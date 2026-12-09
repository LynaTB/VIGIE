// =====================================================================
// VIGIE - Mise à jour automatique de appels.js
// Lancé chaque matin par GitHub Actions (.github/workflows/maj-vigie.yml).
// Node 20, sans dépendance.
//
// Principe :
//  - les appels saisis à la main (sans "auto") sont conservés tels quels,
//    sauf s'ils sont clos ;
//  - les appels "auto" sont recalculés chaque jour à partir des sources ;
//  - si une source ne répond pas, ses appels de la veille sont conservés.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { collecterAnnuaire } from './collecte_annuaire.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FICHIER = path.join(ROOT, 'appels.js');
const JOURNAL = path.join(ROOT, 'JOURNAL.md');

// ---------------------------------------------------------------------
// RÉGLAGES (modifiables)
// ---------------------------------------------------------------------
const SOURCES = {
  anr: [
    'https://anr.fr/fr/appels/',
    'https://anr.fr/fr/france-2030/appels/',
  ],
  paris8: [
    'https://www.univ-paris8.fr/-veille-aap-',
    'https://www.univ-paris8.fr/-veille-aap-?debut_articles=10',
    'https://www.univ-paris8.fr/-veille-aap-?debut_articles=20',
    'https://univ-paris8.fr/spip.php?page=backend',
  ],
  inca: [
    'https://www.cancer.fr/professionnels-de-la-recherche/appels-a-projets-et-a-candidatures/nos-appels-a-projets',
    'https://www.cancer.fr/professionnels-de-la-recherche/appels-a-projets-et-a-candidatures/nos-appels-a-projets?page=1',
    'https://www.cancer.fr/professionnels-de-la-recherche/appels-a-projets-et-a-candidatures/nos-appels-a-projets?page=2',
  ],
};
const MAX_PAGES_ANR = 70;           // nombre maximum de fiches ANR lues par jour
const PAUSE_MS = 400;               // pause entre deux pages (politesse)

// Appels à écarter (titre) : appels internes à Paris 8, etc.
const EXCLURE = [
  /paris\s*8/i, /\bp8\b/i, /doctorant\.?e?s?\b.*\buniversit/i,
  /aide (?:à|a) la cr[ée]ation/i, /manifestations? scientifiques?/i,
  /missions? longues?/i, /\bBQR\b/i, /appel interne/i,
  /march[ée]s? public/i, /prestation/i,
  /appel (?:à|a) projets? doctorant/i, /commission (?:de la )?recherche/i, /\bUP ?8\b/i,
  /[ée]cole doctorale/i, /\bUFR\b/i, /de l'universit[ée]\b(?! de)/i, /aide (?:à|a) la recherche/i,
];

// Mots-clés -> disciplines des laboratoires de Nanterre
const MOTS_AXES = {
  sante: ['sante', 'maladie', 'medic', 'soin', 'cancer', 'alzheimer', 'vaccin', 'epidem', 'psych', 'bien-etre', 'hopital', 'clinique', 'antimicrob', 'pathogen', 'douleur'],
  ineg:  ['inegal', 'discrimin', 'inclusion', 'genre', 'egalite', 'pauvrete', 'precarite', 'handicap', 'violence', 'vulnerab', 'stereotyp', 'solidarit'],
  educ:  ['education', 'enseignement', 'ecole', 'pedagog', 'jeunesse', 'enfance', 'eleve', 'apprentissage'],
  droit: ['droit', 'justice', 'democrat', 'citoyen', 'politique publique', 'politiques publiques', 'gouvernance', 'defense', 'securite', 'juridique'],
  env:   ['environnement', 'climat', 'ecolog', 'biodiversite', 'energie', ' eau', 'durable', 'agricult', 'alimentation', 'decarbon', 'ocean', 'foret'],
  esp:   ['migration', 'migrant', 'territoire', 'ville', 'urbain', 'crise', 'risque', 'geograph', 'mobilit', 'frontiere'],
  idees: ['philosoph', 'histoire', 'epistem', 'savoirs', 'religion', 'idees', 'humanites'],
  lang:  ['langue', 'langage', 'linguist', 'traduction', 'communication', 'litter', 'edition', 'livre'],
  num:   ['numerique', 'intelligence artificielle', ' ia ', 'donnees', 'digital', 'cyber', 'algorithm', 'calcul'],
  patri: ['patrimoine', ' art ', ' arts ', 'artist', 'creation', 'musee', 'archeolog', 'architecture', 'cinema', 'musique', 'theatre', 'design'],
  cult:  ['culture', 'culturel', 'litter', 'livre', 'industries creatives', 'oeuvre'],
  tech:  ['technolog', 'ingenier', 'materiau', 'physique', 'chimie', 'nanotech', 'quantique', 'robot', 'spatial', 'diagnostic'],
};
const TOUTES_DISCIPLINES = /toutes (?:les )?disciplines|tous les champs (?:scientifiques|disciplinaires)|toutes les communaut[ée]s scientifiques|ouvert à tous les champs/i;

// ---------------------------------------------------------------------
// OUTILS
// ---------------------------------------------------------------------
const MOIS = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
export const sansAccents = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const pad = n => String(n).padStart(2, '0');
export const fmt = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
export const parseFR = s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || ''); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };
const aujourdhui = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const pause = ms => new Promise(r => setTimeout(r, ms));
const sansTirets = s => (s || '').replace(/[—–]/g, '-');

export function decoder(html) {
  return (html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&rsquo;|&#8217;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»')
    .replace(/&eacute;/g, 'é').replace(/&egrave;/g, 'è').replace(/&agrave;/g, 'à').replace(/&ccedil;/g, 'ç')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

// "12 janvier 2027", "1er février 2027", "31decembre 2026"
export function dateTexte(s) {
  const t = sansAccents(s).toLowerCase();
  const m = /(\d{1,2})(?:er)?\s*(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s*(\d{4})/.exec(t);
  if (m) return new Date(+m[3], MOIS[m[2]] - 1, +m[1]);
  const n = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  if (n) return new Date(+n[3], +n[2] - 1, +n[1]);
  return null;
}

export function classer(texte) {
  if (TOUTES_DISCIPLINES.test(texte)) return ['*'];
  const t = ' ' + sansAccents(texte).toLowerCase().replace(/[’']/g, ' ') + ' ';
  const axes = Object.entries(MOTS_AXES).filter(([, mots]) => mots.some(m => t.includes(m))).map(([k]) => k);
  return axes.length ? axes.slice(0, 4) : ['*'];
}

export function domaineDe(axes, portee) {
  const has = k => axes.includes(k);
  if (axes.includes('*')) return portee === 'Nationale' ? 'Général' : 'International';
  if (has('sante')) return 'Santé';
  if (has('patri') || has('cult') || has('lang')) return 'Culture';
  if (has('tech') || has('env') || has('num')) return 'Sciences';
  if (portee !== 'Nationale') return 'International';
  return 'SHS';
}

export function porteeDe(texte) {
  const t = sansAccents(texte).toLowerCase();
  if (/transnational|partenariat europeen|horizon europe|\berc\b|europe creative|era4|erasmus|europeen/.test(t)) return 'Européenne';
  if (/international|bilateral|franco-|fulbright|daad/.test(t)) return 'Internationale';
  return 'Nationale';
}

const mots = s => new Set(sansAccents(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !['appel', 'projets', 'projet', 'date', 'limite', 'pour', 'dans', 'avec', 'call'].includes(w)));
export function similaires(a, b) {
  const A = mots(a), B = mots(b);
  if (!A.size || !B.size) return false;
  let inter = 0; A.forEach(w => { if (B.has(w)) inter++; });
  return inter / Math.min(A.size, B.size) >= 0.6;
}

async function lire(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Vigie-DRED-UPN/1.0 (veille des appels a projets, universite Paris Nanterre)', 'Accept-Language': 'fr' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} sur ${url}`);
  return await r.text();
}

// ---------------------------------------------------------------------
// SOURCE 1 : ANR (fiches officielles)
// ---------------------------------------------------------------------
export function analyserFicheANR(html, url, auj = aujourdhui()) {
  const texte = decoder(html);
  const titreBrut = (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || (/<meta property="og:title" content="([^"]+)"/i.exec(html) || [])[1] || '';
  const titre = sansTirets(decoder(titreBrut)).replace(/^pr[ée]-annonce\s*:\s*/i, '').trim();
  if (!titre) return { rejet: 'titre introuvable' };
  if (/\b(Clos|Sélectionné|Selectionne|Closed|Selected)\s*[–-]\s*\d{4}/i.test(texte.slice(0, 400))) return { rejet: 'clos' };

  const ouverture = (/Ouverture\s*:\s*(\d{2}\/\d{2}\/\d{4})/i.exec(texte) || [])[1] || null;
  const libelles = [];
  const re = /(Limite de d[ée]p[ôo]t[^:\n]{0,80}|Fermeture|Cl[ôo]ture[^:\n]{0,60}|Date limite[^:\n]{0,60})\s*:\s*(\d{2}\/\d{2}\/\d{4})/gi;
  let m; while ((m = re.exec(texte))) libelles.push({ lib: sansAccents(m[1]).toLowerCase(), date: m[2] });
  // pré-annonces : "date limite de soumission des pré-propositions est fixée au 21 janvier 2027"
  const pre = /(?:pr[ée]-propositions?|lettres? d.intention)[^.\n]{0,60}?(?:fix[ée]e? au|avant le|jusqu.au|au)\s*(\d{1,2}(?:er)?\s*\w+\s*\d{4})/i.exec(texte);
  if (pre) { const d = dateTexte(pre[1]); if (d) libelles.push({ lib: 'pre-propositions', date: fmt(d) }); }

  const aufil = /au fil de l.eau|en continu/i.test(texte) && !libelles.length;
  let deadline = null, note = '';
  const etape1 = libelles.find(l => /pre-proposition|lettre|intention|etape 1|enregistrement/.test(l.lib));
  const complet = libelles.find(l => /complet|detaill/.test(l.lib));
  if (etape1) {
    const d1 = parseFR(etape1.date);
    if (d1 < auj) return { rejet: '1re étape close (réservé aux présélectionnés)' };
    deadline = etape1.date;
    if (complet) note = ` Pré-propositions avant le ${etape1.date}, dossier complet le ${complet.date}.`;
  } else if (libelles.length) {
    const futures = libelles.map(l => parseFR(l.date)).filter(d => d && d >= auj).sort((a, b) => a - b);
    if (!futures.length) return { rejet: 'date passée' };
    deadline = fmt(futures[0]);
  } else if (aufil) {
    deadline = "Au fil de l'eau";
  } else return { rejet: 'aucune date limite lisible' };

  const contexte = titre + ' ' + texte.slice(0, 3000);
  const portee = porteeDe(contexte);
  const axes = classer(contexte);
  const estPreannonce = /pr[ée]-annonce/i.test(texte.slice(0, 400));
  return {
    appel: {
      financeur: 'ANR', titre: titre.slice(0, 220),
      description: sansTirets(`Appel ${portee === 'Nationale' ? 'national' : portee === 'Européenne' ? 'européen' : 'international'} de l'ANR${estPreannonce ? ' (pré-annonce)' : ''}.${note} Conditions détaillées sur la page officielle.`).trim(),
      domaine: domaineDe(axes, portee), axes, portee,
      ...(ouverture ? { ouverture } : {}), deadline, budget: 'Non précisé',
      tags: [], source_url: url, auto: true, source: 'anr',
    },
  };
}

async function collecterANR(journal) {
  const liens = new Set();
  for (const page of SOURCES.anr) {
    try {
      const html = await lire(page);
      for (const m of html.matchAll(/href="((?:https:\/\/anr\.fr)?\/fr\/(?:detail\/call|france-2030\/france2030\/call)\/[^"?#]+\/?)"/g)) {
        liens.add(m[1].startsWith('http') ? m[1] : 'https://anr.fr' + m[1]);
      }
    } catch (e) { journal.erreurs.push(`ANR liste : ${e.message}`); }
    await pause(PAUSE_MS);
  }
  if (!liens.size) throw new Error('aucune fiche ANR trouvée dans les listes');
  const appels = [];
  for (const url of [...liens].slice(0, MAX_PAGES_ANR)) {
    try {
      const r = analyserFicheANR(await lire(url), url);
      if (r.appel) appels.push(r.appel); else journal.ecartes.push(`ANR ${url.split('/').slice(-2, -1)[0]} : ${r.rejet}`);
    } catch (e) { journal.erreurs.push(`ANR fiche : ${e.message}`); }
    await pause(PAUSE_MS);
  }
  return appels;
}

// ---------------------------------------------------------------------
// SOURCE 2 : veille des appels de l'université Paris 8
// ---------------------------------------------------------------------
// Financeurs reconnus dans un titre sans séparateur « Financeur - Titre »
const FINANCEURS_CONNUS = [
  'France Alzheimer', 'Fondation Alzheimer', 'Fondation Médéric Alzheimer', 'Vaincre Alzheimer',
  'ERC', 'Horizon Europe', 'Europe Créative', 'MSCA', 'COST', 'Fondation APICIL', 'Solimut',
  "Fondation de l'Avenir", 'Ville de Paris', 'Région Île-de-France', 'Campus France', 'ArTeC',
  'Institut des Amériques', 'quai Branly', 'INJEP', 'IReSP', 'DREES', 'DARES', 'CNSA', 'CNAF',
  'Fondation de France', 'Fondation Maladies Rares', 'Fondation ARC', 'Ligue contre le cancer', 'INCa',
  'GIP Mission de recherche Droit et Justice', 'IERDJ', 'Institut Universitaire de France', 'IUF',
  'FMSH', 'Villa Médicis', 'Villa Albertine', 'Fulbright', 'DAAD', 'Fondation Thiers', 'INHA',
];
let connusAnnuaire = null;
function financeurConnu(titre) {
  if (connusAnnuaire === null) {
    connusAnnuaire = [];
    try {
      const h = fs.readFileSync('index.html', 'utf8');
      const F = JSON.parse(h.match(/const FINANCEURS = (\[[\s\S]*?\n\]);/)[1]);
      for (const f of F) { const nom = f.name.split(/\s[-(]|-(?=[A-ZÉ])/)[0].trim(); if (nom.length >= 8) connusAnnuaire.push(nom); }
    } catch {}
  }
  const t = ' ' + titre.toLowerCase() + ' ';
  const sans = x => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const nom of [...FINANCEURS_CONNUS, ...connusAnnuaire]) {
    const n = sans(nom.toLowerCase());
    const re = new RegExp('(^|[^a-z0-9])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)');
    if (re.test(sans(t))) return nom;
  }
  return '';
}

export function analyserListeParis8(html, auj = aujourdhui()) {
  const vus = new Map();
  const ajouter = (lien, titreBrut) => {
    const titre = sansTirets(decoder(titreBrut)).replace(/\s+/g, ' ').trim();
    if (!/date\s*limite/i.test(titre)) return;
    let url = lien.trim();
    if (url.startsWith('+')) url = 'https://www.univ-paris8.fr/' + url;
    else if (url.startsWith('/')) url = 'https://www.univ-paris8.fr' + url;
    if (!/^https?:\/\//.test(url)) return;
    url = url.replace(/^http:/, 'https:');
    vus.set(titre, url);
  };
  for (const m of html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) ajouter(m[1], m[2]);
  for (const m of html.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?<\/item>/gi)) ajouter(m[2], m[1].replace(/<!\[CDATA\[|\]\]>/g, ''));

  const appels = [], ecartes = [];
  for (const [titre, url] of vus) {
    if (EXCLURE.some(r => r.test(titre))) { ecartes.push(`Paris 8 « ${titre.slice(0, 60)} » : exclu (interne ou hors champ)`); continue; }
    const partie = titre.split(/date\s*limite/i)[1] || '';
    const d = dateTexte(partie);
    if (!d) { ecartes.push(`Paris 8 « ${titre.slice(0, 60)} » : date illisible`); continue; }
    if (d < auj) continue;
    let propre = titre.split(/[.\-–]?\s*date\s*limite/i)[0].replace(/[\s\-–.:]+$/, '').trim();
    // Les appels de l'université Paris 8 elle-même ne sont pas repris (demande de la VP, 03/12/2026) :
    // les titres internes sont écartés par EXCLURE, et un financeur « Paris 8 » est toujours écarté.
    let financeur = '';
    const morceaux = propre.split(/\s+-\s+/);
    if (morceaux.length > 1 && morceaux[0].length <= 45) { financeur = morceaux[0].trim(); propre = morceaux.slice(1).join(' - ').trim(); }
    if (!financeur) financeur = financeurConnu(propre);
    if (/paris\s*8|\bUP ?8\b/i.test(financeur)) { ecartes.push(`Paris 8 « ${titre.slice(0, 60)} » : appel interne`); continue; }
    if (!financeur) financeur = 'Financeur à préciser';
    const portee = porteeDe(titre);
    const axes = classer(titre);
    appels.push({
      financeur, funder_url: url, titre: propre.slice(0, 220),
      description: "Appel repéré automatiquement. Vérifier l'éligibilité et les conditions sur la page de l'appel.",
      domaine: domaineDe(axes, portee), axes, portee, deadline: fmt(d), budget: 'Non précisé',
      tags: [], source_url: url, auto: true, source: 'paris8',
    });
  }
  return { appels, ecartes };
}

async function collecterParis8(journal) {
  const appels = []; let ok = 0;
  for (const page of SOURCES.paris8) {
    try {
      const r = analyserListeParis8(await lire(page));
      ok++; appels.push(...r.appels); journal.ecartes.push(...r.ecartes);
    } catch (e) { journal.erreurs.push(`Paris 8 : ${e.message}`); }
    await pause(PAUSE_MS);
  }
  if (!ok) throw new Error('aucune page Paris 8 lisible');
  const uniques = [];
  for (const a of appels) if (!uniques.some(u => u.source_url === a.source_url)) uniques.push(a);
  return uniques;
}


// ---------------------------------------------------------------------
// SOURCE 3 : Institut national du cancer (INCa)
// ---------------------------------------------------------------------
const INCA_BASE = 'https://www.cancer.fr/professionnels-de-la-recherche/appels-a-projets-et-a-candidatures/nos-appels-a-projets/';
export function analyserListeINCa(html, auj = aujourdhui()) {
  const appels = [], ecartes = [];
  const re = /href="((?:https:\/\/www\.cancer\.fr)?\/professionnels-de-la-recherche\/appels-a-projets-et-a-candidatures\/nos-appels-a-projets\/([a-z0-9][a-z0-9-]*))\/?(?:[?#][^"]*)?"[^>]*>([\s\S]*?)<\/a>/gi;
  const liens = []; let m;
  while ((m = re.exec(html))) liens.push({ slug: m[2].toLowerCase(), pos: m.index, fin: re.lastIndex, texte: sansTirets(decoder(m[3])).trim() });
  const slugs = [...new Set(liens.map(l => l.slug))];
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i];
    const debut = liens.find(l => l.slug === slug).pos;
    const suivant = liens.find(l => l.pos > debut && l.slug !== slug && slugs.indexOf(l.slug) > i);
    // le bloc commence un peu avant le lien (titre h2 placé juste avant) et va jusqu'à l'appel suivant
    const precedents = i ? liens.filter(l => l.slug === slugs[i - 1] && l.pos < debut) : [];
    const finPrecedent = precedents.length ? Math.max(...precedents.map(l => l.fin)) : 0;
    const bloc = html.slice(Math.max(finPrecedent, debut - 600), suivant ? suivant.pos : debut + 4000);
    const texte = decoder(bloc);
    let titre = liens.filter(l => l.slug === slug && /\s/.test(l.texte) && l.texte.length >= 10).map(l => l.texte).sort((a, b) => b.length - a.length)[0] || '';
    if (!titre) titre = sansTirets(decoder((/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i.exec(bloc) || [])[1] || '')).trim();
    if (!titre) { ecartes.push(`INCa ${slug} : titre introuvable`); continue; }
    const enCours = /\bEn cours\b/i.test(texte);
    if (!enCours && /\bClos\b|\br[ée]sultats\b/i.test(texte)) { ecartes.push(`INCa ${slug} : clos`); continue; }
    const lim = /Date limite[^:\n]{0,40}:\s*([^\n]{0,60})/i.exec(texte);
    const d = lim ? dateTexte(lim[1]) : null;
    if (!d) { ecartes.push(`INCa ${slug} : aucune date limite lisible`); continue; }
    if (d < auj) { ecartes.push(`INCa ${slug} : date passée`); continue; }
    const axes = classer(titre + ' ' + texte.slice(0, 1500));
    const axesSante = axes.includes('*') ? ['sante'] : (axes.includes('sante') ? axes : ['sante', ...axes].slice(0, 4));
    appels.push({
      financeur: 'INCa (Institut national du cancer)', funder_url: INCA_BASE.slice(0, -1),
      titre: titre.slice(0, 220),
      description: 'Appel de l\'Institut national du cancer, repéré automatiquement. Vérifier l\'éligibilité et les conditions sur la page de l\'appel.',
      domaine: 'Santé', axes: axesSante, portee: porteeDe(titre), deadline: fmt(d), budget: 'Non précisé',
      tags: ['cancer', 'oncologie', 'cancérologie'], source_url: INCA_BASE + slug, auto: true, source: 'inca',
    });
  }
  return { appels, ecartes, liens: slugs.length };
}

async function collecterINCa(journal) {
  const appels = []; let liens = 0;
  for (const page of SOURCES.inca) {
    try {
      const r = analyserListeINCa(await lire(page));
      liens += r.liens; appels.push(...r.appels); journal.ecartes.push(...r.ecartes);
    } catch (e) { journal.erreurs.push(`INCa : ${e.message}`); }
    await pause(PAUSE_MS);
  }
  if (!liens) throw new Error('aucun appel INCa trouvé dans les listes');
  // page lue mais aucun appel compris : on considère la source en panne (appels de la veille conservés)
  if (!appels.length && journal.ecartes.some(e => /^INCa .*(aucune date limite lisible|titre introuvable)/.test(e))) throw new Error('structure de la page INCa non reconnue');
  const uniques = [];
  for (const a of appels) if (!uniques.some(u => u.source_url === a.source_url)) uniques.push(a);
  return uniques;
}

// ---------------------------------------------------------------------
// FUSION
// ---------------------------------------------------------------------
export function fusionner(existants, collectes, sourcesEnPanne, auj = aujourdhui()) {
  const ouvert = a => {
    if (a.deadline === "Au fil de l'eau") return true;
    // appel sans date lisible : gardé 4 mois au plus après son repérage
    if (a.deadline === 'Date à préciser') { const aj = a.ajoute && parseFR(a.ajoute); return !aj || (auj - aj) / 864e5 <= 120; }
    const d = parseFR(a.deadline); return d && d >= auj;
  };
  const manuels = existants.filter(a => !a.auto);
  const retires = manuels.filter(a => !ouvert(a));
  const gardes = manuels.filter(ouvert);
  const anciensAuto = existants.filter(a => a.auto);
  const finaux = [...gardes];
  // sources en panne : on garde leurs appels de la veille
  for (const a of anciensAuto) if (sourcesEnPanne.includes(a.source) && ouvert(a)) finaux.push(a);
  const ajoutes = [];
  // sources officielles d'abord (ANR, INCa), puis Paris 8
  const rang = a => (a.source === 'paris8' ? 2 : a.source === 'annuaire' ? 1 : 0);
  const ordre = [...collectes].sort((a, b) => rang(a) - rang(b));
  for (const a of ordre) {
    if (!ouvert(a)) continue;
    const memeTitre = f => f.titre.trim().toLowerCase() === a.titre.trim().toLowerCase() || similaires(f.titre, a.titre);
    // une page de financeur peut porter plusieurs appels : pour la source « annuaire », même lien ne veut pas dire même appel
    if (finaux.some(f => memeTitre(f) || (f.source_url === a.source_url && a.source !== 'annuaire'))) continue;
    const avant = anciensAuto.find(o => o.source_url === a.source_url && (a.source !== 'annuaire' || o.titre === a.titre));
    a.ajoute = avant && avant.ajoute ? avant.ajoute : fmt(auj);
    if (!avant) ajoutes.push(a);
    finaux.push(a);
  }
  const disparus = anciensAuto.filter(o => !sourcesEnPanne.includes(o.source) && !finaux.some(f => f.source_url === o.source_url && (o.source !== 'annuaire' || f.titre === o.titre)));
  const cle = a => (a.deadline === "Au fil de l'eau" || a.deadline === 'Date à préciser' ? Infinity : parseFR(a.deadline).getTime());
  finaux.sort((a, b) => cle(a) - cle(b));
  return { finaux, ajoutes, retires, disparus };
}

function ecrire(appels, maj) {
  const ancien = fs.readFileSync(FICHIER, 'utf8');
  const entete = ancien.slice(0, ancien.indexOf('window.VIGIE_MAJ'));
  const ordreChamps = ['financeur', 'funder_url', 'titre', 'description', 'domaine', 'axes', 'portee', 'ouverture', 'deadline', 'budget', 'tags', 'source_url', 'ajoute', 'auto', 'source'];
  const propre = a => { const o = {}; for (const k of ordreChamps) if (a[k] !== undefined && a[k] !== null) o[k] = a[k]; return o; };
  const corps = appels.map(a => '  ' + JSON.stringify(propre(a))).join(',\n');
  fs.writeFileSync(FICHIER, `${entete}window.VIGIE_MAJ = "${maj}";\nwindow.VIGIE_APPELS = [\n${corps}\n];\n`);
}

// ---------------------------------------------------------------------
// PROGRAMME PRINCIPAL
// ---------------------------------------------------------------------
export async function main() {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(FICHIER, 'utf8'), sandbox);
  const existants = sandbox.window.VIGIE_APPELS || [];
  const journal = { erreurs: [], ecartes: [] };
  const collectes = [], enPanne = [];
  let infoAnnuaire = '';
  const annuaire = async (j) => {
    const r = await collecterAnnuaire(aujourdhui(), { classer, domaineDe, porteeDe }, { fichierIndex: path.join(ROOT, 'index.html'), rapportFichier: path.join(ROOT, 'RAPPORT_ANNUAIRE.md') });
    if (r.lus < r.total * 0.3) throw new Error(`seulement ${r.lus} pages financeurs lisibles sur ${r.total}`);
    infoAnnuaire = `pages financeurs lues : ${r.lus}/${r.total}`;
    // financeur dont la page n'a pas pu être lue aujourd'hui : on garde ses appels de la veille
    const garde = existants.filter(a => a.auto && a.source === 'annuaire' && r.echecs.has(a.financeur));
    return [...r.appels, ...garde];
  };
  for (const [nom, fn] of [['anr', collecterANR], ['inca', collecterINCa], ['annuaire', annuaire], ['paris8', collecterParis8]]) {
    try { const r = await fn(journal); collectes.push(...r); console.log(`${nom} : ${r.length} appels ouverts lus`); }
    catch (e) { enPanne.push(nom); journal.erreurs.push(`${nom} indisponible : ${e.message}`); console.log(`${nom} : EN PANNE (${e.message})`); }
  }
  const { finaux, ajoutes, retires, disparus } = fusionner(existants, collectes, enPanne);
  const maj = fmt(aujourdhui());
  ecrire(finaux, maj);

  const ligne = [
    `- ${maj} : ${finaux.length} appels en ligne`,
    `+${ajoutes.length} ajoutés automatiquement${ajoutes.length ? ' (' + ajoutes.slice(0, 8).map(a => `« ${a.titre.slice(0, 50)} »`).join(', ') + (ajoutes.length > 8 ? ` et ${ajoutes.length - 8} autres` : '') + ')' : ''}`,
    `-${retires.length + disparus.length} retirés`,
    enPanne.length ? `sources en panne : ${enPanne.join(', ')} (appels de la veille conservés)` : 'toutes les sources ont répondu',
    ...(infoAnnuaire ? [infoAnnuaire] : []),
  ].join(', ') + '.';
  const details = journal.erreurs.length ? `\n  - Erreurs : ${journal.erreurs.slice(0, 5).join(' | ')}` : '';
  fs.appendFileSync(JOURNAL, `${ligne}${details}\n`);
  console.log(ligne);
  if (journal.ecartes.length) console.log('Écartés :\n  ' + journal.ecartes.slice(0, 40).join('\n  '));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(e); process.exit(1); });
}
