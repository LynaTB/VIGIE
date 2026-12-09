// =====================================================================
// VIGIE - Collecte des appels sur les pages des financeurs de l'annuaire
// ---------------------------------------------------------------------
// Pour chaque financeur de l'annuaire (index.html, const FINANCEURS),
// le script lit la page indiquée, repère les appels qui ont une date
// limite à venir, et suit quelques liens « appel / bourse / prix... »
// quand la page d'accueil ne donne pas de date.
// Les appels trouvés sont marqués « À vérifier » dans Vigie.
// Un rapport par financeur est écrit dans RAPPORT_ANNUAIRE.md.
// =====================================================================
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

// ---------------------------------------------------------------------
// RÉGLAGES
// ---------------------------------------------------------------------
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const DELAI_MS = 20000;            // délai maximum par page
const EN_PARALLELE = 6;            // pages lues en même temps
const DETAILS_PAR_FINANCEUR = 4;   // liens suivis par financeur quand la page ne donne pas de date
const MAX_APPELS_PAR_FINANCEUR = 10;
const HORIZON_MOIS = 24;           // une date limite plus lointaine est ignorée
const PDF_PAR_FINANCEUR = 3;       // documents PDF (règlement, appel) lus par financeur
const SANS_DATE_PAR_FINANCEUR = 3; // appels signalés « date à préciser » par financeur
export const SANS_DATE = 'Date à préciser';
// Financeurs déjà lus par une source dédiée (ANR, INCa) : on ne les relit pas ici
const DEJA_COUVERTS = /(^|\.)anr\.fr$|(^|\.)cancer\.fr$/;

// ---------------------------------------------------------------------
// OUTILS TEXTE ET DATES
// ---------------------------------------------------------------------
const sansAccents = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const sansTirets = s => (s || '').replace(/[—–]/g, '-');
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const hote = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

const MOIS = {
  janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12,
  janv: 1, fevr: 2, fev: 2, avr: 4, juil: 7, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9,
};
const NOMS_MOIS = Object.keys(MOIS).sort((a, b) => b.length - a.length).join('|');
// renvoie toutes les dates d'un texte, avec leur position
export function trouverDates(texte) {
  const t = sansAccents(texte).toLowerCase();
  const out = [];
  const ajoute = (i, j, m, a) => {
    const d = new Date(+a, +m - 1, +j);
    if (d.getMonth() === +m - 1 && d.getDate() === +j) out.push({ pos: i, date: d });
  };
  let m;
  const r1 = new RegExp(`\\b(\\d{1,2})(?:er|st|nd|rd|th)?\\.?\\s*(${NOMS_MOIS})\\.?,?\\s*(20\\d{2})\\b`, 'g');
  while ((m = r1.exec(t))) ajoute(m.index, m[1], MOIS[m[2]], m[3]);
  const r2 = new RegExp(`\\b(${NOMS_MOIS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(20\\d{2})\\b`, 'g');
  while ((m = r2.exec(t))) ajoute(m.index, m[2], MOIS[m[1]], m[3]);
  const r3 = /\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b/g;
  while ((m = r3.exec(t))) ajoute(m.index, m[1], m[2], m[3]);
  const r4 = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = r4.exec(t))) ajoute(m.index, m[3], m[2], m[1]);
  return out.sort((a, b) => a.pos - b.pos);
}

// Mots qui annoncent une date limite (juste avant la date)
const MOTS_LIMITE = /(date(?:s)? limite|limite de (?:d[ée]p[ôo]t|soumission|candidature|r[ée]ception)|cl[ôo]ture|cl[ôo]t le|deadline|jusqu.?(?:au|à)|avant le|au plus tard|d[ée]p[ôo]t des (?:dossiers|candidatures|projets)|soumission des|closing date|closes? on|close[sd]?|apply by|applications? due|due date|due by|fin de l.appel|ouvert(?:e|s)? jusqu|candidatures? (?:avant|jusqu|ouvertes jusqu)|date de fin|fermeture|[ée]ch[ée]ance|retour des dossiers|envoi des dossiers|application deadline)/i;
// Mots qui annoncent une date qui n'est PAS une date limite
const MOTS_AUTRE_DATE = /(publi[ée] le|mis[e]? [àa] jour|post[ée] le|updated|published|posted|r[ée]sultats? (?:le|annonc)|jury|remise des prix|c[ée]r[ée]monie|colloque|journ[ée]e d.[ée]tudes?|s[ée]minaire|webinaire|conf[ée]rence|r[ée]union d.information|d[ée]but du projet|ouverture le|ouverture :|opening)/i;

