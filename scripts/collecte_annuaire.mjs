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
const EN_PARALLELE = 8;            // financeurs lus en même temps
const BUDGET_MS = 13 * 60 * 1000;  // durée maximale de la lecture des financeurs (au-delà : appels de la veille conservés)
const DETAILS_PAR_FINANCEUR = 8;   // liens suivis par financeur quand la page ne donne pas de date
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
  let long = 0;
  const ajoute = (i, j, m, a) => {
    const d = new Date(+a, +m - 1, +j);
    if (d.getMonth() === +m - 1 && d.getDate() === +j) out.push({ pos: i, fin: i + long, date: d });
  };
  let m;
  const r1 = new RegExp(`\\b(\\d{1,2})(?:er|st|nd|rd|th)?\\.?\\s*(${NOMS_MOIS})\\.?,?\\s*(20\\d{2})\\b`, 'g');
  while ((m = r1.exec(t))) (long = m[0].length, ajoute(m.index, m[1], MOIS[m[2]], m[3]));
  const r2 = new RegExp(`\\b(${NOMS_MOIS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(20\\d{2})\\b`, 'g');
  while ((m = r2.exec(t))) (long = m[0].length, ajoute(m.index, m[2], MOIS[m[1]], m[3]));
  const r3 = /\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b/g;
  while ((m = r3.exec(t))) (long = m[0].length, ajoute(m.index, m[1], m[2], m[3]));
  const r4 = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = r4.exec(t))) (long = m[0].length, ajoute(m.index, m[3], m[2], m[1]));
  return out.sort((a, b) => a.pos - b.pos);
}

// Mots qui annoncent une date limite (juste avant la date)
// Mots qui annoncent une date limite, à coup sûr
const MOTS_LIMITE_FORTS = /(date(?:s)? limite|date(?:s)? de (?:d[ée]p[ôo]t|remise|r[ée]ception|soumission)|\b(?:inquiry|proposals?|applications?|submissions?|letters? of (?:inquiry|intent)|loi|nominations?)\s+due\b|\bdue\s*(?:on|by|:)|limite de (?:d[ée]p[ôo]t|soumission|candidature|r[ée]ception|l.appel)|deadline|closing date|apply by|applications? due|due date|due by|fin de l.appel|candidatures? (?:avant|jusqu|ouvertes jusqu)|ouvert(?:e|s)? jusqu|d[ée]p[ôo]t des (?:dossiers|candidatures|projets|propositions)[^.\n]{0,25}(?:avant|jusqu|le)|retour des dossiers|envoi des dossiers|cl[ôo]ture (?:de l.appel|des (?:candidatures|inscriptions|d[ée]p[ôo]ts|soumissions))|date de cl[ôo]ture)/i;
// Mots qui annoncent une date limite seulement dans un contexte de candidature (« jusqu'au », « avant le »...)
const MOTS_LIMITE_FAIBLES = /(cl[ôo]ture|cl[ôo]t le|jusqu.?(?:au|à)|avant le|au plus tard|closes? on|close[sd]?|[ée]ch[ée]ance|fermeture|date de fin|soumission des)/i;
const CONTEXTE_CANDIDATURE = /(candidat|d[ée]p[ôo]t|d[ée]pos|soumi|inscri|dossier|postul|appel|apply|applica|submi|proposal|propositions?|projets?|bourses?|prix|grants?|fellowship)/i;
export const MOTS_LIMITE = new RegExp(MOTS_LIMITE_FORTS.source + '|' + MOTS_LIMITE_FAIBLES.source, 'i');
// Mots qui annoncent une date qui n'est PAS une date limite
const MOTS_AUTRE_DATE = /(publi[ée] le|mis[e]? [àa] jour|post[ée] le|updated|published|posted|r[ée]sultats? (?:le|annonc)|jury|remise des prix|c[ée]r[ée]monie|colloque|journ[ée]e d.[ée]tudes?|journ[ée]e de cl[ôo]ture|s[ée]minaire|webinaire|r[ée]union d.information|d[ée]but du projet|ouverture le|ouverture :|opening|exposition)/i;

