/**
 * Remplit la blockchain locale avec un scénario de démonstration réaliste.
 * À lancer APRÈS deploy.js, sur le réseau localhost :
 *
 *   npx hardhat run scripts/seed.js --network localhost
 *
 * Comptes Hardhat utilisés (à importer dans MetaMask avec leurs clés privées
 * affichées par `npx hardhat node`) :
 *   #0 Admin (autorité sanitaire / consortium)
 *   #1 Agriculteur   #2 Transformateur   #3 Distributeur
 *   #4 Détaillant    #5 Inspecteur
 */
const hre = require("hardhat");
const { ethers } = hre;
const { contractAddress } = loadConfig();

const EV = { Processing: 1, QualityCheck: 2, Storage: 3, Shipment: 5, Reception: 6, OnSale: 7 };
const h = (doc) => ethers.id(JSON.stringify(doc)); // hash d'un document hors chaîne

function loadConfig() {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "frontend", "config.js"), "utf8");
  return JSON.parse(src.slice(src.indexOf("{"), src.lastIndexOf("}") + 1));
}

async function main() {
  const [admin, farmer, processor, distributor, retailer, inspector] = await ethers.getSigners();
  const c = await ethers.getContractAt("AgriFoodTraceability", contractAddress);
  const R = {
    FARMER: await c.FARMER_ROLE(), PROCESSOR: await c.PROCESSOR_ROLE(),
    DISTRIBUTOR: await c.DISTRIBUTOR_ROLE(), RETAILER: await c.RETAILER_ROLE(),
    INSPECTOR: await c.INSPECTOR_ROLE(),
  };
  const send = async (p) => (await p).wait();

  console.log("1) Enregistrement des acteurs");
  await send(c.registerParticipant(farmer.address, R.FARMER, "Cooperative Souss Bio", "Ait Melloul, Souss-Massa"));
  await send(c.registerParticipant(processor.address, R.PROCESSOR, "Conserverie Atlas", "Agadir"));
  await send(c.registerParticipant(distributor.address, R.DISTRIBUTOR, "Nord Froid Logistique", "Tanger"));
  await send(c.registerParticipant(retailer.address, R.RETAILER, "Supermarche Tetouan Centre", "Tetouan"));
  await send(c.registerParticipant(inspector.address, R.INSPECTOR, "Inspection sanitaire regionale", "Tetouan"));

  console.log("2) Scénario A : tomates bio -> sauce tomate (chaîne complète, conforme)");
  await send(c.connect(farmer).createBatch("Tomates bio", "Cooperative Souss Bio, Ait Melloul", 1200, "kg",
    "Recolte manuelle, parcelle P-07, variete Marmande", h({ cert: "Bio ECOCERT", no: "MA-BIO-2026-117" })));
  await send(c.connect(farmer).addTraceEvent(1, EV.QualityCheck, "Ait Melloul", "Calibrage et tri OK, taux de rejet 3%", ethers.ZeroHash));
  await send(c.connect(farmer).addTraceEvent(1, EV.Storage, "Ait Melloul", '{"tempC":10,"humidite":85,"duree_h":12}', ethers.ZeroHash));
  await send(c.connect(farmer).transferCustody(1, processor.address, "Ait Melloul", "Bon de livraison BL-5531"));
  await send(c.connect(processor).createDerivedBatch(1, "Sauce tomate bio 500g", 2000, "bocaux", "Agadir",
    "Pasteurisation 95C / 15 min, lot usine ST-2026-48", h({ haccp: "plan HACCP v3", lot: "ST-2026-48" })));
  await send(c.connect(processor).addTraceEvent(2, EV.QualityCheck, "Agadir", "Analyse labo: pH 4.1, absence Listeria", h({ labo: "rapport-LAB-8812.pdf" })));
  await send(c.connect(inspector).recordInspection(2, true, "Agadir", "Audit usine conforme", h({ rapport: "INSP-2026-221" })));
  await send(c.connect(processor).transferCustody(2, distributor.address, "Agadir", "Palettes x4"));
  await send(c.connect(distributor).addTraceEvent(2, EV.Shipment, "Agadir -> Tanger -> Tetouan", '{"camion":"12345-A-1","tempC_min":14,"tempC_max":19}', ethers.ZeroHash));
  await send(c.connect(distributor).transferCustody(2, retailer.address, "Tetouan", "Livraison entrepot magasin"));
  await send(c.connect(retailer).addTraceEvent(2, EV.Reception, "Tetouan", "Controle reception OK, DLUO 06/2028", ethers.ZeroHash));
  await send(c.connect(retailer).addTraceEvent(2, EV.OnSale, "Tetouan", "Rayon epicerie, allee 7", ethers.ZeroHash));

  console.log("3) Scénario B : oranges -> rappel sanitaire");
  await send(c.connect(farmer).createBatch("Oranges Maroc-Late", "Cooperative Souss Bio, Taroudant", 3000, "kg",
    "Recolte mecanique, verger V-12", ethers.ZeroHash));
  await send(c.connect(farmer).transferCustody(3, distributor.address, "Taroudant", ""));
  await send(c.connect(distributor).addTraceEvent(3, EV.Shipment, "Taroudant -> Tetouan", '{"tempC_min":6,"tempC_max":9}', ethers.ZeroHash));
  await send(c.connect(distributor).transferCustody(3, retailer.address, "Tetouan", ""));
  await send(c.connect(retailer).addTraceEvent(3, EV.OnSale, "Tetouan", "Rayon fruits", ethers.ZeroHash));
  await send(c.connect(inspector).recordInspection(3, false, "Tetouan", "Residus de pesticide au-dessus de la LMR", h({ labo: "LAB-9020" })));
  await send(c.connect(inspector).recallBatch(3, "Depassement LMR chlorpyrifos - retrait immediat", h({ alerte: "RAPPEL-2026-014" })));

  console.log("\nTerminé. Lots créés : #1 (tomates), #2 (sauce, à scanner), #3 (oranges rappelées)");
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