// Mots d'un titre d'appel
const MOTS_APPEL = /(appels?\b|\baap\b|\bami\b|bourses?|\bprix\b|\bcalls?\b|fellowships?|grants?|candidatures?|concours|subventions?|r[ée]sidences?|financements?|soutien|\baides?\b|awards?|scholarships?|funding|troph[ée]es?|contrats? doctora|post-?doc|chaires?|programme|mobilit[ée]|s[ée]jours? de recherche|invitations?|laur[ée]ats?)/i;
// Textes de liens trop vagues pour servir de titre
const LIEN_VAGUE = /^(en savoir plus|lire la suite|voir (?:plus|l.appel|le d[ée]tail|tous?|toutes)|plus d.infos?|d[ée]couvrir|candidater|postuler|t[ée]l[ée]charger|ici|cliquez ici|acc[ée]der|consulter|read more|learn more|more|apply|details?|suite|>+|»|›|→|arrow_forward)\.?$/i;
// Liens à ne jamais suivre
const LIEN_EXCLU = /\.(jpe?g|png|gif|svg|webp|mp4|zip|docx?|xlsx?|pptx?)(\?|$)|^(mailto|tel|javascript):|facebook\.com|twitter\.com|x\.com\/|linkedin\.com|instagram\.com|youtube\.com|bsky\.app|mastodon/i;

