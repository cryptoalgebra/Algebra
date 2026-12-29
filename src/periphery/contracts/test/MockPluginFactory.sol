// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.26;

import './MockPlugin.sol';

import '@cryptoalgebra/integral-core/contracts/interfaces/plugin/IAlgebraPluginFactory.sol';

contract MockPluginFactory is IAlgebraPluginFactory {
    address public immutable algebraFactory;

    mapping(address poolAddress => address pluginAddress) public pluginByPool;

    constructor(address _algebraFactory) {
        algebraFactory = _algebraFactory;
    }

    /// @inheritdoc IAlgebraPluginFactory
    function beforeCreatePoolHook(
        address pool,
        address,
        uint160,
        address,
        address,
        bytes calldata
    ) external override returns (address) {
        require(msg.sender == algebraFactory);
        return _createPlugin(pool);
    }

    /// @inheritdoc IAlgebraPluginFactory
    function afterCreatePoolHook(address, address, uint160) external view override {
        require(msg.sender == algebraFactory);
    }

    function _createPlugin(address pool) internal returns (address) {
        require(pluginByPool[pool] == address(0), 'Already created');
        MockPlugin mockPlugin = new MockPlugin();
        pluginByPool[pool] = address(mockPlugin);
        return address(mockPlugin);
    }
}
