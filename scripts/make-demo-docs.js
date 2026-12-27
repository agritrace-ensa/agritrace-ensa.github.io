/**
 * Génère les documents PDF de démonstration (certificats, analyses de labo,
 * rapports d'inspection) dans frontend/demo-docs/.
 *
 * Le contenu est fixe : les fichiers sont identiques d'une génération à l'autre,
 * donc leur hash keccak256 (ancré on-chain par scripts/seed.js) aussi.
 * Sur la page produit, « Vérifier un document » avec ces fichiers donne ✅ ;
 * avec le fichier *-FALSIFIE.pdf, il donne ❌.
 *
 *   node scripts/make-demo-docs.js
 */
const fs = require("fs");
const path = require("path");

const OUT_DIR = path.join(__dirname, "..", "frontend", "demo-docs");

const DOCS = {
  "certificat-bio-MA-BIO-2026-117.pdf": [
    "CERTIFICAT DE PRODUCTION BIOLOGIQUE",
    "Organisme certificateur : ECOCERT Maroc (exemple fictif)",
    "Numero : MA-BIO-2026-117",
    "Operateur : Cooperative Souss Bio - Ait Melloul",
    "Produit : Tomates - variete Marmande - parcelle P-07",
    "Validite : 01/01/2026 - 31/12/2026",
    "Conforme au reglement de production biologique.",
  ],
  "analyse-labo-LAB-8812.pdf": [
    "RAPPORT D'ANALYSE - LABORATOIRE (exemple fictif)",
    "Reference : LAB-8812",
    "Echantillon : Sauce tomate bio 500g - lot usine ST-2026-48",
    "pH : 4.1 (limite < 4.6) - CONFORME",
    "Listeria monocytogenes : non detectee dans 25 g - CONFORME",
    "Salmonella : non detectee dans 25 g - CONFORME",
    "Conclusion : produit conforme.",
  ],
  "rapport-inspection-INSP-2026-221.pdf": [
    "RAPPORT D'INSPECTION SANITAIRE (exemple fictif)",
    "Reference : INSP-2026-221",
    "Etablissement : Conserverie Atlas - Agadir",
    "Objet : audit du plan HACCP v3 et des conditions d'hygiene",
    "Resultat : CONFORME",
    "Inspecteur : Inspection sanitaire regionale",
  ],
  "analyse-labo-LAB-9020.pdf": [
    "RAPPORT D'ANALYSE - LABORATOIRE (exemple fictif)",
    "Reference : LAB-9020",
    "Echantillon : Oranges Maroc-Late - verger V-12",
    "Chlorpyrifos : 0.08 mg/kg (LMR = 0.01 mg/kg)",
    "Resultat : NON CONFORME - depassement de la LMR",
    "Recommandation : retrait et rappel du lot.",
  ],
  // Même rapport, mais « corrigé » par un fraudeur : son hash ne correspond plus.
  "analyse-labo-LAB-9020-FALSIFIE.pdf": [
    "RAPPORT D'ANALYSE - LABORATOIRE (exemple fictif)",
    "Reference : LAB-9020",
    "Echantillon : Oranges Maroc-Late - verger V-12",
    "Chlorpyrifos : 0.008 mg/kg (LMR = 0.01 mg/kg)",
    "Resultat : CONFORME",
    "Recommandation : aucune.",
  ],
  "alerte-rappel-RAPPEL-2026-014.pdf": [
    "AVIS DE RAPPEL SANITAIRE (exemple fictif)",
    "Reference : RAPPEL-2026-014",
    "Produit : Oranges Maroc-Late - lot AgriTrace #3",
    "Motif : depassement de la LMR en chlorpyrifos (rapport LAB-9020)",
    "Mesure : retrait immediat de la vente, ne pas consommer.",
  ],
  "analyse-labo-LAB-9107.pdf": [
    "RAPPORT D'ANALYSE - LABORATOIRE (exemple fictif)",
    "Reference : LAB-9107",
    "Echantillon : Yaourt nature - lot AgriTrace #5",
    "Listeria monocytogenes : DETECTEE dans 25 g",
    "Resultat : NON CONFORME",
    "Recommandation : enqueter sur la matiere premiere (lait cru).",
  ],
};

/** Construit un PDF 1.4 minimal (une page A4, police Helvetica) avec des lignes de texte ASCII. */
function buildPdf(lines) {
  const esc = (t) => t.replace(/[\()]/g, (c) => "\\" + c);
  const text = lines
    .map((l, i) => `BT /F1 ${i === 0 ? 16 : 12} Tf 60 ${770 - i * (i === 0 ? 0 : 26) - (i ? 20 : 0)} Td (${esc(l)}) Tj ET`)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(text, "latin1")} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

/** Écrit les PDF s'ils n'existent pas et renvoie leurs chemins. */
function ensureDemoDocs() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const paths = {};
  for (const [name, lines] of Object.entries(DOCS)) {
    const p = path.join(OUT_DIR, name);
    if (!fs.existsSync(p)) fs.writeFileSync(p, buildPdf(lines));
    paths[name] = p;
  }
  return paths;
}

module.exports = { ensureDemoDocs, OUT_DIR };

if (require.main === module) {
  const paths = ensureDemoDocs();
  console.log(`Documents de démo dans ${path.relative(process.cwd(), OUT_DIR)} :`);
  Object.keys(paths).forEach((n) => console.log("  - " + n));
}
