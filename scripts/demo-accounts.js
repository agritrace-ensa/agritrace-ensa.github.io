/**
 * Comptes de démonstration pour Sepolia.
 *
 * En local, Hardhat fournit six comptes. Sur Sepolia, .env ne contient que la clé
 * de l'admin : les cinq autres comptes sont calculés à partir d'elle, donc
 * toujours identiques. À n'utiliser qu'avec une clé de TEST.
 *
 *   npm run accounts:sepolia    affiche les clés à importer dans MetaMask
 */
const { ethers } = require("ethers");

const ROLES = ["Agriculteur", "Transformateur", "Distributeur", "Detaillant", "Inspecteur"];

function demoWallets(adminKey, provider) {
  const seed = ethers.getBytes(adminKey.startsWith("0x") ? adminKey : `0x${adminKey}`);
  return ROLES.map((role) =>
    new ethers.Wallet(ethers.keccak256(ethers.concat([seed, ethers.toUtf8Bytes(`AgriTrace:${role}`)])), provider));
}

module.exports = { demoWallets, ROLES };

if (require.main === module) {
  require("dotenv").config({ quiet: true });
  if (!process.env.PRIVATE_KEY) {
    console.error("PRIVATE_KEY est vide dans le fichier .env.");
    process.exit(1);
  }
  console.log("Clés de TEST à importer dans MetaMask (ne pas les partager) :\n");
  demoWallets(process.env.PRIVATE_KEY).forEach((w, i) =>
    console.log(`${ROLES[i]}\n  adresse : ${w.address}\n  clé     : ${w.privateKey}\n`));
}