export function decoder(html) {
  return (html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr|td|th|dt|dd|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&rsquo;|&#8217;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»')
    .replace(/&eacute;/g, 'é').replace(/&egrave;/g, 'è').replace(/&ecirc;/g, 'ê').replace(/&agrave;/g, 'à').replace(/&ccedil;/g, 'ç').replace(/&ocirc;/g, 'ô').replace(/&icirc;/g, 'î').replace(/&ucirc;/g, 'û')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
const propre = s => sansTirets(decoder(s)).replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------
// ANALYSE D'UNE PAGE
// ---------------------------------------------------------------------
// Transforme la page en texte en gardant la trace des liens et des titres :
// chaque lien devient ⟦Ln⟧ et chaque titre h1-h4 devient ⟦Hn⟧ dans le texte.
// Tableaux dont l'en-tête annonce une date limite : chaque date du tableau est une date limite
function marquerTableaux(html) {
  return html.replace(/<table\b[\s\S]*?<\/table>/gi, t => {
    const entete = decoder((/<thead\b[\s\S]*?<\/thead>/i.exec(t) || /<tr\b[\s\S]*?<\/tr>/i.exec(t) || [''])[0]);
    if (!MOTS_LIMITE.test(entete)) return t;
    return t.replace(/<td\b([^>]*)>/gi, '<td$1> date limite : ');
  });
}

function baliser(html, base) {
  let h = marquerTableaux(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(nav|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<header\b[^>]*role="banner"[\s\S]*?<\/header>/gi, ' ');
  const liens = [], titres = [];
  h = h.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, contenu) => {
    const t = propre(contenu.replace(/<a\b[^>]*>|<\/a>/gi, ' '));
    // les liens à l'intérieur d'un titre sont gardés
    const lien = /<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["']/i.exec(contenu);
    titres.push({ niveau: +n, texte: t, href: lien ? absolu(lien[1], base) : null });
    return `\n⟦H${titres.length - 1}⟧ ${t}\n`;
  });
  h = h.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, contenu) => {
    const m = /href\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const href = m ? absolu(m[1], base) : null;
    const texte = propre(contenu) || propre((/(?:title|aria-label)\s*=\s*["']([^"']+)["']/i.exec(attrs) || [])[1] || '');
    liens.push({ href, texte });
    return ` ⟦L${liens.length - 1}⟧ ${texte} `;
  });
  return { texte: decoder(h), liens, titres };
}
function absolu(href, base) {
  try {
    if (LIEN_EXCLU.test(href)) return null;
    const u = new URL(href.replace(/&amp;/g, '&'), base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    return u.href;
  } catch { return null; }
}

// Date limite « qualifiée » : précédée d'un mot comme « date limite », « jusqu'au », « deadline »...
export function datesLimites(texte, auj) {
  const max = new Date(auj); max.setMonth(max.getMonth() + HORIZON_MOIS);
  const out = [];
  for (const d of trouverDates(texte)) {
    if (d.date < auj || d.date > max) continue;
    const avant = texte.slice(Math.max(0, d.pos - 160), d.pos);
    // on regarde le dernier mot-clé avant la date : il doit annoncer une date limite
    const limite = [...avant.matchAll(new RegExp(MOTS_LIMITE.source, 'gi'))].pop();
    if (!limite) continue;
    const apres = avant.slice(limite.index + limite[0].length);
    if (MOTS_AUTRE_DATE.test(apres)) continue;
    // pas de saut vers un autre appel entre le mot-clé et la date
    if (/⟦H\d+⟧/.test(apres)) continue;
    out.push(d);
  }
  return out;
}

const motsUtiles = t => sansAccents(t).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
function titreValable(t) {
  if (!t || t.length < 12 || t.length > 260) return false;
  if (LIEN_VAGUE.test(t.trim())) return false;
  if (/^(accueil|home|menu|actualit[ée]s?|news|contact|recherche|search|agenda|[ée]v[ée]nements?|mentions l[ée]gales|plan du site)$/i.test(t.trim())) return false;
  return motsUtiles(t).length >= 2;
}

// Analyse une page : renvoie les appels { titre, url, deadline } qu'elle contient
export function analyserPage(html, url, auj) {
  const { texte, liens, titres } = baliser(html, url);
  const trouves = [];
  const h1 = titres.find(t => t.niveau === 1);
  const titrePage = (h1 && titreValable(h1.texte) && h1.texte) || propre((/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html) || [])[1] || '');
  for (const d of datesLimites(texte, auj)) {
    const avant = texte.slice(0, d.pos);
    // dernier titre (h2-h4) et dernier lien utile avant la date
    let titre = '', lien = null, posTitre = -1;
    const mt = [...avant.matchAll(/⟦H(\d+)⟧/g)].reverse();
    for (const x of mt) {
      const T = titres[+x[1]];
      if (d.pos - x.index > 2500) break;
      if (T.niveau >= 2 && titreValable(T.texte)) { titre = T.texte; lien = T.href; posTitre = x.index; break; }
    }
    const ml = [...avant.matchAll(/⟦L(\d+)⟧/g)].reverse();
    for (const x of ml) {
      if (d.pos - x.index > 900 || x.index < posTitre) break;
      const L = liens[+x[1]];
      if (!L.href) continue;
      if (!lien) lien = L.href;
      if (titreValable(L.texte) && MOTS_APPEL.test(L.texte) && (!titre || x.index > posTitre)) { titre = L.texte; lien = L.href; break; }
    }
    // lien « en savoir plus » juste après la date
    if (!lien) {
      const suite = texte.slice(d.pos, d.pos + 400);
      const x = /⟦L(\d+)⟧/.exec(suite);
      if (x && liens[+x[1]].href) lien = liens[+x[1]].href;
    }
    // page d'un seul appel : on prend le titre de la page
    if (!titre && titrePage) { titre = titrePage; lien = url; }
    if (!titre) continue;
    trouves.push({ titre: titre.slice(0, 220), url: lien || url, deadline: d.date });
  }
  // une seule date par appel : la plus proche
  const parTitre = new Map();
  for (const a of trouves) {
    const k = sansAccents(a.titre).toLowerCase();
    if (!parTitre.has(k) || a.deadline < parTitre.get(k).deadline) parTitre.set(k, a);
  }
  // liens « appel / bourse / prix » à suivre si besoin
  const hotePage = hote(url);
  const aSuivre = [], pdfs = [], sansDate = [];
  const anneeOk = annee => annee > auj.getFullYear() || (annee === auj.getFullYear() && auj.getMonth() <= 7);
  for (const L of liens) {
    if (!L.href || L.href === url) continue;
    const estPdf = /\.pdf(\?|$)/i.test(L.href);
    const appelPdf = estPdf && (MOTS_APPEL.test(L.texte) || /aap|appel|call|reglement|r%C3%A8glement|cahier|guidelines|candidature|bourse|prix/i.test(L.href));
    if (appelPdf && !pdfs.some(p => p.href === L.href)) { pdfs.push(L); continue; }
    if (estPdf || !titreValable(L.texte) || !MOTS_APPEL.test(L.texte)) continue;
    if (hote(L.href) === hotePage && !aSuivre.some(s => s.href === L.href)) aSuivre.push(L);
    // appel récent sans date sur la page : signalé « date à préciser »
    const annees = (L.texte.match(/\b20\d{2}\b/g) || []).map(Number);
    if (annees.length && annees.some(anneeOk) && !/r[ée]sultats?|laur[ée]ats?|\bclos\b|cl[ôo]tur[ée]|archives?|bilan|retour sur|s[ée]lectionn[ée]s/i.test(L.texte)
        && !sansDate.some(x => x.href === L.href)) sansDate.push(L);
  }
  return { appels: [...parTitre.values()], aSuivre, pdfs, sansDate, titrePage };
}

