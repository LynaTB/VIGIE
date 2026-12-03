// Vérification des liens de Vigie (annuaire des financeurs + appels).
// Lance : node scripts/verifier_liens.mjs  ->  écrit LIENS.md
// Aucune dépendance (Node 20).
import fs from 'node:fs';
import vm from 'node:vm';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const DELAI_MS = 25000;
const EN_PARALLELE = 6;
const MOTS_404 = /(404|page introuvable|page non trouv|n'existe plus|n’existe plus|not found|page not found|seite nicht gefunden|pagina non trovata|contenu introuvable|aucun résultat)/i;

function lireFinanceurs() {
  const html = fs.readFileSync('index.html', 'utf8');
  const m = html.match(/const FINANCEURS = (\[[\s\S]*?\n\]);/);
  return JSON.parse(m[1]).map(f => ({ type: 'Financeur', nom: f.name, url: f.url }));
}
function lireAppels() {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync('appels.js', 'utf8'), ctx);
  const out = [];
  for (const a of ctx.window.VIGIE_APPELS || []) {
    out.push({ type: 'Appel', nom: a.titre, url: a.source_url });
    if (a.funder_url && a.funder_url !== a.source_url) out.push({ type: 'Appel (site financeur)', nom: a.titre, url: a.funder_url });
  }
  return out;
}

// Liens proposés mais pas encore publiés (fichier optionnel : nom<TAB>url par ligne)
function lireCandidats() {
  if (!fs.existsSync('liens_a_tester.txt')) return [];
  return fs.readFileSync('liens_a_tester.txt', 'utf8').split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => { const [nom, url] = l.split('\t'); return { type: 'Nouveau lien proposé', nom, url }; })
    .filter(l => l.url);
}

const chemin = u => { try { const x = new URL(u); return (x.pathname.replace(/\/+$/, '') || '/') ; } catch { return ''; } };
const hote = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

async function tester(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), DELAI_MS);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' } });
    let texte = '';
    try { texte = (await r.text()).slice(0, 300000); } catch {}
    const titre = (texte.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const h1 = (texte.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 90);
    return { statut: r.status, finale: r.url, titre, h1 };
  } catch (e) {
    return { statut: 0, finale: '', titre: '', h1: '', erreur: e.name === 'AbortError' ? 'délai dépassé' : (e.cause?.code || e.message) };
  } finally { clearTimeout(t); }
}

function classer(lien, res) {
  const { statut, finale, titre, h1, erreur } = res;
  if (statut === 0) return ['ERREUR', `site injoignable (${erreur})`];
  if (statut === 404 || statut === 410) return ['ERREUR', `page supprimée (${statut})`];
  if (statut === 401 || statut === 403 || statut === 429) return ['A VERIFIER', `le site bloque les robots (${statut}), à ouvrir à la main`];
  if (statut >= 500) return ['ERREUR', `erreur du site (${statut})`];
  if (statut >= 400) return ['ERREUR', `erreur ${statut}`];
  if (MOTS_404.test(titre) || MOTS_404.test(h1)) return ['ERREUR', `page « introuvable » (titre : ${titre || h1})`];
  const avant = chemin(lien.url), apres = chemin(finale);
  if (finale && hote(finale) !== hote(lien.url)) return ['DEPLACE', `renvoie vers un autre site : ${finale}`];
  if (avant !== '/' && apres === '/') return ['DEPLACE', `renvoie vers la page d'accueil : ${finale}`];
  if (finale && avant !== apres) return ['DEPLACE', `nouvelle adresse : ${finale}`];
  return ['OK', titre || h1 || ''];
}

async function main() {
  const liens = [...lireFinanceurs(), ...lireAppels(), ...lireCandidats()];
  const resultats = new Array(liens.length);
  let i = 0;
  async function ouvrier() {
    while (i < liens.length) {
      const k = i++;
      const res = await tester(liens[k].url);
      resultats[k] = { ...liens[k], ...res, verdict: classer(liens[k], res) };
      await new Promise(r => setTimeout(r, 200));
    }
  }
  await Promise.all(Array.from({ length: EN_PARALLELE }, ouvrier));

  const ordre = ['ERREUR', 'DEPLACE', 'A VERIFIER', 'OK'];
  const libelle = { 'ERREUR': '❌ Pages mortes ou en erreur', 'DEPLACE': '↪️ Pages déplacées (redirection)', 'A VERIFIER': '🔍 À ouvrir à la main (site qui bloque les robots)', 'OK': '✅ Pages qui répondent' };
  const date = new Date().toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  const cpt = Object.fromEntries(ordre.map(o => [o, resultats.filter(r => r.verdict[0] === o).length]));
  let md = `# Vérification des liens de Vigie\n\nDernière vérification : ${date} - ${resultats.length} liens testés.\n\n`;
  md += ordre.map(o => `- ${libelle[o]} : ${cpt[o]}`).join('\n') + '\n\n';
  md += `Note : "OK" veut dire que la page répond. Cela ne garantit pas que son contenu soit à jour.\n`;
  const esc = s => String(s || '').replace(/\|/g, '/').replace(/\n/g, ' ');
  for (const o of ordre) {
    const l = resultats.filter(r => r.verdict[0] === o);
    if (!l.length) continue;
    md += `\n## ${libelle[o]} (${l.length})\n\n| Type | Nom | Lien | Détail |\n|---|---|---|---|\n`;
    for (const r of l) md += `| ${r.type} | ${esc(r.nom).slice(0, 80)} | ${r.url} | ${esc(r.verdict[1])} |\n`;
  }
  fs.writeFileSync('LIENS.md', md);
  console.log(ordre.map(o => `${o}: ${cpt[o]}`).join(' | '));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
export { classer, tester };
