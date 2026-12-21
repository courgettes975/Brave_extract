# Brave_extract

Extension Chromium (Manifest V3) qui détecte, analyse, filtre, sélectionne et télécharge les images de la page affichée, selon leurs **dimensions réelles** (taille intrinsèque du fichier, `naturalWidth` × `naturalHeight`), jamais selon leur taille d'affichage CSS.

Compatible Google Chrome, Microsoft Edge, Brave et les autres navigateurs Chromium récents (version 116 ou plus).

---

## 1. Description

Workflow type :

1. ouvrir une page Web ;
2. cliquer sur l'icône Brave_extract : la page est scannée automatiquement ;
3. cliquer sur **≥ 1920 × 1080** : les images plus petites disparaissent ;
4. cocher **Meilleure qualité uniquement** : seules les meilleures variantes restent ;
5. **Tout sélectionner**, puis **Télécharger la sélection**.

Onglet **Sons et vidéos** du popup : télécharger les fichiers audio/vidéo directs de la page, ou **enregistrer l'onglet** (YouTube et autres lecteurs en streaming) en vidéo + son ou en son seul.

Tout se passe localement dans le navigateur, sans serveur, sans télémétrie.

## 2. Fonctionnalités

**Détection (moteur multi-sources)**

| Source | Ce qui est analysé |
| --- | --- |
| DOM | `img` (`src`, `currentSrc`, `width`/`height`), `input type=image`, `video poster`, `object`/`embed` SVG, `link rel=preload as=image` (+ `imagesrcset`), `link rel=icon` |
| SRCSET | tous les candidats `srcset` (`640w`, `1280w`, `1x`, `2x`…) y compris les URL contenant des virgules |
| PICTURE | toutes les `source` (`srcset`, `type`, `media`), regroupées avec leur `img` |
| LAZY | `data-src`, `data-srcset`, `data-lazy-src`, `data-original`, `data-bg`, `data-zoom-image`… (liste complète dans `dom-scanner.ts`) ; en scan approfondi, détection générique des `data-*` (valeur validée) et des `img` contenus dans `<noscript>` |
| CSS | styles inline, styles calculés (`background-image`, `list-style-image`, `border-image-source`, `mask-image`, `content`), `::before`/`::after` (scan approfondi), règles des feuilles de style lisibles (y compris `@media`, `@import`, shadow DOM ouvert, `adoptedStyleSheets`), `image-set()` / `-webkit-image-set()`, plusieurs URL par propriété, échappements CSS |
| META | Open Graph (`og:image`, `:url`, `:secure_url`, `:width`, `:height`, `:type`), Twitter Cards, microdonnées `itemprop=image` |
| JSON-LD | `image`, `thumbnailUrl`, `contentUrl`, `logo`, `primaryImageOfPage`, `associatedMedia` : chaînes, tableaux, `ImageObject`, structures imbriquées (profondeur et volume bornés) |
| PERFORMANCE | Resource Timing (`performance.getEntriesByType('resource')`), avec taille du fichier quand le navigateur l'expose |
| NETWORK | facultatif : `chrome.webRequest` en lecture seule pendant un scan approfondi |
| DEVTOOLS | facultatif, expérimental : Chrome DevTools Protocol (`Page.getResourceTree`, `Network.responseReceived`) |
| INLINE SVG | SVG inline exporté en fichier `.svg` autonome (les `<symbol>` référencés par `<use>` sont intégrés) ; distinction SVG inline / symbole / sprite |
| DATA URL / BLOB | data URLs (taille bornée) ; blob URLs lues dans le contexte de la page quand c'est possible, puis copiées en data URL |
| CANVAS | facultatif : export PNG des canvas non contaminés, signalés comme images générées |