// ---------------------------------------------------------------------
// LECTURE DES PAGES
// ---------------------------------------------------------------------
async function lireHttp(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), DELAI_MS);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/pdf,*/*', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' } });
    const type = r.headers.get('content-type') || '';
    if (!r.ok) return { statut: r.status };
    if (/pdf/i.test(type) || /\.pdf(\?|$)/i.test(r.url || url)) return { statut: r.status, pdf: Buffer.from(await r.arrayBuffer()), finale: r.url };
    if (!/html|xml|text/i.test(type)) return { statut: r.status, html: '', autre: type };
    return { statut: r.status, html: (await r.text()).slice(0, 1500000), finale: r.url };
  } catch (e) {
    return { statut: 0, erreur: e.name === 'AbortError' ? 'délai dépassé' : (e.cause?.code || e.message) };
  } finally { clearTimeout(t); }
}

// Navigateur (Chromium via Playwright) : pour les sites qui bloquent les robots
// ou qui affichent leurs appels avec JavaScript. Utilisé seulement s'il est installé.
let navigateur = null, navigateurIndispo = false;
async function ouvrirNavigateur() {
  if (navigateur || navigateurIndispo) return navigateur;
  try {
    const { chromium } = await import('playwright');
    navigateur = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
  } catch { navigateurIndispo = true; }
  return navigateur;
}
export async function fermerNavigateur() { if (navigateur) { await navigateur.close().catch(() => {}); navigateur = null; } }
async function lireNavigateur(url) {
  const b = await ouvrirNavigateur();
  if (!b) return null;
  const ctx = await b.newContext({ userAgent: UA, locale: 'fr-FR', viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  try {
    const r = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // laisse le temps au contrôle anti-robot et au JavaScript de la page
    await page.waitForTimeout(4000);
    let html = await page.content();
    if (/just a moment|checking your browser|v[ée]rification.*navigateur|cf-chl|challenge-platform/i.test(html)) { await page.waitForTimeout(8000); html = await page.content(); }
    const statut = r ? r.status() : 0;
    if (statut >= 400 && !/<h[1-3]\b/i.test(html)) return { statut };
    return { statut: 200, html: html.slice(0, 1500000), finale: page.url(), navigateur: true };
  } catch (e) {
    return { statut: 0, erreur: e.message.split('\n')[0] };
  } finally { await ctx.close().catch(() => {}); }
}
// Page « vide » (contenu chargé par JavaScript) ou page anti-robot
const pageSuspecte = html => {
  const t = decoder(html || '');
  return t.length < 400 || /enable javascript|activer javascript|javascript is required|just a moment|checking your browser|access denied|cf-chl|captcha/i.test(t.slice(0, 3000));
};
export async function lirePage(url) {
  const p = await lireHttp(url);
  if (p.pdf) return p;
  const bloque = p.statut === 0 || [401, 403, 406, 429, 503].includes(p.statut);
  if (bloque || (p.html !== undefined && p.html !== '' && pageSuspecte(p.html))) {
    const q = await lireNavigateur(url);
    // on garde la version du navigateur seulement si elle apporte plus de contenu
    if (q && q.html && (!p.html || decoder(q.html).length > decoder(p.html).length + 50)) return q;
  }
  return p;
}

// Texte d'un PDF (outil pdftotext, installé par la mise à jour du matin)
export function textePdf(buffer) {
  try {
    const f = `/tmp/vigie_doc_${process.pid}_${Math.random().toString(36).slice(2)}.pdf`;
    fs.writeFileSync(f, buffer);
    try { return execFileSync('pdftotext', ['-layout', '-l', '8', f, '-'], { encoding: 'utf8', timeout: 20000, maxBuffer: 20 * 1024 * 1024 }); }
    finally { fs.rmSync(f, { force: true }); }
  } catch { return ''; }
}

async function enParallele(items, n, fn) {
  const res = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k], k); } }));
  return res;
}

export function lireAnnuaire(fichier = 'index.html') {
  const h = fs.readFileSync(fichier, 'utf8');
  return JSON.parse(h.match(/const FINANCEURS = (\[[\s\S]*?\n\]);/)[1]);
}

// ---------------------------------------------------------------------
// COLLECTE SUR UN FINANCEUR
// ---------------------------------------------------------------------
export async function collecterFinanceur(f, auj, lecteur = lirePage) {
  const rapport = { nom: f.name, url: f.url, statut: '', appels: [], note: '' };
  const p = await lecteur(f.url);
  if (p.pdf) { p.html = `<h1>${f.name}</h1><pre>${textePdf(p.pdf).replace(/</g, ' ')}</pre>`; }
  if (!p.html) {
    rapport.statut = p.statut === 0 ? `injoignable (${p.erreur})` : (p.statut === 401 || p.statut === 403 || p.statut === 429) ? `bloque les robots (${p.statut})` : p.autre ? `pas une page web (${p.autre.split(';')[0]})` : `erreur ${p.statut}`;
    rapport.echec = true;
    return rapport;
  }
  const base = p.finale || f.url;
  const r = analyserPage(p.html, base, auj);
  let appels = r.appels;
  // pas de date sur la page : on suit quelques liens « appel / bourse / prix »
  let suivis = 0;
  if (appels.length < 2) {
    for (const L of r.aSuivre.slice(0, DETAILS_PAR_FINANCEUR)) {
      const q = await lecteur(L.href);
      suivis++;
      if (!q.html) continue;
      const s = analyserPage(q.html, q.finale || L.href, auj);
      for (const a of s.appels) {
        // sur une page de détail, le titre de la page est le meilleur titre
        const titre = s.titrePage && s.appels.length === 1 ? s.titrePage : a.titre;
        appels.push({ ...a, titre, url: s.appels.length === 1 ? (q.finale || L.href) : a.url });
      }
    }
  }
  // documents PDF (appel, règlement) : souvent les seuls à donner la date limite
  let pdfLus = 0;
  if (appels.length < 2) {
    for (const L of r.pdfs.slice(0, PDF_PAR_FINANCEUR)) {
      const q = await lecteur(L.href);
      if (!q.pdf) continue;
      const texte = textePdf(q.pdf);
      if (!texte) continue;
      pdfLus++;
      const d = datesLimites(texte, auj)[0];
      if (!d) continue;
      const premiereLigne = texte.split('\n').map(x => x.trim()).find(x => titreValable(x) && MOTS_APPEL.test(x)) || '';
      const titre = titreValable(L.texte) && !/^(t[ée]l[ée]charger|pdf|document|r[èe]glement|cahier des charges)/i.test(L.texte) ? L.texte : premiereLigne;
      if (titre) appels.push({ titre: titre.replace(/\(?pdf[^)]*\)?/ig, '').trim().slice(0, 220), url: L.href, deadline: d.date });
    }
  }
  // appels récents repérés sans date limite lisible
  const sansDate = [];
  for (const L of r.sansDate) {
    if (sansDate.length >= SANS_DATE_PAR_FINANCEUR) break;
    if (appels.some(a => a.url === L.href || sansAccents(a.titre).toLowerCase() === sansAccents(L.texte).toLowerCase())) continue;
    sansDate.push({ titre: L.texte.slice(0, 220), url: L.href, deadline: null });
  }
  appels.push(...sansDate);
  const vus = new Set();
  appels = appels.filter(a => { const k = sansAccents(a.titre).toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; })
    .sort((a, b) => (a.deadline ? a.deadline.getTime() : Infinity) - (b.deadline ? b.deadline.getTime() : Infinity)).slice(0, MAX_APPELS_PAR_FINANCEUR);
  rapport.appels = appels;
  rapport.statut = 'lue';
  rapport.note = [suivis ? `${suivis} page(s) d'appel suivie(s)` : '', pdfLus ? `${pdfLus} PDF lu(s)` : '', p.navigateur ? 'lue avec le navigateur' : ''].filter(Boolean).join(', ');
  return rapport;
}

// ---------------------------------------------------------------------
// COLLECTE SUR TOUT L'ANNUAIRE
// ---------------------------------------------------------------------
// outils : { classer, domaineDe, porteeDe } fournis par maj_appels.mjs
export async function collecterAnnuaire(auj, outils, { fichierIndex = 'index.html', lecteur = lirePage, rapportFichier = 'RAPPORT_ANNUAIRE.md' } = {}) {
  const financeurs = lireAnnuaire(fichierIndex).filter(f => f.url && !DEJA_COUVERTS.test(hote(f.url)));
  const rapports = await enParallele(financeurs, EN_PARALLELE, f => collecterFinanceur(f, auj, lecteur).catch(e => ({ nom: f.name, url: f.url, statut: `erreur (${e.message})`, appels: [], echec: true })));
  const appels = [];
  const DOMAINES = ['SHS', 'Santé', 'Sciences', 'International', 'Culture', 'Général'];
  for (const [i, r] of rapports.entries()) {
    const f = financeurs[i];
    for (const a of r.appels) {
      let url = a.url;
      if (!/^https:\/\//.test(url)) url = /^https:\/\//.test(f.url) ? f.url : null;
      if (!url) continue;
      // titre trop vague (« Appel à projets 2027 ») : on ajoute le nom du financeur
      let titre = sansTirets(a.titre);
      if (motsUtiles(titre).filter(w => !/^(appel|appels|projets?|candidatures?|20\d\d|aap|call|for|proposals?|les|des|aux)$/.test(w)).length < 2) titre = `${f.name} - ${titre}`;
      const contexte = `${titre} ${f.name} ${f.note || ''}`;
      const portee = outils.porteeDe(contexte);
      const axes = outils.classer(contexte);
      appels.push({
        financeur: f.name, funder_url: /^https:\/\//.test(f.url) ? f.url : undefined,
        titre: titre.slice(0, 220),
        description: a.deadline ? 'Appel repéré automatiquement sur la page du financeur. Vérifier les conditions et la date limite sur la page de l\'appel.' : 'Appel récent repéré sur la page du financeur, sans date limite lisible : consulter la page de l\'appel pour connaître l\'échéance.',
        domaine: DOMAINES.includes(f.domaine) ? f.domaine : outils.domaineDe(axes, portee),
        axes, portee, deadline: a.deadline ? fmt(a.deadline) : SANS_DATE, budget: 'Non précisé',
        tags: [], source_url: url, auto: true, source: 'annuaire',
      });
    }
  }
  const echecs = new Set(rapports.filter(r => r.echec).map(r => r.nom));
  await fermerNavigateur();
  if (rapportFichier) ecrireRapport(rapportFichier, rapports, auj);
  return { appels, echecs, rapports, lus: rapports.length - echecs.size, total: rapports.length };
}

function ecrireRapport(fichier, rapports, auj) {
  const lignes = [
    '# Rapport de lecture des pages financeurs',
    '',
    `Mis à jour automatiquement le ${fmt(auj)} par la mise à jour du matin.`,
    '',
    `- Pages lues : ${rapports.filter(r => !r.echec).length} sur ${rapports.length}`,
    `- Financeurs avec au moins un appel repéré : ${rapports.filter(r => r.appels.length).length}`,
    `- Appels repérés : ${rapports.reduce((n, r) => n + r.appels.length, 0)}`,
    '',
    '## Pages illisibles (à consulter à la main)',
    '',
  ];
  const ko = rapports.filter(r => r.echec);
  lignes.push(ko.length ? ko.map(r => `- ${r.nom} : ${r.statut} - ${r.url}`).join('\n') : '- aucune');
  lignes.push('', '## Appels repérés', '');
  for (const r of rapports.filter(x => x.appels.length)) {
    lignes.push(`### ${r.nom}${r.note ? ` (${r.note})` : ''}`, ...r.appels.map(a => `- ${a.deadline ? fmt(a.deadline) : SANS_DATE} : ${sansTirets(a.titre)} - ${a.url}`), '');
  }
  lignes.push('## Pages lues sans appel daté', '');
  const vides = rapports.filter(r => !r.echec && !r.appels.length);
  lignes.push(vides.length ? vides.map(r => `- ${r.nom}${r.note ? ` (${r.note})` : ''} - ${r.url}`).join('\n') : '- aucune');
  fs.writeFileSync(fichier, lignes.join('\n') + '\n');
}
