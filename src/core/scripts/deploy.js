const hre = require('hardhat');
const fs = require('fs');
const path = require('path');

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  // precompute
  const poolDeployerAddress = hre.ethers.getCreateAddress({
    from: deployer.address,
    nonce: (await ethers.provider.getTransactionCount(deployer.address)) + 1,
  });

  const AlgebraFactory = await hre.ethers.getContractFactory('AlgebraFactory');
  const factory = await AlgebraFactory.deploy(poolDeployerAddress);

  await factory.waitForDeployment();

  const PoolDeployerFactory = await hre.ethers.getContractFactory('AlgebraPoolDeployer');
  const poolDeployer = await PoolDeployerFactory.deploy(factory.target, await factory.poolExtension());

  await poolDeployer.waitForDeployment();

  console.log('AlgebraPoolDeployer to:', poolDeployer.target);
  console.log('AlgebraFactory deployed to:', factory.target);

  const vaultFactory = await hre.ethers.getContractFactory('AlgebraCommunityVault');
  const vault = await vaultFactory.deploy(factory, deployer.address);

  await vault.waitForDeployment();

  console.log('AlgebraCommunityVault deployed to:', vault.target);

  const vaultFactoryStubFactory = await hre.ethers.getContractFactory('AlgebraVaultFactoryStub');
  const vaultFactoryStub = await vaultFactoryStubFactory.deploy(vault);

  await vaultFactoryStub.waitForDeployment();

  console.log('AlgebraVaultFactoryStub deployed to:', vaultFactoryStub.target);

  const setVaultTx = await factory.setVaultFactory(vaultFactoryStub);
  await setVaultTx.wait()

  // protocol fee settings
  const algebraFeeRecipient = "0x6cbd743d9b97DA1855E64893D3226F8eDCa16e76"
  const partnerAddress = "0xDeaD1F5aF792afc125812E875A891b038f888258" // owner address, must be changed
  const algebraFeeShare =  1000 // specified on algebraVault, 100% of community fee by default(3% of all fees)
  const defaultCommunityFee = 30 // 3% by default

  // the deployer is the Algebra fee manager of the factory initially
  const setDefaultCommunityFeeTx = await factory.setDefaultCommunityFee(defaultCommunityFee)
  await setDefaultCommunityFeeTx.wait()

  const changeAlgebraFeeReceiverTx = await vault.changeAlgebraFeeReceiver(algebraFeeRecipient)
  await changeAlgebraFeeReceiverTx.wait()

  const changePartnerFeeReceiverTx = await vault.changeCommunityFeeReceiver(partnerAddress)
  await changePartnerFeeReceiverTx.wait()

  await (await vault.proposeAlgebraFeeChange(algebraFeeShare)).wait()
  await (await vault.acceptAlgebraFeeChangeProposal(algebraFeeShare)).wait()

  await (await factory.transferOwnership(partnerAddress)).wait()

  const deployDataPath = path.resolve(__dirname, '../../../deploys.json');
  let deploysData = JSON.parse(fs.readFileSync(deployDataPath, 'utf8'));
  deploysData.poolDeployer = poolDeployer.target;
  deploysData.factory = factory.target;
  deploysData.poolExtension = await factory.poolExtension();
  deploysData.vault = vault.target;
  deploysData.algebraFeeManager = deployer.address;
  deploysData.vaultFactory = vaultFactoryStub.target;
  fs.writeFileSync(deployDataPath, JSON.stringify(deploysData), 'utf-8');
}

// We recommend this pattern to be able to use async/await everywhere
// and properly handle errors.
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
