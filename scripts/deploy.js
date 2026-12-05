/**
 * Déploie le contrat puis écrit frontend/config.js (adresse + ABI + RPC)
 * pour que la DApp sache à quel contrat parler.
 *
 *   npx hardhat run scripts/deploy.js --network localhost
 *   npx hardhat run scripts/deploy.js --network sepolia
 */
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  console.log(`Réseau      : ${hre.network.name}`);
  console.log(`Déployeur   : ${deployer.address}`);

  const Factory = await hre.ethers.getContractFactory("AgriFoodTraceability");
  const contract = await Factory.deploy(deployer.address);
  await contract.waitForDeployment();
  const deployBlock = (await contract.deploymentTransaction().wait()).blockNumber;
  const address = await contract.getAddress();
  console.log(`Contrat     : ${address}`);

  const artifact = await hre.artifacts.readArtifact("AgriFoodTraceability");
  const { chainId } = await hre.ethers.provider.getNetwork();

  // RPC public utilisé en lecture seule par la page consommateur (sans MetaMask).
  // Pour une démo sur téléphone en local, remplace 127.0.0.1 par l'IP LAN de ton PC.
  const rpcUrl =
    hre.network.name === "sepolia"
      ? process.env.PUBLIC_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com"
      : process.env.PUBLIC_RPC_URL || "http://127.0.0.1:8545";

  const config = {
    network: hre.network.name,
    chainId: Number(chainId),
    contractAddress: address,
    rpcUrl,
    deployBlock,
    publicBaseUrl: process.env.PUBLIC_BASE_URL || "",
    explorer: hre.network.name === "sepolia" ? "https://sepolia.etherscan.io" : "",
    abi: artifact.abi,
  };

  const out = path.join(__dirname, "..", "frontend", "config.js");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `// Généré par scripts/deploy.js — ne pas éditer à la main\nwindow.APP_CONFIG = ${JSON.stringify(config, null, 2)};\n`);
  console.log(`Config DApp : ${path.relative(process.cwd(), out)}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
