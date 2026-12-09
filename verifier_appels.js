// Contrôle de appels.js avant publication.
// Usage : node verifier_appels.js   (code de sortie 1 si une erreur bloquante est trouvée)
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const file = path.join(__dirname, 'appels.js');
const src = fs.readFileSync(file, 'utf8');
const errors = [];
const warnings = [];

if (/[—–]/.test(src)) errors.push('Tiret long (cadratin ou demi-cadratin) trouvé : utiliser un tiret simple "-".');

const sandbox = { window: {} };
try { vm.runInNewContext(src, sandbox, { timeout: 2000 }); }
catch (e) { console.error('ERREUR : appels.js ne se charge pas : ' + e.message); process.exit(1); }

const maj = sandbox.window.VIGIE_MAJ;
const appels = sandbox.window.VIGIE_APPELS;
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const toDate = s => { const m = DATE.exec(s || ''); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };
const DOMAINES = ['SHS', 'Santé', 'Sciences', 'International', 'Culture', 'Général'];
const PORTEES = ['Nationale', 'Européenne', 'Internationale'];
const AXES = ['cult', 'droit', 'env', 'esp', 'idees', 'ineg', 'lang', 'num', 'patri', 'sante', 'educ', 'tech', '*'];
const today = new Date(); today.setHours(0, 0, 0, 0);

if (!toDate(maj)) errors.push('VIGIE_MAJ absent ou mal formé (attendu JJ/MM/AAAA).');
if (!Array.isArray(appels)) { errors.push('VIGIE_APPELS doit être un tableau.'); }
else {
  if (appels.length === 0) errors.push('Aucun appel dans la base.');
  const seen = new Set();
  appels.forEach((a, i) => {
    const id = `#${i + 1} (${(a.titre || '?').slice(0, 50)})`;
    for (const k of ['financeur', 'titre', 'description', 'domaine', 'axes', 'portee', 'deadline', 'source_url']) {
      if (a[k] === undefined || a[k] === '' || a[k] === null) errors.push(`${id} : champ "${k}" manquant.`);
    }
    if (a.domaine && !DOMAINES.includes(a.domaine)) errors.push(`${id} : domaine "${a.domaine}" invalide.`);
    if (a.portee && !PORTEES.includes(a.portee)) errors.push(`${id} : portee "${a.portee}" invalide.`);
    if (!Array.isArray(a.axes) || !a.axes.length || a.axes.some(x => !AXES.includes(x))) errors.push(`${id} : axes invalides (${JSON.stringify(a.axes)}).`);
    if (Array.isArray(a.axes) && a.axes.includes('*') && a.axes.length > 1) errors.push(`${id} : "*" doit être seul dans axes.`);
    if (a.deadline !== "Au fil de l'eau" && a.deadline !== 'Date à préciser') {
      const d = toDate(a.deadline);
      if (!d) errors.push(`${id} : deadline "${a.deadline}" invalide (JJ/MM/AAAA, "Au fil de l'eau" ou "Date à préciser").`);
      else if (d < today) warnings.push(`${id} : échéance passée (${a.deadline}), à retirer.`);
    }
    for (const k of ['ouverture', 'ajoute']) if (a[k] && !toDate(a[k])) errors.push(`${id} : ${k} "${a[k]}" invalide.`);
    if (a.auto !== undefined && typeof a.auto !== 'boolean') errors.push(`${id} : "auto" doit valoir true ou false.`);
    if (a.source !== undefined && !['anr', 'paris8', 'inca', 'annuaire'].includes(a.source)) errors.push(`${id} : source "${a.source}" inconnue.`);
    for (const k of ['source_url', 'funder_url']) if (a[k] && !/^https:\/\//.test(a[k])) errors.push(`${id} : ${k} doit commencer par https://`);
    if (a.description && a.description.length > 400) warnings.push(`${id} : description longue (${a.description.length} caractères).`);
    const key = (a.titre || '').toLowerCase().trim();
    if (seen.has(key)) errors.push(`${id} : doublon de titre.`);
    seen.add(key);
  });
}

warnings.forEach(w => console.log('ATTENTION : ' + w));
if (errors.length) { errors.forEach(e => console.error('ERREUR : ' + e)); console.error(`\n${errors.length} erreur(s) : ne pas publier.`); process.exit(1); }
console.log(`OK : ${appels.length} appels, base du ${maj}.`);
