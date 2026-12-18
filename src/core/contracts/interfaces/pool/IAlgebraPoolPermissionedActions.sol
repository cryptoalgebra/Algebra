// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.5.0;

/// @title Permissioned pool actions
/// @notice Contains pool methods that may only be called by permissioned addresses
/// @dev Credit to Uniswap Labs under GPL-2.0-or-later license:
/// https://github.com/Uniswap/v3-core/tree/main/contracts/interfaces
interface IAlgebraPoolPermissionedActions {
  /// @notice Set the community's % share of the fees. Only the Algebra fee manager of the factory
  /// @param newCommunityFee The new community fee percent in thousandths (1e-3)
  function setCommunityFee(uint16 newCommunityFee) external;

  /// @notice Set the token in which the swap fee is collected. Only factory owner or POOLS_ADMINISTRATOR_ROLE role
  /// @dev The fee growth already accrued in the other token is not migrated, positions can still collect it
  /// @param newFeeMode The new fee mode: 0 - the input token of each swap, 1 - always token0, 2 - always token1
  function setFeeMode(uint8 newFeeMode) external;

  /// @notice Set the new tick spacing values. Only factory owner or POOLS_ADMINISTRATOR_ROLE role
  /// @param newTickSpacing The new tick spacing value
  function setTickSpacing(int24 newTickSpacing) external;

  /// @notice Set the new plugin address. Only factory owner or POOLS_ADMINISTRATOR_ROLE role
  /// @param newPluginAddress The new plugin address
  function setPlugin(address newPluginAddress) external;

  /// @notice Set new plugin config. Only factory owner, POOLS_ADMINISTRATOR_ROLE role or the connected plugin
  /// @dev The plugin can re-enable flags disabled by the administrator
  /// @param newConfig In the new configuration of the plugin,
  /// each bit of which is responsible for a particular hook.
  function setPluginConfig(uint16 newConfig) external;

  /// @notice Set new community fee vault address. Only the factory, when creating the pool, or the Algebra fee manager of the factory
  /// @dev The vault claims community fees with `claimCommunityFee`, unclaimed ones only by the `newCommunityVault`.
  /// The zero address also sets the community fee to zero
  /// @param newCommunityVault The address of new community fee vault
  function setCommunityVault(address newCommunityVault) external;

  /// @notice Set new pool fee if dynamic fee is disabled. Only factory owner or POOLS_ADMINISTRATOR_ROLE role
  /// @param newFee The new fee value
  function setFee(uint16 newFee) external;

  /// @notice Set fees for initialized ticks and the current pool fee while dynamic fee is disabled
  /// @dev Only factory owner, POOLS_ADMINISTRATOR_ROLE role or the connected plugin. The caller is responsible
  /// for consistency between ticks and the current fee. Repeated entries are applied in order.
  /// @param newTickFees Each entry packs int24 tick in bits 0-23, uint16 feeBelow in bits 24-39 and uint16 feeAbove in bits 40-55.
  /// Set bit 56 to enable custom fees, including zero. To clear a tick, pass only its low 24 bits. Bits 57-63 must be zero.
  /// @param currentFee The fee at the current price in hundredths of a bip
  function setTickFees(uint64[] calldata newTickFees, uint16 currentFee) external;

  /// @notice Forces balances to match reserves. Excessive tokens will be distributed between active LPs
  /// @dev Only plugin can call this function
  function sync() external;

  /// @notice Forces balances to match reserves. Excessive tokens will be sent to msg.sender
  /// @dev Only plugin can call this function
  function skim() external;

  /// @notice Sends the accumulated community fees to the community vault
  /// @dev Only the community vault can call this function
  /// @return amount0 The amount of token0 sent
  /// @return amount1 The amount of token1 sent
  function claimCommunityFee() external returns (uint128 amount0, uint128 amount1);
}