// Titres qui ne sont jamais des appels à financement (communications, emplois, résultats, appels clos...)
const JAMAIS_UN_APPEL = /(r[ée]sultats?|laur[ée]at|s[ée]lectionn[ée]s|dossier de presse|communiqu[ée] de presse|appels? [àa] (?:communications?|contributions?|articles?|textes|papiers)|call for (?:papers|abstracts|contributions)|\bcfp\b|offres? d.emploi|\bjobs?\b|\bpositions?\b|\bpostes?\b|recrutement|vacanc|scientific assistant|\bscientist\b|doctoral (?:candidate|researcher)|research (?:fellow|associate|assistant)\b|postdoctoral associate|[\[(]\s*(?:appel )?ferm[ée]|\bclos\b|cl[ôo]tur[ée]|archives?|retour sur|bilan)/i;
// Titres d'événements : acceptés seulement si l'adresse est celle d'un appel (ex. aide à l'organisation d'un colloque)
const EVENEMENT = /(\bcolloques?\b|\bconf[ée]rences?\b|journ[ée]es? d.[ée]tudes?|journ[ée]e de cl[ôo]ture|s[ée]minaires?|soutenances?|webinaires?|\bexpositions?\b|informations pratiques|session d.information|r[ée]union d.information|billets|calendar|calendrier|agenda|philanthropie en action)/i;
const PAS_UN_APPEL = new RegExp(JAMAIS_UN_APPEL.source + '|' + EVENEMENT.source, 'i');
// Rubrique d'une carte qui n'est pas un financement
const RUBRIQUE_EXCLUE = /(appels? [àa] (?:communications?|contributions?|articles?|textes)|call for (?:papers|abstracts)|offres? d.emploi|emplois?\b|[ée]v[ée]nements?|colloques?|expositions?|agenda)/i;
// Lien d'appel dans l'adresse : un titre d'événement y reste acceptable (ex. aide à l'organisation d'un colloque)
const URL_APPEL = /(appel|call|aap|apr\b|financement|funding|bourse|prix|grant|award|fellowship|subvention|soutien)/i;
// Titres vagues, remplacés par le titre de la page ou complétés par le nom du financeur
const TITRE_INUTILE = /^(comment |d[ée]poser|candidater|informations?\b|actualit[ée]s? du|bienvenue|accueil|home\b|t[ée]l[ée]charger|download|document|r[èe]glement|cahier des charges|pdf\b|appel en cours|collaborer|recherche et innovation$)/i;
const TITRE_GENERIQUE = /^(appels? [àa] (?:candidatures?|projets?)|appels? en cours)\s*(?:20\d\d)?\s*$/i;
const TITRE_VAGUE = new RegExp(TITRE_INUTILE.source + '|' + TITRE_GENERIQUE.source, 'i');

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
    // lien qui entoure un titre (carte cliquable) : le texte utile est celui du titre
    const titreInterne = [...texte.matchAll(/⟦H(\d+)⟧/g)].pop();
    const texteLien = titreInterne ? (titres[+titreInterne[1]].texte || '') : texte.replace(/⟦\/?[HL]\d*⟧/g, ' ').replace(/\s+/g, ' ').trim();
    liens.push({ href, texte: texteLien, titre: titreInterne ? +titreInterne[1] : null });
    return ` ⟦L${liens.length - 1}⟧ ${texte} ⟦/L⟧ `;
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
  const toutes = trouverDates(texte);
  const out = [];
  for (const [k, d] of toutes.entries()) {
    if (d.date < auj || d.date > max) continue;
    const debut = Math.max(0, d.pos - 140, k ? toutes[k - 1].pos + 6 : 0); // pas de date entre le mot-clé et cette date
    const avant = texte.slice(debut, d.pos);
    const forts = [...avant.matchAll(new RegExp(MOTS_LIMITE_FORTS.source, 'gi'))].pop();
    const faibles = [...avant.matchAll(new RegExp(MOTS_LIMITE_FAIBLES.source, 'gi'))].pop();
    let mot = forts;
    if (!mot && faibles) {
      // mot faible : il faut un contexte de candidature juste avant (« dépôt des dossiers jusqu'au »)
      const contexte = texte.slice(Math.max(0, debut + faibles.index - 120), debut + faibles.index + faibles[0].length);
      if (CONTEXTE_CANDIDATURE.test(contexte)) mot = faibles;
    }
    // période « du 7 juin 2026 au 15 janvier 2027 » annoncée comme un appel : la date de fin est la date limite
    if (!mot && k && /^\s*(?:au|-|à|to|until)\s*$/i.test(texte.slice(toutes[k - 1].fin, d.pos))
        && /\b(?:du|from|p[ée]riode)\s*:?\s*$/i.test(texte.slice(Math.max(0, toutes[k - 1].pos - 25), toutes[k - 1].pos))
        && /(appel|aap|\bami\b|candidature|d[ée]p[ôo]t|call|funding|grant|bourse|prix)/i.test(texte.slice(Math.max(0, toutes[k - 1].pos - 140), toutes[k - 1].pos))) { out.push(d); continue; }
    if (!mot) continue;
    const apres = avant.slice(mot.index + mot[0].length);
    if (apres.length > 110) continue;
    if (MOTS_AUTRE_DATE.test(apres)) continue;
    if (/⟦H\d+⟧/.test(apres)) continue;
    out.push(d);
  }
  return out;
}

const motsUtiles = t => sansAccents(t).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
export function nettoyerTitre(t) {
  return (t || '').replace(/⟦\/?[HL]\d*⟧/g, ' ').replace(/^\s*(?:article\s+)?image\s+/i, '').replace(/^\s*\d{1,2}\/\d{1,2}\/20\d{2}\s*[-:]?\s*/, '').replace(/\s+/g, ' ').trim();
}
function titreValable(t) {
  t = nettoyerTitre(t);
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
  const titrePage = (h1 && titreValable(h1.texte) && !TITRE_VAGUE.test(h1.texte) && nettoyerTitre(h1.texte)) || nettoyerTitre(propre((/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html) || [])[1] || ''));
  // position de début et de fin de chaque lien dans le texte
  const pos = [];
  for (const m of texte.matchAll(/⟦L(\d+)⟧|⟦\/L⟧/g)) {
    if (m[1] !== undefined) pos[+m[1]] = { debut: m.index, fin: Infinity };
    else { const ouvert = pos.findLastIndex(p => p && p.fin === Infinity); if (ouvert >= 0) pos[ouvert].fin = m.index; }
  }
  const lienAutour = p => { for (let i = pos.length - 1; i >= 0; i--) if (pos[i] && pos[i].debut < p && pos[i].fin > p && liens[i].href) return i; return -1; };
  const dates = datesLimites(texte, auj);
  for (const d of dates) {
    const avant = texte.slice(0, d.pos);
    let titre = '', lien = null, rubrique = '';
    // 1. la date est dans une carte cliquable : le lien et le titre de la carte
    const autour = lienAutour(d.pos);
    if (autour >= 0) {
      rubrique = texte.slice(pos[autour].debut, d.pos).split(/⟦H\d+⟧/)[0];
      const L = liens[autour];
      lien = L.href;
      if (L.titre !== null && titreValable(titres[L.titre].texte)) titre = titres[L.titre].texte;
      else if (titreValable(L.texte)) titre = L.texte;
    }
    // 2. sinon, le dernier titre (h2-h4) avant la date, et le lien qui l'entoure ou qui le suit
    if (!titre) {
      let posTitre = -1;
      for (const x of [...avant.matchAll(/⟦H(\d+)⟧/g)].reverse()) {
        const T = titres[+x[1]];
        if (d.pos - x.index > 2500) break;
        if (T.niveau >= 2 && titreValable(T.texte)) { titre = T.texte; posTitre = x.index; const a = lienAutour(x.index); lien = a >= 0 ? liens[a].href : T.href; rubrique = texte.slice(Math.max(0, x.index - 120), x.index).split(/⟦H\d+⟧|\n/).pop(); break; }
      }
      // un lien « appel / bourse / prix » entre ce titre et la date est plus précis
      for (const x of [...avant.matchAll(/⟦L(\d+)⟧/g)].reverse()) {
        if (d.pos - x.index > 900 || x.index < posTitre) break;
        const L = liens[+x[1]];
        if (!L.href) continue;
        if (titreValable(L.texte) && MOTS_APPEL.test(L.texte)) { titre = L.texte; lien = L.href; break; }
        if (!lien) lien = L.href;
      }
      // lien « en savoir plus » juste après la date, avant l'appel suivant
      if (!lien) {
        const suite = texte.slice(d.pos, d.pos + 400).split(/⟦H\d+⟧/)[0];
        const x = /⟦L(\d+)⟧/.exec(suite);
        if (x && liens[+x[1]].href) lien = liens[+x[1]].href;
      }
    }
    // 3. page d'un seul appel : le titre de la page
    if ((!titre || TITRE_VAGUE.test(nettoyerTitre(titre))) && titrePage && dates.length <= 2) { titre = titrePage; lien = url; }
    titre = nettoyerTitre(titre);
    if (!titre) continue;
    if (JAMAIS_UN_APPEL.test(titre)) continue;
    if (EVENEMENT.test(titre) && !URL_APPEL.test(lien || '')) continue;
    if (RUBRIQUE_EXCLUE.test(nettoyerTitre(rubrique))) continue;
    if (/\bfellowship|bourse|grant\b/i.test(titre) === false && /\b(position|poste|job)\b/i.test(titre)) continue;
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
    const annees = (nettoyerTitre(L.texte).match(/\b20\d{2}\b/g) || []).map(Number);
    if (annees.length && anneeOk(annees[0]) && !PAS_UN_APPEL.test(L.texte) && !TITRE_INUTILE.test(nettoyerTitre(L.texte))
        && !sansDate.some(x => x.href === L.href)) sansDate.push(L);
  }
  // indices pour le rapport : dates à venir trouvées sur la page mais non retenues
  const indices = trouverDates(texte).filter(x => x.date >= auj).slice(0, 3)
    .map(x => nettoyerTitre(texte.slice(Math.max(0, x.pos - 70), x.pos + 20).replace(/⟦\/?[HL]\d*⟧/g, ' ')).replace(/\s+/g, ' '));
  return { appels: [...parTitre.values()], aSuivre, pdfs, sansDate, titrePage, indices };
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
    const r = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    // laisse le temps au contrôle anti-robot et au JavaScript de la page
    await page.waitForTimeout(2500);
    let html = await page.content();
    if (/just a moment|checking your browser|v[ée]rification.*navigateur|cf-chl|challenge-platform/i.test(html)) { await page.waitForTimeout(6000); html = await page.content(); }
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
export async function lirePage(url, { navigateur = true } = {}) {
  const p = await lireHttp(url);
  if (p.pdf || !navigateur) return p;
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
let finBudget = Infinity;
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
      if (Date.now() > finBudget) break;
      const q = await lecteur(L.href, { navigateur: false });
      suivis++;
      if (!q.html) continue;
      const s = analyserPage(q.html, q.finale || L.href, auj);
      for (const a of s.appels) {
        // sur une page de détail, le titre de la page (ou du lien suivi) est le meilleur titre
        const unique = s.appels.length === 1;
        let titre = unique ? (s.titrePage || nettoyerTitre(L.texte) || a.titre) : a.titre;
        if (JAMAIS_UN_APPEL.test(titre) || (EVENEMENT.test(titre) && !URL_APPEL.test(L.href))) continue;
        appels.push({ ...a, titre, url: unique ? (q.finale || L.href) : a.url, page: L.href });
      }
    }
  }
  // documents PDF (appel, règlement) : souvent les seuls à donner la date limite
  let pdfLus = 0;
  if (appels.length < 2) {
    for (const L of r.pdfs.slice(0, PDF_PAR_FINANCEUR)) {
      if (Date.now() > finBudget) break;
      const q = await lecteur(L.href, { navigateur: false });
      if (!q.pdf) continue;
      const texte = textePdf(q.pdf);
      if (!texte) continue;
      pdfLus++;
      const d = datesLimites(texte, auj)[0];
      if (!d) continue;
      const premiereLigne = texte.split('\n').map(x => x.trim()).find(x => titreValable(x) && MOTS_APPEL.test(x)) || '';
      const lienTexte = nettoyerTitre(L.texte);
      let titre = titreValable(lienTexte) && !TITRE_VAGUE.test(lienTexte) && !PAS_UN_APPEL.test(lienTexte) ? lienTexte : premiereLigne;
      titre = nettoyerTitre(titre.replace(/\(?\bpdf\b[^)]*\)?/ig, ''));
      if (titre && !PAS_UN_APPEL.test(titre)) appels.push({ titre: titre.slice(0, 220), url: L.href, deadline: d.date, page: L.href });
    }
  }
  // appels récents repérés sans date limite lisible
  const sansDate = [];
  for (const L of r.sansDate) {
    if (sansDate.length >= SANS_DATE_PAR_FINANCEUR) break;
    let titre = nettoyerTitre(L.texte);
    if (appels.some(a => a.url === L.href || sansAccents(a.titre).toLowerCase() === sansAccents(titre).toLowerCase())) continue;
    // une date dans le texte du lien (« 20/12/2026 - Candidatures ouvertes - ... ») sert de date limite
    let deadline = null;
    const dl = trouverDates(L.texte).map(x => x.date).find(x => x >= auj);
    if (dl && /candidatures? ouvertes?|ouvert|deadline|date limite|jusqu/i.test(L.texte)) {
      deadline = dl;
      titre = titre.replace(/^(?:bourses?\s+)?candidatures? ouvertes?\s*-\s*/i, '');
    }
    sansDate.push({ titre: titre.slice(0, 220), url: L.href, deadline });
  }
  // même date limite sur 3 pages différentes ou plus : c'est un bandeau du site, pas une date d'appel
  const parDate = new Map();
  for (const a of appels.filter(x => x.page)) { const k = fmt(a.deadline); if (!parDate.has(k)) parDate.set(k, new Set()); parDate.get(k).add(a.page); }
  appels = appels.filter(a => !a.page || parDate.get(fmt(a.deadline)).size < 3);
  appels.push(...sansDate);
  const vus = new Set();
  appels = appels.filter(a => { const k = sansAccents(a.titre).toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; })
    .sort((a, b) => (a.deadline ? a.deadline.getTime() : Infinity) - (b.deadline ? b.deadline.getTime() : Infinity)).slice(0, MAX_APPELS_PAR_FINANCEUR);
  rapport.appels = appels.map(({ page, ...a }) => a);
  if (!appels.length) rapport.indices = r.indices;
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
  const debut = Date.now();
  finBudget = debut + BUDGET_MS;
  const rapports = await enParallele(financeurs, EN_PARALLELE, f => Date.now() > finBudget
    ? Promise.resolve({ nom: f.name, url: f.url, statut: 'non lue (temps écoulé, appels de la veille conservés)', appels: [], echec: true })
    : collecterFinanceur(f, auj, lecteur).catch(e => ({ nom: f.name, url: f.url, statut: `erreur (${e.message})`, appels: [], echec: true })));
  const appels = [];
  const DOMAINES = ['SHS', 'Santé', 'Sciences', 'International', 'Culture', 'Général'];
  for (const [i, r] of rapports.entries()) {
    const f = financeurs[i];
    for (const a of r.appels) {
      // Vigie n'accepte que des liens https : on passe http en https (le contrôle mensuel des liens vérifiera)
      const url = (a.url || f.url || '').replace(/^http:\/\//, 'https://');
      if (!/^https:\/\//.test(url)) continue;
      // titre trop vague (« Appel à projets 2027 ») : on ajoute le nom du financeur
      let titre = sansTirets(a.titre);
      if (motsUtiles(titre).filter(w => !/^(appel|appels|projets?|candidatures?|20\d\d|aap|call|for|proposals?|les|des|aux)$/.test(w)).length < 2) titre = `${f.name} - ${titre}`;
      const contexte = `${titre} ${f.name} ${f.note || ''}`;
      const portee = outils.porteeDe(contexte);
      const axes = outils.classer(contexte);
      appels.push({
        financeur: f.name, funder_url: f.url.replace(/^http:\/\//, 'https://'),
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
  finBudget = Infinity;
  const duree = Math.round((Date.now() - debut) / 60000);
  if (rapportFichier) ecrireRapport(rapportFichier, rapports, auj, duree);
  return { appels, echecs, rapports, lus: rapports.length - echecs.size, total: rapports.length };
}

function ecrireRapport(fichier, rapports, auj, duree = 0) {
  const lignes = [
    '# Rapport de lecture des pages financeurs',
    '',
    `Mis à jour automatiquement le ${fmt(auj)} par la mise à jour du matin (lecture en ${duree} min environ).`,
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
  lignes.push(vides.length ? vides.map(r => `- ${r.nom}${r.note ? ` (${r.note})` : ''} - ${r.url}` + (r.indices && r.indices.length ? '\n' + r.indices.map(i => `  - indice : « ${sansTirets(i)} »`).join('\n') : '')).join('\n') : '- aucune');
  fs.writeFileSync(fichier, lignes.join('\n') + '\n');
}
