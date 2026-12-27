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
      UI3[inspect.html<br/>Inspection & enquêtes]
    end
    SC[(Smart contract<br/>AgriFoodTraceability.sol<br/>Ethereum)]
    OFF[(Documents hors chaîne<br/>certificats, rapports labo)]
    QR[QR code sur l'emballage]

    Acteurs -- transactions signées --> UI1 -- send() --> SC
    QR -- verify.html?batch=ID --> UI2 -- call() lecture gratuite --> SC
    I -- enquête de contamination --> UI3 -- call() lecture gratuite --> SC
    OFF -. hash keccak256 ancré .-> SC
    UI2 -. vérifie le hash d'un PDF .-> OFF
```

| Couche | Technologie | Rôle |
|---|---|---|
| Blockchain | Ethereum (Hardhat local / Sepolia) | Registre immuable des lots et événements |
| Smart contract | Solidity 0.8.24 + OpenZeppelin `AccessControl` | Rôles, garde des lots, règles métier, rappels |
| Front-end | HTML/CSS/JS + **Web3.js v4** | Écriture (MetaMask) et lecture (RPC public) |
| QR codes | `qrcode-generator` (génération), `html5-qrcode` (scan caméra) | Lien emballage → historique |
| Tests | Hardhat + Chai (30 tests) | Validation des règles du contrat |

Les bibliothèques JS sont **embarquées dans `frontend/lib/`** : la démo marche même sans internet.

## 2. Structure du projet

```
agrichain/
├── contracts/AgriFoodTraceability.sol   # smart contract
├── test/AgriFoodTraceability.test.js    # 30 tests unitaires
├── scripts/
│   ├── deploy.js                        # déploie + génère frontend/config.js (adresse + ABI)
│   ├── seed.js                          # scénario de démo (5 acteurs, 6 lots, 1 rappel, 1 enquête)
│   └── make-demo-docs.js                # génère les PDF de démo (certificats, analyses)
├── frontend/
│   ├── index.html   + js/app.js         # espace acteurs (MetaMask)
│   ├── verify.html  + js/verify.js      # page publique ouverte par le QR code
│   ├── inspect.html + js/inspect.js     # tableau de bord + enquête de contamination
│   ├── demo-docs/                       # PDF dont le hash est ancré on-chain
│   ├── js/common.js  css/style.css  lib/
│   └── config.js                        # généré au déploiement
├── docs/architecture.html  .png         # schéma de l'architecture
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
| Un acteur demande lui-même son inscription (son adresse est prouvée par sa signature) ; l'admin approuve ou refuse avec un motif | `requestRegistration`, `approveRegistration`, `rejectRegistration` |
| Seul le **détenteur actuel** d'un lot peut ajouter un événement ou le transférer | modificateur `onlyHolder` |
| La garde ne va que **vers l'aval** (Agriculteur → Transformateur → Distributeur → Détaillant) | rang de rôle dans `transferCustody` |
| Récolte, Transfert, Inspection, Rappel et Vente ne peuvent pas être falsifiés via `addTraceEvent` | liste de types réservés |
| Transformation : un lot dérivé garde le lien vers sa matière première | `createDerivedBatch` + `getLineage` |
| Un même lot peut donner plusieurs produits (lait → yaourt + fromage) | paramètre `consumeParent` |
| **Rappel en cascade** : rappeler un lot bloque aussi tous les produits qui en dérivent, en ne parcourant que son arbre (coût indépendant du nombre total de lots) | `recallBatch` + `_children` |
| Un lot rappelé ou vendu est gelé ; un lot ne peut pas être rappelé deux fois | `onlyActive`, `AlreadyRecalled` |
| Un acteur révoqué par l'admin ne peut plus rien écrire, même sur un lot qu'il détient | `revokeParticipant` + `onlyRegistered` |

### Enquête de contamination

Quand un problème est détecté sur un lot, l'inspecteur ouvre `inspect.html?batch=ID` :

1. **Remontée** à la matière première (`getLineage`) → la source commune ;
2. **Descente** vers tous les produits fabriqués avec cette source (`getDescendants`) ;
3. Pour chaque lot : **détenteurs successifs** (`getCustodians`), lieux, alertes ;
4. Synthèse : produits encore en circulation, acteurs à contacter, lieux traversés, et action recommandée (rappeler la source bloque tout l'arbre).

La même page contient un **tableau de bord** de tous les lots (`getBatches`), filtrable : en circulation, rappelés, inspection non conforme, chaîne du froid non respectée.

### Chaîne du froid

Un acteur déclare une limite dans les détails JSON d'un événement (`{"tempMaxC":6}`, `{"tempMinC":0}`) ; les relevés suivants du lot (`{"tempC":…}` ou `{"tempC_min":…,"tempC_max":…}`) sont comparés à cette limite. Les relevés restent on-chain tels quels ; l'alerte 🌡️ est calculée à la lecture sur la page produit et dans le tableau de bord.

### Documents hors chaîne

Les certificats et rapports restent hors chaîne ; seul leur hash keccak256 est ancré. Le dossier `frontend/demo-docs/` contient les vrais PDF utilisés par la démo : sur la page produit, « Vérifier un document » avec `analyse-labo-LAB-9020.pdf` donne ✅, avec `analyse-labo-LAB-9020-FALSIFIE.pdf` donne ❌.

## 4. Lancer la démo en local (≈ 5 minutes)

Prérequis : **Node.js 18+**, **MetaMask** dans le navigateur.

```bash
npm install
npm test                 # 30 tests doivent passer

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

| Lot | Produit | À montrer |
|---|---|---|
| #1 → #2 | Tomates bio → Sauce tomate | `verify.html?batch=2` : historique complet depuis la récolte, inspection conforme, certificat bio vérifiable |
| #3 | Oranges | `verify.html?batch=3` : **bandeau rouge « PRODUIT RAPPELÉ »** ; vérifier le rapport vrai (✅) puis le falsifié (❌) |
| #4 → #5 + #6 | Lait cru → Yaourt + Fromage frais | `verify.html?batch=5` : inspection NON CONFORME (Listeria) et rupture de la chaîne du froid (9 °C > 6 °C) |

**Scénario d'enquête (le cœur du sujet)** :
1. `inspect.html?batch=5` : le yaourt vient du lait #4, qui a aussi servi au fromage #6 → 2 produits en circulation, 4 acteurs à contacter.
2. Dans `index.html`, avec le compte **Inspecteur**, rappeler le lot **#4**.
3. Recharger `inspect.html` ou `verify.html?batch=6` : le fromage est automatiquement rappelé lui aussi.

Dans `index.html`, bouton **QR** d'un lot → étiquette PNG à imprimer et coller sur l'emballage.

### Scanner avec un téléphone
Le téléphone ne voit pas `localhost`. Deux options :
- **Même Wi-Fi** : lance `npx hardhat node --hostname 0.0.0.0`, redéploie avec `PUBLIC_RPC_URL=http://IP_DU_PC:8545 npm run deploy:local`, puis mets `http://IP_DU_PC:8080/` dans « URL de base des QR codes ».
- **Recommandé pour la soutenance** : déployer sur Sepolia + héberger `frontend/` sur GitHub Pages / Netlify (HTTPS → le scan caméra fonctionne aussi).

## 5. Déploiement sur le testnet Sepolia

1. Crée un compte MetaMask **de test**, récupère des SepoliaETH sur un faucet.
2. Copie `.env.example` en `.env` et mets la clé privée de ce compte dans `PRIVATE_KEY`.
   Mets `PUBLIC_BASE_URL=https://<ton-compte>.github.io/<nom-du-depot>/` pour que les QR codes pointent vers la DApp en ligne.
3. `npm run deploy:sepolia` → `frontend/config.js` pointe vers Sepolia, puis `npm run seed:sepolia` crée les acteurs et les lots de démo.
   `npm run accounts:sepolia` affiche les clés de test des acteurs, à importer dans MetaMask.
4. Commit et push de `frontend/config.js` : le workflow `.github/workflows/pages.yml` publie `frontend/` sur GitHub Pages
   (une fois : *Settings → Pages → Source : GitHub Actions*).
5. Pour ajouter un acteur : il se connecte avec MetaMask et clique sur **Demander mon inscription** ;
   l'admin approuve les demandes dans son espace (ou enregistre une adresse directement).

GitHub Pages est en HTTPS : le scan caméra de `verify.html` fonctionne alors sur téléphone.

## 6. Coût en gaz (mesuré sur le nœud local)

| Fonction | Gaz | ≈ coût à 1 gwei / ETH à 3 000 $ |
|---|---|---|
| `createBatch` | ~370 000 | ~1,1 $ |
| `createDerivedBatch` | ~530 000 | ~1,6 $ |
| `addTraceEvent` | ~112 000 | ~0,3 $ |
| `transferCustody` | ~173 000 | ~0,5 $ |
| `recordInspection` | ~148 000 | ~0,4 $ |
| `recallBatch` (lot seul → lot + 2 dérivés) | ~96 000 → ~330 000 | ~0,3 → 1 $ |
| `registerParticipant` | ~167 000 | ~0,5 $ |
| Lecture (`getBatch`, `getHistory`, `getDescendants`…) | 0 | gratuit |

Mesuré avec `npm run gas`.

Le coût vient surtout des **chaînes de caractères stockées**. C'est pour ça que les documents lourds restent hors chaîne : on n'ancre que leur hash (32 octets). En production, on irait sur un **L2** (Polygon, Arbitrum, Base) où ces coûts sont divisés par 10 à 100.

## 7. Limites connues

- Un lot détenu par un acteur ensuite révoqué reste bloqué chez lui (seul un rappel reste possible).
- Un lot transformé n'a qu'un seul parent : un produit fabriqué à partir de plusieurs lots (tomates + oignons) n'est relié qu'à l'un d'eux.
- Les températures sont déclarées par les acteurs eux-mêmes ; en production, elles viendraient de capteurs IoT signés.
- Les documents ne sont pas stockés de façon décentralisée : seul leur hash l'est (IPFS serait l'étape suivante).
