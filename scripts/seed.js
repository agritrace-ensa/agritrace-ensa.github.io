/**
 * Remplit la blockchain avec un scénario de démonstration réaliste.
 * À lancer APRÈS deploy.js, sur le même réseau :
 *
 *   npm run seed:local      blockchain locale
 *   npm run seed:sepolia    testnet (acteurs : voir demo-accounts.js)
 *
 * Comptes Hardhat utilisés (à importer dans MetaMask avec leurs clés privées
 * affichées par `npx hardhat node`) :
 *   #0 Admin (autorité sanitaire / consortium)
 *   #1 Agriculteur   #2 Transformateur   #3 Distributeur
 *   #4 Détaillant    #5 Inspecteur
 *
 * Les documents (certificats, analyses) sont de vrais PDF générés dans
 * frontend/demo-docs/ : seul leur hash keccak256 est ancré on-chain.
 */
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const { ensureDemoDocs } = require("./make-demo-docs");
const { demoWallets } = require("./demo-accounts");
const { contractAddress, chainId: configChainId } = loadConfig();

const EV = { Processing: 1, QualityCheck: 2, Storage: 3, Shipment: 5, Reception: 6, OnSale: 7 };
const NOHASH = ethers.ZeroHash;
const docs = ensureDemoDocs();
/** Hash keccak256 des octets du fichier : le même calcul que la DApp fait dans le navigateur. */
const doc = (name) => ethers.keccak256(fs.readFileSync(docs[name]));

function loadConfig() {
  const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "config.js"), "utf8");
  return JSON.parse(src.slice(src.indexOf("{"), src.lastIndexOf("}") + 1));
}

/**
 * Envoie une transaction et attend son inclusion dans un bloc.
 * Un RPC public peut répondre avec un bloc de retard : on réessaie seulement
 * si la transaction a été refusée AVANT l'envoi, donc jamais deux fois la même.
 */
async function send(call) {
  for (let attempt = 1; ; attempt++) {
    let tx;
    try {
      tx = await call();
    } catch (e) {
      const notSent = (e.code === "CALL_EXCEPTION" && e.action === "estimateGas") || e.code === "NONCE_EXPIRED";
      if (hre.network.name !== "sepolia" || !notSent || attempt === 5) throw e;
      await new Promise((r) => setTimeout(r, 6000));
      continue;
    }
    if (hre.network.name === "sepolia") console.log(`   ${tx.hash}`);
    return tx.wait();
  }
}

/**
 * Sur Sepolia, l'estimation automatique propose parfois un pourboire de 1 gwei,
 * qui vide le compte de test. On le fixe à 0,001 gwei, suffisant sur ce réseau.
 */
function sepoliaProvider() {
  const request = new ethers.FetchRequest(hre.network.config.url);
  request.timeout = 20_000;
  const provider = new ethers.JsonRpcProvider(request, hre.network.config.chainId, { staticNetwork: true, batchMaxCount: 1 });
  // Le RPC public coupe parfois : on renvoie la même requête. Pour une transaction,
  // c'est la même signature, donc elle ne peut pas être exécutée deux fois.
  const rawSend = provider._send.bind(provider);
  provider._send = async (payload) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await rawSend(payload);
        const isTx = payload.method === "eth_sendRawTransaction";
        if (isTx && attempt > 1 && /already known|nonce too low/i.test(res[0]?.error?.message || "")) {
          return [{ id: payload.id, result: ethers.keccak256(payload.params[0]) }];
        }
        return res;
      } catch (e) {
        if (attempt === 10) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };
  provider.getFeeData = async () => {
    const { baseFeePerGas } = await provider.getBlock("latest");
    const tip = ethers.parseUnits("0.001", "gwei");
    return new ethers.FeeData(null, baseFeePerGas * 2n + tip, tip);
  };
  return provider;
}

/** Les cinq acteurs : comptes Hardhat en local, comptes dérivés et alimentés sur Sepolia. */
async function getActors(admin) {
  if (hre.network.name !== "sepolia") return (await ethers.getSigners()).slice(1, 6);
  const { provider } = admin;
  const wallets = demoWallets(hre.network.config.accounts[0], provider);
  const { maxFeePerGas: fee } = await provider.getFeeData();
  // De quoi jouer le scénario, puis faire la démo en direct
  const floor = ethers.parseEther("0.003");
  const target = fee * 50_000_000n > floor ? fee * 50_000_000n : floor;
  const missing = [];
  for (const w of wallets) {
    const balance = await provider.getBalance(w.address);
    if (balance < target) missing.push({ to: w.address, value: target - balance });
  }
  const needed = missing.reduce((sum, m) => sum + m.value, 0n) + fee * 20_000_000n;
  const available = await provider.getBalance(admin.address);
  if (available < needed) {
    throw new Error(`Solde admin insuffisant : ${ethers.formatEther(available)} ETH, il faut ${ethers.formatEther(needed)} ETH Sepolia sur ${admin.address}`);
  }
  console.log("0) Alimentation des comptes acteurs");
  for (const m of missing) await send(() => admin.sendTransaction(m));
  return wallets;
}

