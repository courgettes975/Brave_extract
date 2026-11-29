# Politique de confidentialité de Brave_extract

Dernière mise à jour : 29 novembre 2026

Brave_extract fonctionne entièrement dans votre navigateur. Aucune donnée ne quitte votre ordinateur à l'initiative de l'extension.

## Données analysées

Uniquement lorsque vous lancez un scan (clic sur l'icône, menu contextuel ou raccourci clavier), l'extension lit dans l'onglet concerné :

- le code HTML et les styles de la page (balises `img`, `picture`, `source`, attributs `srcset` et `data-*`, styles CSS, SVG) ;
- les métadonnées publiques de la page (Open Graph, Twitter Cards, JSON-LD) ;
- la liste des ressources déjà chargées par la page (Resource Timing) ;
- facultativement, si vous l'activez : les réponses réseau de type image (webRequest ou Chrome DevTools Protocol) ;
- onglet « Sons et vidéos », uniquement quand vous le demandez : les balises `video`/`audio`, les liens vers des fichiers média et les ressources média déjà chargées par la page ;
- enregistrement de l'onglet, uniquement quand vous cliquez sur « Démarrer l'enregistrement » : le flux audio/vidéo de cet onglet, assemblé en AVI (vidéo) ou WAV (son seul) dans la mémoire du navigateur puis écrit dans votre dossier Téléchargements. Rien n'est envoyé ailleurs.

Pour mesurer les dimensions réelles, l'extension charge les images référencées par la page, depuis votre navigateur, comme la page elle-même le ferait.

## Données non collectées

L'extension ne lit pas et n'enregistre pas : cookies, jetons d'authentification, mots de passe, formulaires, historique de navigation.

## Stockage

| Donnée | Emplacement | Durée |
| --- | --- | --- |
| Réglages | `chrome.storage.sync` (ou `local` si la synchronisation échoue) | jusqu'à suppression |
| Résultats de scan (URL, dimensions, sélection, journal) | `chrome.storage.session` (mémoire vive) | jusqu'au rechargement ou à la fermeture de l'onglet, et au plus jusqu'à la fermeture du navigateur |
| File de téléchargement | `chrome.storage.session` | jusqu'à la fermeture du navigateur |
| Enregistrement en cours | mémoire du navigateur (document hors écran), supprimé dès que le fichier est écrit ; seul le fichier que vous obtenez est conservé, dans votre dossier Téléchargements | - |
| Images | jamais stockées par l'extension ; seuls les fichiers que vous téléchargez sont enregistrés dans votre dossier Téléchargements | - |

## Transmission

Aucune donnée n'est envoyée à un serveur de l'éditeur ou d'un tiers. Il n'y a ni télémétrie, ni statistiques d'usage, ni publicité, ni suivi. Les seules requêtes réseau sont celles nécessaires pour charger ou télécharger les images que la page référence, vers les serveurs qui les hébergent.

## Suppression

- Options de l'extension, bouton « Supprimer toutes les données » : efface réglages et cache.
- Fermer l'onglet ou recharger la page efface les résultats du scan correspondant.
- Désinstaller l'extension supprime toutes ses données.

## Permissions

Le détail de chaque permission est expliqué dans le README (section « Permissions »).
