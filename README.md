# 🌿 AgriTrace — Traçabilité agroalimentaire décentralisée (Ethereum + QR codes)

> Conception et développement d'un système décentralisé de traçabilité agroalimentaire de bout en bout basé sur la blockchain Ethereum et les codes QR.

Les agriculteurs, transformateurs, distributeurs et détaillants enregistrent des **événements de sécurité alimentaire immuables** sous forme de transactions on-chain. Chaque emballage porte un **QR code** qui ouvre une **DApp Web3.js** : le consommateur ou l'inspecteur voit l'historique complet du produit, sans compte ni portefeuille.

---

## 1. Architecture

```mermaid
flowchart LR
    subgraph Acteurs["Acteurs (MetaMask)"]
      F[Agriculteur] --> P[Transformateur] --> D[Distributeur] --> R[Détaillant]
      I[Inspecteur]
      A[Admin / autorité]
    end
    subgraph DApp["DApp Web3.js (frontend/)"]
      UI1[index.html<br/>Espace acteurs]
      UI2[verify.html<br/>Page consommateur]
    end
    SC[(Smart contract<br/>AgriFoodTraceability.sol<br/>Ethereum)]
    OFF[(Documents hors chaîne<br/>certificats, rapports labo)]
    QR[QR code sur l'emballage]

    Acteurs -- transactions signées --> UI1 -- send() --> SC
    QR -- verify.html?batch=ID --> UI2 -- call() lecture gratuite --> SC
    OFF -. hash keccak256 ancré .-> SC
    UI2 -. vérifie le hash d'un PDF .-> OFF
```

| Couche | Technologie | Rôle |
|---|---|---|
| Blockchain | Ethereum (Hardhat local / Sepolia) | Registre immuable des lots et événements |
| Smart contract | Solidity 0.8.24 + OpenZeppelin `AccessControl` | Rôles, garde des lots, règles métier, rappels |
| Front-end | HTML/CSS/JS + **Web3.js v4** | Écriture (MetaMask) et lecture (RPC public) |
| QR codes | `qrcode-generator` (génération), `html5-qrcode` (scan caméra) | Lien emballage → historique |
| Tests | Hardhat + Chai (15 tests) | Validation des règles du contrat |

Les bibliothèques JS sont **embarquées dans `frontend/lib/`** : la démo marche même sans internet.

## 2. Structure du projet

```
agrichain/
├── contracts/AgriFoodTraceability.sol   # smart contract
├── test/AgriFoodTraceability.test.js    # 15 tests unitaires
├── scripts/
│   ├── deploy.js                        # déploie + génère frontend/config.js (adresse + ABI)
│   └── seed.js                          # scénario de démo (5 acteurs, 3 lots, 1 rappel)
├── frontend/
│   ├── index.html  + js/app.js          # espace acteurs (MetaMask)
│   ├── verify.html + js/verify.js       # page publique ouverte par le QR code
│   ├── js/common.js  css/style.css  lib/
│   └── config.js                        # généré au déploiement
├── hardhat.config.js  package.json  .env.example
```

## 3. Modèle de données on-chain

**Rôles** : `DEFAULT_ADMIN_ROLE`, `FARMER_ROLE`, `PROCESSOR_ROLE`, `DISTRIBUTOR_ROLE`, `RETAILER_ROLE`, `INSPECTOR_ROLE`.

**Lot (`Batch`)** : id, produit, origine, quantité, unité, créateur, **détenteur actuel**, lot parent, date, statut (`Active` / `Recalled` / `Sold`).

