# Vigie - Mise à jour automatique des appels

Vigie, l'outil de veille des appels à projets de la DRED (Université Paris Nanterre), se met à jour tout seul chaque matin grâce à GitHub Actions. Aucune connexion extérieure n'est nécessaire : tout se passe dans ce dépôt GitHub.

## Comment ça marche

Chaque matin vers 5h30 (heure de Paris), GitHub lance `scripts/maj_appels.mjs`. Le script :

1. lit les fiches d'appels de l'**ANR** (appels en cours et France 2030) et la **veille des appels de l'université Paris 8**, dont il ne garde que les appels de financeurs extérieurs : les appels propres à Paris 8 ne sont jamais repris ;
2. ne garde que les appels **encore ouverts à un nouveau dépôt**. Pour un appel en deux étapes, il retient la date de la 1re étape et écarte l'appel si cette étape est close ;
3. écarte les appels internes à d'autres établissements (liste `EXCLURE` en haut du script) ;
4. classe chaque appel dans les disciplines des laboratoires de Nanterre à partir de mots-clés ;
5. retire les appels dont la date est passée ;
6. met à jour `appels.js` et ajoute une ligne dans `JOURNAL.md`.

Ensuite, `verifier_appels.js` contrôle le fichier. **En cas d'erreur, rien n'est publié** et le site garde la version de la veille.

Si une source ne répond pas, ses appels de la veille sont conservés.

## Deux sortes d'appels

- **Appels vérifiés** : saisis à la main dans `appels.js`, sans le champ `"auto"`. Le script ne les modifie jamais, il les retire seulement une fois la date passée.
- **Appels ajoutés automatiquement** : ils portent `"auto": true` et affichent la mention **« À vérifier »** sur le site. Ils sont recalculés chaque jour.

Pour **valider** un appel automatique : dans `appels.js`, supprimer `"auto":true,` et `"source":"..."` de sa ligne, puis éventuellement corriger les disciplines ou la description. Il devient alors un appel vérifié.

## Ajouter un appel à la main

Dans `appels.js`, ajouter une ligne dans le tableau, sur le modèle des autres :

```
{"financeur":"Fondation de France","titre":"...","description":"...","domaine":"SHS","axes":["ineg","educ"],"portee":"Nationale","deadline":"24/02/2027","budget":"Non précisé","tags":["violences","enfance"],"source_url":"https://..."},
```

- `domaine` : `SHS`, `Santé`, `Sciences`, `International`, `Culture` ou `Général`.
- `portee` : `Nationale`, `Européenne` ou `Internationale`.
- `deadline` : `JJ/MM/AAAA`, ou `"Au fil de l'eau"`.
- `axes` (disciplines) : `cult` Cultures, `droit` Droits, justice, démocratie, citoyenneté, `env` Environnement, transition écologique, développement durable, `esp` Espaces, crises, migrations, `idees` Évolution des idées et des savoirs, `ineg` Inégalités, discriminations, inclusion, `lang` Langues, langages, communications, `num` Numérique, intelligence artificielle, `patri` Patrimoines, arts, créations, `sante` Santé et bien-être, `educ` Sciences de l'éducation, `tech` Sciences et technologies. `["*"]` seul = toutes disciplines.

Le contrôle du lendemain matin signalera toute erreur de format.

## Lancer une mise à jour tout de suite

Onglet **Actions** du dépôt > **Mise à jour Vigie** > **Run workflow**.

## En cas de problème

- **Rien ne se met à jour** : onglet **Actions**, ouvrir la dernière exécution et lire l'étape en rouge.
- **Erreur « Permission denied » à l'étape « Publier »** : Settings > Actions > General > Workflow permissions > cocher **Read and write permissions** > Save.
- **Une source est « EN PANNE » plusieurs jours de suite** : le site concerné a sans doute changé sa présentation. Les appels déjà présents restent affichés ; le script devra être adapté.
- **Un appel non pertinent apparaît** : ajouter un mot de son titre dans la liste `EXCLURE` en haut de `scripts/maj_appels.mjs`.
- **Une discipline est mal attribuée** : ajuster les mots-clés de `MOTS_AXES` dans le même fichier, ou valider l'appel à la main.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Le site Vigie |
| `appels.js` | La base des appels (modifiée chaque matin) |
| `scripts/maj_appels.mjs` | La collecte automatique |
| `verifier_appels.js` | Le contrôle avant publication |
| `.github/workflows/maj-vigie.yml` | Le déclenchement quotidien |
| `JOURNAL.md` | L'historique des mises à jour |