async function main() {
  if (hre.network.config.chainId !== configChainId) {
    throw new Error("frontend/config.js pointe vers un autre réseau : relance d'abord le déploiement sur ce réseau.");
  }
  const admin = hre.network.name === "sepolia"
    ? new ethers.Wallet(hre.network.config.accounts[0], sepoliaProvider())
    : (await ethers.getSigners())[0];
  const c = await ethers.getContractAt("AgriFoodTraceability", contractAddress, admin);
  if (Number(await c.batchCount()) > 0) {
    console.log("Le contrat contient déjà des lots : redéploie-le avant de relancer ce script.");
    return;
  }
  const [farmer, processor, distributor, retailer, inspector] = await getActors(admin);
  const R = {
    FARMER: await c.FARMER_ROLE(), PROCESSOR: await c.PROCESSOR_ROLE(),
    DISTRIBUTOR: await c.DISTRIBUTOR_ROLE(), RETAILER: await c.RETAILER_ROLE(),
    INSPECTOR: await c.INSPECTOR_ROLE(),
  };

  console.log("1) Enregistrement des acteurs");
  await send(() => c.registerParticipant(farmer.address, R.FARMER, "Cooperative Souss Bio", "Ait Melloul, Souss-Massa"));
  await send(() => c.registerParticipant(processor.address, R.PROCESSOR, "Conserverie Atlas", "Agadir"));
  await send(() => c.registerParticipant(distributor.address, R.DISTRIBUTOR, "Nord Froid Logistique", "Tanger"));
  await send(() => c.registerParticipant(retailer.address, R.RETAILER, "Supermarche Tetouan Centre", "Tetouan"));
  await send(() => c.registerParticipant(inspector.address, R.INSPECTOR, "Inspection sanitaire regionale", "Tetouan"));

  console.log("2) Scénario A : tomates bio (#1) -> sauce tomate (#2), chaîne complète et conforme");
  await send(() => c.connect(farmer).createBatch("Tomates bio", "Cooperative Souss Bio, Ait Melloul", 1200, "kg",
    '{"variete":"Marmande","parcelle":"P-07","tempMaxC":12}', doc("certificat-bio-MA-BIO-2026-117.pdf")));
  await send(() => c.connect(farmer).addTraceEvent(1, EV.QualityCheck, "Ait Melloul", "Calibrage et tri OK, taux de rejet 3%", NOHASH));
  await send(() => c.connect(farmer).addTraceEvent(1, EV.Storage, "Ait Melloul", '{"tempC":10,"humidite":85,"duree_h":12}', NOHASH));
  await send(() => c.connect(farmer).transferCustody(1, processor.address, "Ait Melloul", "Bon de livraison BL-5531"));
  await send(() => c.connect(processor).createDerivedBatch(1, "Sauce tomate bio 500g", 2000, "bocaux", "Agadir",
    '{"pasteurisation":"95C / 15 min","lot_usine":"ST-2026-48"}', NOHASH, true));
  await send(() => c.connect(processor).addTraceEvent(2, EV.QualityCheck, "Agadir", "Analyse labo: pH 4.1, absence Listeria", doc("analyse-labo-LAB-8812.pdf")));
  await send(() => c.connect(inspector).recordInspection(2, true, "Agadir", "Audit usine conforme", doc("rapport-inspection-INSP-2026-221.pdf")));
  await send(() => c.connect(processor).transferCustody(2, distributor.address, "Agadir", "Palettes x4"));
  await send(() => c.connect(distributor).addTraceEvent(2, EV.Shipment, "Agadir -> Tanger -> Tetouan", '{"camion":"12345-A-1","tempC_min":14,"tempC_max":19}', NOHASH));
  await send(() => c.connect(distributor).transferCustody(2, retailer.address, "Tetouan", "Livraison entrepot magasin"));
  await send(() => c.connect(retailer).addTraceEvent(2, EV.Reception, "Tetouan", "Controle reception OK, DLUO 06/2028", NOHASH));
  await send(() => c.connect(retailer).addTraceEvent(2, EV.OnSale, "Tetouan", "Rayon epicerie, allee 7", NOHASH));

  console.log("3) Scénario B : oranges (#3), pesticides au-dessus de la LMR -> rappel sanitaire");
  await send(() => c.connect(farmer).createBatch("Oranges Maroc-Late", "Cooperative Souss Bio, Taroudant", 3000, "kg",
    '{"verger":"V-12","recolte":"mecanique"}', NOHASH));
  await send(() => c.connect(farmer).transferCustody(3, distributor.address, "Taroudant", ""));
  await send(() => c.connect(distributor).addTraceEvent(3, EV.Shipment, "Taroudant -> Tetouan", '{"tempC_min":6,"tempC_max":9}', NOHASH));
  await send(() => c.connect(distributor).transferCustody(3, retailer.address, "Tetouan", ""));
  await send(() => c.connect(retailer).addTraceEvent(3, EV.OnSale, "Tetouan", "Rayon fruits", NOHASH));
  await send(() => c.connect(inspector).recordInspection(3, false, "Tetouan", "Residus de pesticide au-dessus de la LMR", doc("analyse-labo-LAB-9020.pdf")));
  await send(() => c.connect(inspector).recallBatch(3, "Depassement LMR chlorpyrifos - retrait immediat", doc("alerte-rappel-RAPPEL-2026-014.pdf")));

  console.log("4) Scénario C : lait cru (#4) -> yaourt (#5) + fromage frais (#6), Listeria dans le yaourt");
  await send(() => c.connect(farmer).createBatch("Lait cru de vache", "Cooperative Souss Bio, Ait Melloul", 2000, "L",
    '{"traite":"matin","tank":"T-3","tempMaxC":4}', NOHASH));
  await send(() => c.connect(farmer).addTraceEvent(4, EV.Storage, "Ait Melloul", '{"tempC":3,"duree_h":6}', NOHASH));
  await send(() => c.connect(farmer).transferCustody(4, processor.address, "Ait Melloul", "Citerne isotherme"));
  await send(() => c.connect(processor).createDerivedBatch(4, "Yaourt nature 125g", 6000, "pots", "Agadir",
    '{"pasteurisation":"90C / 5 min","tempMaxC":6}', NOHASH, false));
  await send(() => c.connect(processor).createDerivedBatch(4, "Fromage frais 200g", 900, "pieces", "Agadir",
    '{"affinage":"aucun","tempMaxC":6}', NOHASH, true));
  // Yaourt : rupture de la chaîne du froid pendant le transport (9 °C > 6 °C)
  await send(() => c.connect(processor).transferCustody(5, distributor.address, "Agadir", "Camion frigorifique"));
  await send(() => c.connect(distributor).addTraceEvent(5, EV.Shipment, "Agadir -> Tetouan", '{"camion":"7781-B-1","tempC_min":4,"tempC_max":9}', NOHASH));
  await send(() => c.connect(distributor).transferCustody(5, retailer.address, "Tetouan", ""));
  await send(() => c.connect(retailer).addTraceEvent(5, EV.OnSale, "Tetouan", "Rayon frais", NOHASH));
  // Fromage : chaîne du froid respectée
  await send(() => c.connect(processor).transferCustody(6, distributor.address, "Agadir", "Camion frigorifique"));
  await send(() => c.connect(distributor).addTraceEvent(6, EV.Shipment, "Agadir -> Tetouan", '{"camion":"7781-B-1","tempC_min":3,"tempC_max":5}', NOHASH));
  await send(() => c.connect(distributor).transferCustody(6, retailer.address, "Tetouan", ""));
  await send(() => c.connect(retailer).addTraceEvent(6, EV.OnSale, "Tetouan", "Rayon frais", NOHASH));
  // Contrôle : Listeria dans le yaourt. Pas encore de rappel : c'est l'enquête de la démo.
  await send(() => c.connect(inspector).recordInspection(5, false, "Tetouan", "Listeria monocytogenes detectee", doc("analyse-labo-LAB-9107.pdf")));

  console.log(`
Terminé. Lots créés :
  #1 Tomates bio          #2 Sauce tomate (conforme, à scanner)
  #3 Oranges (rappelées)  #4 Lait cru -> #5 Yaourt (Listeria + froid rompu) et #6 Fromage frais
Démo d'enquête : page inspect.html, lot #5 -> source #4 -> le fromage #6 est aussi concerné.
Documents à vérifier : frontend/demo-docs/`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
