# VoxelCraft Ultra

Sandbox voxel 3D dans le navigateur. Le rendu est en mode « Ultra » (HDR, ombres dynamiques, eau réfractive, bloom, ACES) et le multijoueur se joue en temps réel avec un **code de salle** (`A7K-9M2`).
Stack : **Three.js r187** (WebGL 2), **Web Workers**, **Web Audio** (sons 100 % procéduraux), **Node.js + ws** pour le relais.

```bash
npm install
npm run dev          # développement : http://localhost:5173  (Vite + serveur de salles sur :3000)
# ou
npm run build && npm start   # production : tout sur http://localhost:3000 (HTTP + WebSocket /ws)
npm test             # tests du générateur, du mailleur, des recettes et du serveur multijoueur
```

Node 18 ou plus est requis. Le navigateur doit supporter WebGL 2 (Chrome, Edge, Firefox ou Safari récents).

---

## Tester le multijoueur

1. **Sur une seule machine** : lancez `npm run dev`, puis ouvrez **deux fenêtres** sur http://localhost:5173. Utilisez une fenêtre de navigation privée pour avoir un pseudo différent.
   - Dans la fenêtre A, allez dans **Multijoueur → Créer une partie**. Un code s'affiche (ex. `JBR-A9W`). Cliquez sur ⧉ pour le copier, puis sur **Entrer dans le monde**.
   - Dans la fenêtre B, allez dans **Multijoueur → Rejoindre avec un code** et collez le code. Le tiret s'ajoute tout seul et la salle est vérifiée en direct (« ✔ Salle trouvée · 1/12 »). Cliquez sur **Rejoindre**.
2. **Sur le réseau local** : lancez `npm run build && npm start` sur la machine hôte. Les autres joueurs ouvrent `http://IP-DE-L-HOTE:3000`, ou directement le lien d'invitation 🔗 (`…/?join=CODE`).
3. **Ce que vous pouvez vérifier** :
   - Les avatars sont animés (marche, saut, nage, sneak, frappe), avec le pseudo flottant et l'objet tenu.
   - Les blocs posés ou cassés se synchronisent.
   - Le chat s'ouvre avec `T` ou `Entrée`.
   - Les arrivées et les départs sont notifiés.
   - Seul l'hôte peut lancer `/time nuit`, et l'heure se synchronise chez tous.
   - En cas de coupure, la reconnexion est automatique (le bandeau orange indique l'état).
4. **Erreurs explicites** : un code inexistant, mal formé ou une salle pleine (12 joueurs) affichent un message clair. Un serveur arrêté donne « Le serveur est-il lancé ? ».

## Commandes

| Touche | Action |
|---|---|
| `ZQSD` / `WASD` | Se déplacer (AZERTY et QWERTY) |
| `Espace` | Sauter / nager · double appui : voler (mode créatif) |
| `Ctrl` ou double `Z`/`W` | Sprint |
| `Maj` | Sneak : pas de chute aux rebords · descendre en vol |
| Clic gauche (maintenir) | Miner : la durée dépend de la dureté du bloc et de l'outil, avec fissures et particules |
| Clic droit | Poser un bloc / ouvrir l'établi (3×3) |
| Clic molette | Copier le bloc visé |
| `1`–`9`, molette | Barre rapide |
| `E` | Inventaire et artisanat 2×2 (livre de recettes cliquable, palette en mode créatif) |
| `T` / `Entrée` / `/` | Chat et commandes (`/aide`, `/time`, `/mode`, `/tp`, `/seed`, `/code`, `/joueurs`) |
| `Tab` | Liste des joueurs |
| `G` | Basculer entre survie et créatif (en solo, ou pour l'hôte) |
| `F3` / `F1` | Debug / masquer le HUD |

## Architecture

```
shared/                 code commun client ET serveur (le serveur génère le même monde)
  blocks.js             45 blocs : textures, dureté, outil, sons, lumière, tables de lookup rapides
  noise.js              Simplex 2D/3D + PRNG
  worldgen.js           terrain multi-octaves, biomes, rivières, grottes 3D, minerais, arbres
  protocol.js           messages réseau, codes de salle, validation, messages d'erreur FR
server/
  index.js              HTTP (build statique + /api/room/:code + /health) + WebSocket /ws, limitation de débit
  rooms.js              salles autoritaires : état canonique = génération + éditions → résolution des conflits
client/
  index.html            DOM de l'UI (menu, HUD, inventaire, pause, chat)
  src/main.js           orchestration : boucle de jeu, interactions, réseau, sauvegarde
  src/world/            world.js (chunks, pool de workers), worker.js, mesher.js (greedy meshing + AO + lumière)
  src/render/           textures procédurales, matériaux/shaders, pipeline HDR, environnement, particules, contour
  src/player/           physique AABB, vue première personne
  src/net/              client WebSocket (reconnexion, latence), avatars articulés
  src/core/             objets, recettes, inventaire, paramètres, raycast DDA
  src/ui/               menu, HUD, chat, inventaire, icônes
  src/audio/            moteur Web Audio procédural
tools/                  dev.mjs (serveur + Vite), tests
```

### Résolution des conflits

Chaque édition envoie `{x, y, z, id, prev}`. Le serveur connaît l'état canonique de chaque bloc : il fait tourner le même générateur et y ajoute les éditions.

- **Si `prev` correspond** : l'édition est appliquée puis diffusée aux autres joueurs.
- **Sinon** : l'auteur reçoit `blockReject` avec la vraie valeur. Le client annule sa prédiction et rembourse l'objet.

Les arrivants reçoivent la graine et la liste des éditions. Le monde n'est jamais transféré.

### Pipeline de rendu (par image)

1. **Ombres** : shadow map du soleil ou de la lune, centrée sur le joueur et alignée sur les texels.
2. **Scène opaque** : rendue dans une cible HDR (half-float), avec ciel procédural, terrain PBR, AO de sommets et lumière ciel/torches.
3. **Copie** : couleur et profondeur linéaire, utilisée pour la réfraction de l'eau.
4. **Transparents** : eau (vagues, Fresnel, reflet du ciel, spéculaire soleil/lune, réfraction, teinte selon la profondeur), nuages, braises et poussières.
5. **Vue première personne** : rendue dans le même buffer HDR.
6. **Bloom** : passe Unreal, à demi-résolution.
7. **Composite** : exposition, balance des blancs, saturation, contraste, vignette (teinte sous-marine), tone mapping ACES, puis sRGB.
8. **FXAA**.

Tous les réglages se trouvent dans **Paramètres** : distance de rendu de 3 à 16 chunks, ombres de 1024 à 4096 ou désactivées, échelle de rendu, bloom, FXAA, nuages, FOV et sensibilité.