Les iframes accessibles sont analysées (frame principale, même origine, autre origine si l'accès étendu est accordé) ; la frame d'origine est indiquée pour chaque image.

**Analyse** : dimensions réelles (confirmées, déclarées, estimées ou inconnues, jamais confondues), ratio, orientation, mégapixels, format déterminé par plusieurs indices (contenu, en-têtes réseau, data URL, attribut `type`, métadonnées, puis extension), accessibilité, taille de fichier quand elle est connue sans requête supplémentaire. Comparaison par contenu facultative (SHA-256, format réel, GIF/WebP animé, transparence, hash perceptuel) dans les limites CORS.

**Dédoublonnage** : niveau 1 URL identique (fusion), niveau 2 URL normalisée, niveau 3 variantes CDN (`w`, `h`, `width`, `q`, `fm`, `dpr`, segments `w_640`, suffixes `-640x360`, `@2x`…) et candidats srcset du même élément, niveau 4 contenu identique (option). La normalisation sert uniquement à comparer : l'URL téléchargée est toujours celle fournie par le site.

**Meilleure qualité** : par groupe, la plus haute résolution **connue** et accessible ; jamais à partir d'estimations ; égalités signalées ; aucune URL reconstruite.

**Filtres** : boutons rapides Toutes, HD+ (1280×720), Full HD+ (1920×1080), Hauteur mini 720, Hauteur mini 1080 (et 8K UHD+ 7680×4320 dans la galerie) ; largeur et hauteur minimales (listes de valeurs et saisie libre, les deux conditions s'appliquent ensemble) ; formats ; orientation ; ratio (16:9, 4:3, 3:2, 1:1, 9:16, personnalisé, tolérance réglable) ; doublons, petites icônes, favicons, tracking probable, visibles, accessibles, dimensions connues, data URLs, SVG, GIF animés, transparentes ; recherche ; sources.

**Tri** : largeur, hauteur, résolution, nom (A-Z/Z-A), format, ratio, ordre de détection, source, URL, taille de fichier. Les valeurs inconnues sont toujours en fin de liste.

**Sélection** : une, plusieurs, toutes, filtrées, visibles sur la page, meilleure de chaque groupe, inversion, aucune ; compteurs permanents détectées / après filtre / sélectionnées.

**Téléchargement** : `chrome.downloads`, file d'attente persistante (concurrence réglable, 4 par défaut), progression, suspension, reprise, annulation, nouvelles tentatives, journal des erreurs ; modèle de nom `{index}_{originalName}_{width}x{height}.{extension}` et dossier `Images/{domain}/{date}` (variables : `{index} {domain} {pageTitle} {originalName} {width} {height} {format} {extension} {date} {time} {source}`) ; noms nettoyés (caractères interdits, noms réservés Windows, longueur, Unicode), collisions résolues.

**Export** : CSV (UTF-8 avec BOM, protection contre l'injection de formules), JSON, TXT ; toutes les images, les images filtrées ou la sélection.

**Sons et vidéos** (onglet du popup)

| Fonction | Détail |
| --- | --- |
| Détection | `video`/`audio` et leurs `source`, liens vers des fichiers média (`.mp3`, `.mp4`, `.webm`, `.m4a`, `.ogg`, `.wav`, `.flac`…), Open Graph (`og:video`, `og:audio`), Resource Timing, iframes accessibles. Durée et résolution affichées quand le lecteur les connaît. |
| Téléchargement direct | uniquement pour les **fichiers directs** (une URL = un fichier). Dossier `Brave_extract/medias/{domaine}/`. Seules les URL trouvées par le dernier scan de l'onglet sont acceptées. |
| Flux non téléchargeables | lecteurs MediaSource (`blob:`), playlists HLS (`.m3u8`) et DASH (`.mpd`) : listés mais marqués « à enregistrer » ; les segments (`videoplayback`, `.m4s`, `.ts`) ne sont jamais proposés (ce seraient des morceaux inutilisables). |
| Enregistrement de l'onglet | `chrome.tabCapture` dans un document hors écran. Modes **Vidéo + son** : fichier **AVI** (images Motion-JPEG à 15 images/s, largeur max 1280, son PCM 16 bits), et **Son seul** : fichier **WAV** (PCM 16 bits stéréo). Dossier `Brave_extract/medias/enregistrements/`. Les deux conteneurs sont écrits par l'extension elle-même (le navigateur ne sait pas produire d'AVI ni de MP3), sans bibliothèque externe. Le son de l'onglet reste audible pendant l'enregistrement. L'enregistrement continue si le popup est fermé ; le badge **REC** s'affiche sur l'onglet. |
| Garde-fous | un seul enregistrement à la fois ; arrêt automatique et sauvegarde à 10 minutes en vidéo (environ 0,5 Go) et 60 minutes en son seul (environ 0,7 Go) : le fichier est assemblé dans le navigateur avant écriture ; si l'onglet est fermé, ce qui a été capturé est sauvegardé ; un enregistrement orphelin après redémarrage du navigateur est signalé, jamais perdu en silence. |

**Interface** : popup rapide, galerie complète (grille ou liste, vignettes chargées progressivement, badges format/source/variante/dimensions inconnues, panneau de détails et de variantes, statistiques, limites rencontrées), page d'options, mode expert (sources, journal technique, export du diagnostic, comparaison par contenu), thèmes clair/sombre/système, menu contextuel, raccourcis configurables, interface en français (anglais inclus).

## 3. Captures

Captures réelles produites par le test de bout en bout (`docs/screenshots/`) :

| Galerie, filtre ≥ 1920 × 1080 + meilleure qualité | Scan approfondi |
| --- | --- |
| ![Galerie](docs/screenshots/gallery-fhd-best.png) | ![Scan approfondi](docs/screenshots/gallery-deep-scan.png) |

Popup ouvert sur une page interdite : ![Popup](docs/screenshots/popup-restricted-page.png)

## 4. Prérequis

- Node.js 22.2 ou plus (les scripts d'icônes et de ZIP utilisent `zlib.crc32` ; projet testé avec Node 26) et npm ;
- un navigateur Chromium 116 ou plus.

Dépendances (toutes en développement, aucune dans l'extension livrée) : TypeScript, esbuild (bundle), Vitest + jsdom (tests), ESLint + typescript-eslint (lint), @types/chrome, Playwright (tests de bout en bout, facultatif).

## 5. Installation des dépendances

```powershell
npm install
```

## 6. Compilation

```powershell
npm run icons
```

```powershell
npm run build
```

Le dossier installable est `dist/`. `npm run icons` (régénère les icônes) et `npm run test-images` (régénère les images de la page de test) ne sont utiles que si les fichiers ont été supprimés : ils sont déjà fournis. `npm run watch` recompile en continu.

## 7. Tests

```powershell
npm run check
```

Lance, dans l'ordre : vérification TypeScript stricte, ESLint, tests unitaires et d'intégration (Vitest), build, validation statique du manifest et du paquet.

```powershell
npm test
```

Tests unitaires et d'intégration seuls (141 tests). Les tests d'intégration exécutent le vrai moteur de scan sur `test-pages/index.html` dans jsdom (le décodage d'image y est simulé à partir des tailles réelles des fichiers de test).

```powershell
npm run test:e2e
```

Test de bout en bout (83 vérifications) : compile une variante de test, la charge dans le Chromium de Playwright, pilote la vraie galerie contre la page de test servie localement (scan rapide, scan approfondi, filtres, meilleure qualité, téléchargement en lot, export CSV, arrêt, invalidation du cache, page interdite, options, détection et téléchargement de médias, enregistrement réel audio et vidéo d'un onglet). Première fois : `npx playwright install chromium`.

Page de test pour un essai manuel :

```powershell
node scripts/serve-test-pages.mjs
```

puis ouvrir http://127.0.0.1:8080/ et cliquer sur l'icône de l'extension.

## 8. Installation dans Chrome (ou Brave)

1. `npm run build` ;
2. ouvrir `chrome://extensions` (`brave://extensions` dans Brave) ;
3. activer le **Mode développeur** ;
4. cliquer sur **Charger l'extension non empaquetée** ;
5. sélectionner le dossier `dist`.

## 9. Installation dans Edge

1. `npm run build` ;
2. ouvrir `edge://extensions` ;
3. activer **Mode développeur** (panneau de gauche) ;
4. **Charger l'extension décompressée** et choisir `dist`.

## 10. Utilisation rapide

1. Ouvrir une page Web, cliquer sur l'icône : un scan rapide démarre (désactivable dans les options).
2. Le popup affiche les compteurs, les préréglages de résolution et un aperçu.
3. **Meilleure qualité uniquement**, **Tout sélectionner**, **Télécharger la sélection**.
4. **Ouvrir la galerie complète** pour les filtres avancés, le tri, les détails et les variantes, l'export.

Raccourcis dans la galerie : `Ctrl+A` (quand la grille a le focus) sélectionne les images filtrées ; `Entrée` ouvre les détails de la carte active ; `Espace` sélectionne la carte active ; `Échap` ferme la fenêtre de détails, sinon arrête le scan en cours, sinon replie les panneaux. Les raccourcis globaux (scan rapide, scan approfondi, galerie) n'ont pas de touche imposée : les définir dans `chrome://extensions/shortcuts`.

**Sons et vidéos** : onglet « Sons et vidéos » du popup. **Rechercher les médias** liste les fichiers ; cocher puis **Télécharger la sélection**. Pour YouTube ou tout lecteur en streaming : choisir **Vidéo + son** ou **Son seul**, **Démarrer l'enregistrement**, lire la vidéo, puis **Arrêter et enregistrer** (la capture se fait en temps réel : elle dure aussi longtemps que la vidéo). Chrome n'autorise la capture d'un onglet qu'après un clic sur l'icône de l'extension dans cet onglet : ouvrir le popup depuis l'onglet à enregistrer.

Menu contextuel : Scanner les images de cette page, Télécharger cette image, Ouvrir la galerie, Rechercher la meilleure résolution (scanne puis ouvre les variantes de l'image cliquée).

## 11. Mode expert

Case **Mode expert** dans la galerie : filtre par source, journal technique (pourquoi une image a été détectée, ignorée, inaccessible ; limites CORS ; permissions manquantes), export du diagnostic (sans cookies, jetons ni paramètres sensibles ; page réduite à son origine), comparaison par contenu, état des modes réseau. Les options avancées (concurrence, tolérances, durée d'observation, défilement automatique, modes réseau) sont dans la page Options. Le mode expert n'est jamais nécessaire pour l'usage courant.

**Scan approfondi** : analyse complète du DOM et des `data-*`, pseudo-éléments, `<noscript>`, observation des changements (`MutationObserver`, durée et volume bornés, arrêt propre), nouvelles entrées Resource Timing, défilement automatique facultatif, second passage de détection, modes réseau si activés.

**Défilement automatique** (désactivé par défaut) : progressif, délai et distance réglables, durée et nombre d'étapes maximaux (protection contre le scroll infini), arrêt à la fin de la page ou sur demande, retour à la position initiale. Il modifie temporairement l'état visuel de la page.

## 12. Permissions

Requises :

| Permission | Pourquoi |
| --- | --- |
| `activeTab` | accès temporaire à l'onglet sur lequel vous cliquez (icône, menu contextuel, raccourci), sans accès permanent à vos sites |
| `scripting` | injecter le script d'analyse dans cet onglet au moment du scan (aucun script n'est injecté automatiquement) |
| `storage` | réglages (`sync`) et résultats temporaires du scan (`session`, en mémoire vive) |
| `downloads` | enregistrer les images choisies dans le dossier Téléchargements, suivre la progression |
| `contextMenus` | entrées du menu clic droit |
| `alarms` | réveiller le service worker pendant une file de téléchargement et borner la durée d'un scan |
| `tabCapture` | enregistrer l'audio/vidéo de l'onglet, uniquement quand vous cliquez sur « Démarrer l'enregistrement » (Chrome exige en plus que vous ayez cliqué sur l'icône dans cet onglet) |
| `offscreen` | document invisible qui capture le flux de l'onglet et construit le fichier AVI/WAV (un service worker n'a pas d'accès aux flux média ni au canvas) |

Facultatives, demandées seulement quand vous activez la fonction, refusables sans perte des fonctions de base :

| Permission | Pourquoi |
| --- | --- |
| `<all_urls>` (hôte) | rescanner après rechargement sans recliquer sur l'icône, analyser les iframes d'autres domaines, mode webRequest |
| `webRequest` | observer en lecture seule les réponses de type image pendant un scan approfondi |
| `debugger` | mode DevTools Protocol expérimental (voir section 14) |

Non demandées : `tabs` (l'URL de l'onglet est connue grâce à `activeTab`), `<all_urls>` permanent, `cookies`, `history`.

## 13. Limites CORS et sécurité

Brave_extract ne contourne aucune protection (authentification, DRM, anti-bot, signatures d'URL, CORS, CSP). Il distingue :

- **URL détectée** : référencée par la page ;
- **dimensions récupérables** : l'image se décode (y compris d'un autre domaine : CORS n'empêche pas de lire `naturalWidth`) ;
- **aperçu affichable** : la vignette se charge dans la galerie (certains sites bloquent le chargement hors de leurs pages : l'aperçu est alors remplacé, le téléchargement peut quand même fonctionner) ;
- **contenu lisible** : seulement pour la même origine ou avec en-têtes CORS ; nécessaire pour l'empreinte, le format réel, l'animation, la transparence ;
- **accès refusé** : erreur HTTP (code affiché pour la même origine), délai dépassé.

Les feuilles de style d'un autre domaine ne sont pas lisibles : la limite est signalée et les images qu'elles appliquent sont tout de même trouvées via les styles calculés. Les canvas contaminés ne sont jamais exportés.

## 14. Limites du mode DevTools

- désactivé par défaut, permission `debugger` demandée à l'activation ;
- Chrome affiche un bandeau indiquant que l'extension débogue le navigateur tant qu'elle est attachée ;
- l'extension s'attache au début d'un scan approfondi, se détache à la fin, à l'arrêt, à la fermeture de l'onglet, en cas d'erreur, et au redémarrage du service worker (onglets mémorisés en session) ;
- impossible si DevTools est déjà ouvert sur l'onglet (« already attached ») : signalé, le scan continue sans ce mode ;
- il n'apporte que les images chargées pendant la session ou listées par `Page.getResourceTree` ; les méthodes standard restent prioritaires.
- **Non couvert par les tests automatisés** : la demande de permission nécessite une action de l'utilisateur.

## 15. Pages non compatibles

Chrome interdit l'injection de scripts dans `chrome://`, `edge://`, `brave://`, `about:`, les pages d'autres extensions, le Chrome Web Store et le magasin d'Edge, les pages d'erreur. L'extension affiche alors : « Chrome n'autorise pas l'analyse de cette page. Ouvrez une page Web classique utilisant HTTP ou HTTPS. » Pour les fichiers locaux (`file://`), activer « Autoriser l'accès aux URL de fichier » dans les détails de l'extension.

## 16. Architecture

```
src/
  background/          service worker (éphémère, état persisté en session)
    service-worker.ts    point d'entrée : messages, onglets, téléchargements, menus, raccourcis
    scan-orchestrator.ts injection, frames, fusion des résultats, fin/arrêt/délai, cache
    state-store.ts       état des scans (mémoire + chrome.storage.session, écriture différée)
    download-manager.ts  file de téléchargement (concurrence, reprise, retries, redémarrage)
    network-capture.ts   webRequest et DevTools Protocol facultatifs
    media-service.ts     détection et téléchargement direct des fichiers audio/vidéo
    recorder.ts          machine d'états de l'enregistrement d'onglet (idle, starting, recording, saving)
  content/             script injecté à la demande (monde isolé)
    content-script.ts    point d'entrée, protocole CS_*
    scan-runner.ts       phases du scan, envoi par lots, pool d'analyse, pause/arrêt
    dom-scanner.ts       img, srcset, picture, lazy, SVG, canvas, noscript, link
    css-scanner.ts       inline, styles calculés, pseudo-éléments, feuilles de style
    metadata-scanner.ts  Open Graph, Twitter, microdonnées, JSON-LD
    resource-scanner.ts  Resource Timing
    mutation-observer.ts observation bornée
    auto-scroller.ts     défilement facultatif
    dimension-analyzer.ts dimensions réelles, SVG, blob, contenu
    media-scanner.ts     collecte brute des médias (fonction injectée, sans import)
  offscreen/           document hors écran : getUserMedia (tab), images JPEG (canvas) + PCM (Web Audio), blob AVI ou WAV
  shared/              code pur, testé
    models/              ImageResource, réglages (validation)
    services/            fusion, dédoublonnage, filtres, tri, statistiques, export, plan de téléchargement, journal, stockage
    utils/               URL, srcset/CSS, MIME, fichiers, concurrence, i18n
    messages.ts          protocole typé et validation des messages
    media-messages.ts    messages service worker / document hors écran (blob de cette extension uniquement)
    utils/avi-writer.ts  écriture AVI (RIFF, Motion-JPEG + PCM, index idx1) ; utils/wav-writer.ts : WAV
  ui/                  modèle de vue et composants communs
  popup/ gallery/ options/
_locales/fr|en         traductions (français par défaut)
tests/unit|integration|e2e
test-pages/            page de test locale et ses images
scripts/               build, icônes, images de test, serveur de test, validation, ZIP
```

Flux : l'UI envoie `START_QUICK_SCAN` / `START_DEEP_SCAN` au service worker, qui injecte `content-script.js` dans les frames accessibles et envoie `CS_RUN_SCAN`. Chaque frame renvoie `IMAGE_DISCOVERED`, `IMAGE_ANALYZED`, `CS_SCAN_PROGRESS`, `CS_LOG`, `CS_SCAN_DONE`. Le service worker valide chaque message (rien n'est accepté tel quel du contexte de la page), fusionne les URL identiques, persiste l'état et diffuse `SCAN_PROGRESS` / `SCAN_COMPLETED` / `SCAN_ERROR`. Les groupes de variantes, filtres, tris et statistiques sont calculés dans l'UI à partir de l'état. Téléchargements : `START_DOWNLOAD`, `DOWNLOAD_PROGRESS`, `DOWNLOAD_COMPLETED`.

Cycle de vie MV3 : aucun état durable dans des variables globales ; scans et file de téléchargement dans `chrome.storage.session` ; une alarme réveille le worker pendant les téléchargements ; au redémarrage, les sessions de débogage orphelines sont détachées, les états d'onglets fermés supprimés, les scans interrompus marqués comme partiels. Le cache d'un onglet est invalidé au rechargement, à la navigation, à la fermeture et à chaque nouveau scan.

## 17. Création du ZIP

```powershell
npm run release
```

Exécute toutes les vérifications puis produit `release/brave_extract-1.2.1.zip` (contenu de `dist/`, `manifest.json` à la racine). `npm run zip` seul crée l'archive à partir du `dist/` existant.

## 18. Publication éventuelle

1. Compte développeur Chrome Web Store (ou Partner Center pour Edge Add-ons).
2. Envoyer le ZIP de `release/`.
3. Fiche : description fonctionnelle, au moins une capture 1280×800 ou 640×400 (`docs/screenshots/` peut servir de base), icône 128 px (`icons/icon-128.png`).
4. Justifier chaque permission avec le tableau de la section 12, et les permissions facultatives (`debugger` notamment).
5. Déclaration de confidentialité : aucune donnée collectée ni transmise ; politique : `PRIVACY.md` (à publier à une URL publique).

## 19. Dépannage

| Symptôme | Cause et solution |
| --- | --- |
| « Chrome n'autorise pas l'analyse de cette page » | page interne ou boutique : ouvrir une page HTTP(S) |
| « Accès à la page non accordé » | l'accès temporaire a expiré (page rechargée, galerie ouverte longtemps) : recliquer sur l'icône depuis la page, ou bouton « Autoriser l'accès étendu » |
| Peu d'images sur un site à chargement différé | scan approfondi, avec défilement automatique activé dans les options |
| « Dimensions inconnues » | image inaccessible, refusée par le site ou délai dépassé ; voir le journal (mode expert) |
| Aperçu remplacé par une icône barrée | le site bloque l'affichage hors de ses pages ; l'image reste souvent téléchargeable |
| Téléchargements en échec | voir la liste d'erreurs du panneau Téléchargements, puis « Réessayer les échecs » |
| Mode DevTools indisponible | fermer DevTools sur l'onglet ; vérifier la permission dans les options |
| « Chrome n'autorise l'enregistrement qu'après un clic sur l'icône » | rouvrir le popup depuis l'onglet à enregistrer (la capture d'onglet est liée à l'invocation de l'extension) |
| Enregistrement muet ou image noire | contenu protégé (DRM, Netflix…) ou son coupé dans le navigateur ; la capture reproduit ce que le navigateur produit |
| Aucun média trouvé sur YouTube | normal : le lecteur envoie des segments par `blob:`, il n'y a pas de fichier ; utiliser l'enregistrement de l'onglet |
| L'extension ne se charge pas après modification des traductions | les noms de messages ne doivent contenir que `[A-Za-z0-9_]` ; `npm run validate` le vérifie |

## 20. Confidentialité

Voir [PRIVACY.md](PRIVACY.md) (aussi incluse dans l'extension : `privacy.html`, lien depuis la page Options). Résumé : analyse locale uniquement au moment d'un scan demandé ; réglages dans `chrome.storage.sync`, résultats en mémoire de session ; aucune transmission, aucune télémétrie ; suppression via le bouton « Supprimer toutes les données ».

---

## Limitations connues (honnêtes)

- **Fichiers non testés en réel** : AVIF, BMP, ICO ne figurent pas dans la page de test (pas d'encodeur fiable sans dépendance) ; leur détection repose sur le même code que PNG/WebP/GIF, couvert par les tests unitaires de type MIME.
- **Enregistrement d'onglet** : testé pour de vrai (audio WAV et vidéo AVI : en-têtes, durée, nombre d'images, tonalité présente et non silence, nettoyage du document hors écran), et les fichiers produits ont été relus et décodés par VLC (flux MJPG 15 i/s + PCM 48 kHz, index complet, images décodées conformes à la page) dans le Chromium de Playwright, avec l'extension autorisée explicitement pour la capture (`--allowlisted-extension-id`, variante `dist-e2e` seulement) car l'automatisation ne peut pas cliquer sur l'icône. Non testés : YouTube lui-même (dépend du site et du réseau), contenus DRM, enregistrements de plus de quelques secondes, Edge et Brave.
- **Enregistrement en temps réel** : il dure aussi longtemps que la lecture. Sortie AVI (vidéo) et WAV (son), donc des fichiers volumineux (mesuré : environ 25 Mo/min en vidéo à 800×600, davantage sur une grande fenêtre ; 11 Mo/min en WAV) ; pas de MP3 ni de MP4 : cela demanderait un encodeur externe. Le son et l'image sont synchronisés sur l'horloge réelle, mais l'AVI est à cadence fixe de 15 images/s (image répétée si le navigateur est lent). Pas de téléchargement des flux YouTube / HLS / DASH : ces flux sont des segments, et l'extension ne contourne ni protections ni conditions d'utilisation des sites. N'enregistrez que des contenus dont vous avez le droit de faire une copie.
- **Non testés automatiquement** : modes webRequest et DevTools (demande de permission interactive), menu contextuel et raccourcis (interface native du navigateur), export de canvas dans un vrai navigateur, comportement dans Edge et Brave (seul Chromium de Playwright a été utilisé).
- Le test E2E remplace le clic sur l'icône (`activeTab`) par une permission d'hôte limitée à `127.0.0.1`/`localhost`, uniquement dans la variante de test `dist-e2e` ; elle n'est jamais dans `dist`.
- Taille de fichier affichée seulement quand le navigateur l'expose (même origine ou `Timing-Allow-Origin`, en-têtes webRequest, DevTools, contenu analysé) ; l'extension ne télécharge jamais une image juste pour connaître sa taille.
- Les SVG d'un autre domaine dont la source n'est pas lisible ont des dimensions « estimées » (le navigateur peut appliquer une taille par défaut).
- Le défilement automatique ne gère que le défilement principal du document, pas les conteneurs défilants internes.
- Iframes d'autres domaines et feuilles de style d'autres domaines : analysables seulement dans les limites décrites plus haut.
- Grilles très grandes : rendu progressif par lots de 120 cartes (pas de virtualisation complète).
- La comparaison par contenu télécharge une seconde fois les images lisibles ; un avertissement est affiché avant.

## Licence

Brave_extract est un logiciel libre sous licence [GNU GPL version 3 ou ultérieure](LICENSE) (SPDX : `GPL-3.0-or-later`), copyright (C) 2026 Richard Lavallee (RLE). Le texte de la licence est aussi inclus dans l'extension (`LICENSE.txt`, lien depuis la page Options). Aucune dépendance n'est embarquée dans l'extension ; les outils de développement (esbuild, TypeScript, ESLint, Vitest…) gardent leur propre licence.
