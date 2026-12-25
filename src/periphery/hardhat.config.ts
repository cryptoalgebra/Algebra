import '@nomicfoundation/hardhat-toolbox';
import 'hardhat-output-validator';
import 'hardhat-contract-sizer';
import 'solidity-docgen';
import baseConfig from '../../hardhat.base.config';
import { subtask, task } from 'hardhat/config';
import { TASK_COMPILE_SOLIDITY_GET_COMPILATION_JOB_FOR_FILE } from 'hardhat/builtin-tasks/task-names';

const LOW_OPTIMIZER_COMPILER_SETTINGS = {
  version: '0.8.26',
  settings: {
    evmVersion: 'cancun',
    optimizer: {
      enabled: true,
      runs: 2_000,
    },
    metadata: {
      bytecodeHash: 'none',
    },
  },
};

const ZERO_RUNS_OPTIMIZER_COMPILER_SETTINGS = {
  version: '0.8.26',
  settings: {
    evmVersion: 'cancun',
    optimizer: {
      enabled: true,
      runs: 0,
    },
    metadata: {
      bytecodeHash: 'none',
    },
  },
};

const LOWEST_OPTIMIZER_COMPILER_SETTINGS = {
  version: '0.8.26',
  settings: {
    evmVersion: 'cancun',
    viaIR: true,
    optimizer: {
      enabled: true,
      runs: 1_000,
    },
    metadata: {
      bytecodeHash: 'none',
    },
  },
};

const DEFAULT_COMPILER_SETTINGS = {
  version: '0.8.26',
  settings: {
    evmVersion: 'cancun',
    optimizer: {
      enabled: true,
      runs: 1_000_000,
    },
    metadata: {
      bytecodeHash: 'none',
    },
  },
};

task('expand-abi', 'adds pool custom errors to abi', async (taskArgs, hre) => {
  const poolArtifact = await hre.artifacts.readArtifact('IAlgebraPool');

  const routerArtifact = await hre.artifacts.readArtifact('SwapRouter');
  const positionManagerArtifact = await hre.artifacts.readArtifact('NonfungiblePositionManager');

  const poolErrors = poolArtifact.abi.filter((x) => x.type == 'error');

  routerArtifact.abi = routerArtifact.abi.concat(poolErrors);
  positionManagerArtifact.abi = positionManagerArtifact.abi.concat(poolErrors);

  await hre.artifacts.saveArtifactAndDebugFile(routerArtifact);
  await hre.artifacts.saveArtifactAndDebugFile(positionManagerArtifact);
});

// Under coverage QuoterV2 is not instrumented (.solcover.js) and needs the optimizer, or it hits stack too deep.
// A separate config object gives it its own compilation job, so other files stay unoptimized.
subtask(TASK_COMPILE_SOLIDITY_GET_COMPILATION_JOB_FOR_FILE).setAction(async (args: any, hre: any, runSuper) => {
  const job = await runSuper(args);
  if (
    hre.__SOLIDITY_COVERAGE_RUNNING &&
    typeof job === 'object' &&
    args.file.sourceName === 'contracts/lens/QuoterV2.sol'
  ) {
    const { settings } = job.solidityConfig;
    job.solidityConfig = {
      ...job.solidityConfig,
      settings: { ...settings, optimizer: { enabled: true, runs: settings.optimizer.runs } },
    };
  }
  return job;
});

export default {
  networks: baseConfig.networks,
  etherscan: baseConfig.etherscan,
  solidity: {
    compilers: [DEFAULT_COMPILER_SETTINGS],
    overrides: {
      'contracts/NonfungiblePositionManager.sol': ZERO_RUNS_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/test/MockTimeNonfungiblePositionManager.sol': ZERO_RUNS_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/test/PeripheryGuardTest.sol': ZERO_RUNS_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/test/NFTDescriptorTest.sol': LOWEST_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/NonfungibleTokenPositionDescriptor.sol': LOWEST_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/libraries/NFTDescriptor.sol': LOWEST_OPTIMIZER_COMPILER_SETTINGS,
      'contracts/libraries/NFTSVG.sol': LOWEST_OPTIMIZER_COMPILER_SETTINGS,
    },
  },
  typechain: {
    outDir: 'typechain',
  },
  docgen: {
    outputDir: '../../docs/Contracts/Periphery',
    // test contracts are not documented
    pages: (x: any, buildInfo: any) => {
      const path = `${buildInfo.relativePath}`;
      return /^test[\\/]/.test(path) ? undefined : path.replace('.sol', '.md');
    },
    templates: '../../docs/doc_templates/public',
    // off: CRLF templates are not collapsed, so the output would depend on the line endings
    collapseNewlines: false,
  },
  outputValidator: {
    runOnCompile: false,
    exclude: ['contracts/test'],
  },
};