**Événement (`TraceEvent`)** : type, acteur, horodatage du bloc, lieu, détails (texte ou JSON, ex. `{"tempC":4}`), `dataHash` (hash d'un document hors chaîne).

Types d'événements : Récolte · Transformation · Contrôle qualité · Stockage · Transfert · Transport · Réception · Mise en rayon · Vendu · Inspection · Rappel.

### Règles métier imposées par le contrat

| Règle | Comment |
|---|---|
| Seul un acteur enregistré par l'admin peut écrire | `AccessControl` + `registerParticipant` |
| Seul le **détenteur actuel** d'un lot peut ajouter un événement ou le transférer | modificateur `onlyHolder` |
| La garde ne va que **vers l'aval** (Agriculteur → Transformateur → Distributeur → Détaillant) | rang de rôle dans `transferCustody` |
| Récolte, Transfert, Inspection, Rappel et Vente ne peuvent pas être falsifiés via `addTraceEvent` | liste de types réservés |
| Transformation : un lot dérivé garde le lien vers sa matière première | `createDerivedBatch` + `getLineage` |
| **Rappel en cascade** : rappeler un lot bloque aussi tous les produits qui en dérivent | `recallBatch` |
| Un lot rappelé ou vendu est gelé | modificateur `onlyActive` |

## 4. Lancer la démo en local (≈ 5 minutes)

Prérequis : **Node.js 18+**, **MetaMask** dans le navigateur.

```bash
npm install
npm test                 # 15 tests doivent passer

# Terminal 1 : blockchain locale (laisse-le ouvert)
npm run node

# Terminal 2
npm run deploy:local     # déploie et écrit frontend/config.js
npm run seed:local       # crée les acteurs et le scénario de démo
npm run dapp             # sert la DApp sur http://localhost:8080
```

### Configurer MetaMask
1. Ajoute le réseau : RPC `http://127.0.0.1:8545`, Chain ID `31337`, symbole `ETH` (la DApp le propose automatiquement).
2. Importe les comptes avec les **clés privées affichées par `npm run node`** :

| Compte Hardhat | Rôle dans la démo | Nom |
|---|---|---|
| #0 | Admin | — |
| #1 | Agriculteur | Coopérative Souss Bio |
| #2 | Transformateur | Conserverie Atlas |
| #3 | Distributeur | Nord Froid Logistique |
| #4 | Détaillant | Supermarché Tétouan Centre |
| #5 | Inspecteur | Inspection sanitaire régionale |

> ⚠️ Ces clés sont publiques : à n'utiliser **que** sur le réseau local.
> Si tu relances `npm run node`, fais *Paramètres → Avancé → Effacer les données d'activité* dans MetaMask (sinon erreur de nonce).

### Ce que montre la démo
- `http://localhost:8080/verify.html?batch=2` → sauce tomate : historique complet depuis la récolte des tomates (lot #1), inspection conforme.
- `http://localhost:8080/verify.html?batch=3` → oranges : **bandeau rouge « PRODUIT RAPPELÉ »**.
- Dans `index.html`, bouton **QR** d'un lot → étiquette PNG à imprimer/coller sur l'emballage.

### Scanner avec un téléphone
Le téléphone ne voit pas `localhost`. Deux options :
- **Même Wi-Fi** : lance `npx hardhat node --hostname 0.0.0.0`, redéploie avec `PUBLIC_RPC_URL=http://IP_DU_PC:8545 npm run deploy:local`, puis mets `http://IP_DU_PC:8080/` dans « URL de base des QR codes ».
- **Recommandé pour la soutenance** : déployer sur Sepolia + héberger `frontend/` sur GitHub Pages / Netlify (HTTPS → le scan caméra fonctionne aussi).

## 5. Déploiement sur le testnet Sepolia

1. Crée un compte MetaMask **de test**, récupère des SepoliaETH sur un faucet.
2. Crée une clé RPC (Infura, Alchemy…), copie `.env.example` en `.env` et remplis-le.
3. `npm run deploy:sepolia` → `frontend/config.js` pointe vers Sepolia.
4. Enregistre les acteurs depuis l'onglet Admin de la DApp (adresses MetaMask de chaque membre du groupe).
5. Publie `frontend/` (GitHub Pages / Netlify) et mets cette URL dans `PUBLIC_BASE_URL` avant le déploiement, ou dans le champ « URL de base des QR codes ».

## 6. Coût en gaz (mesuré sur le nœud local)

| Fonction | Gaz | ≈ coût à 1 gwei / ETH à 3 000 $ |
|---|---|---|
| `createBatch` | ~359 000 | ~1,1 $ |
| `addTraceEvent` | ~129 000 | ~0,4 $ |
| `transferCustody` | ~156 000 | ~0,5 $ |
| `recordInspection` | ~126 000 | ~0,4 $ |
| Lecture (`getBatch`, `getHistory`…) | 0 | gratuit |

Le coût vient surtout des **chaînes de caractères stockées**. C'est pour ça que les documents lourds restent hors chaîne : on n'ancre que leur hash (32 octets). En production, on irait sur un **L2** (Polygon, Arbitrum, Base) où ces coûts sont divisés par 10 à 100.

## 7. Sécurité et limites (à discuter dans le rapport)

- **Garbage in, garbage out** : la blockchain garantit que la donnée n'a pas été *modifiée*, pas qu'elle était *vraie* au départ. Pistes : capteurs IoT signés, inspections tierces, réputation.
- **Gouvernance** : l'admin unique est un point de centralisation → multisig (Gnosis Safe) ou DAO de consortium.
- **Confidentialité** : tout est public. Les données sensibles (prix, clients) doivent rester hors chaîne ou être chiffrées.
- **Clonage de QR code** : un QR copié sur un faux produit pointe vers un vrai historique. Contre-mesures : QR unique par unité, étiquettes NFC/anti-contrefaçon, compteur de scans.
- **Boucle de rappel** : `recallBatch` parcourt les lots créés après le lot rappelé ; acceptable pour un projet, à remplacer par une liste d'enfants indexée à grande échelle.
- **Horodatage** : `block.timestamp` peut être décalé de quelques secondes par le validateur (sans impact ici).

## 8. Pistes d'amélioration
- Stockage des documents sur **IPFS** (CID au lieu d'un hash brut).
- Capteurs IoT de température qui signent leurs mesures (chaîne du froid).
- Indexation avec **The Graph** pour la recherche et les tableaux de bord.
- NFT (ERC-721 / ERC-1155) par lot pour la tokenisation.
- Alertes automatiques aux détaillants lors d'un rappel (écoute de l'événement `BatchRecalled`).

## 9. Proposition de répartition du travail (groupe)

| Membre | Partie |
|---|---|
| 1 | Smart contract + tests unitaires |
| 2 | Scripts de déploiement, Sepolia, scénario de démo |
| 3 | DApp espace acteurs (MetaMask, formulaires) |
| 4 | Page consommateur, QR codes, design |
| Tous | Rapport, diagrammes, soutenance |

## 10. Plan suggéré pour le rapport
1. Introduction : problème des chaînes opaques (exemples de crises sanitaires), objectifs
2. État de l'art : blockchain, Ethereum, smart contracts, solutions existantes (IBM Food Trust…)
3. Analyse des besoins : acteurs, cas d'utilisation, exigences fonctionnelles et non fonctionnelles
4. Conception : architecture, diagramme de classes du contrat, diagrammes de séquence (création, transfert, rappel, scan)
5. Réalisation : contrat, tests, DApp, captures d'écran
6. Évaluation : coûts en gaz, sécurité, limites
7. Conclusion et perspectives
