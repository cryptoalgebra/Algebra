// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.26;

import '../interfaces/IERC20Minimal.sol';

/// @dev A token that reverts on zero-value transfers, as some tokens do
contract TestERC20NoZeroTransfer is IERC20Minimal {
  mapping(address => uint256) public override balanceOf;
  mapping(address => mapping(address => uint256)) public override allowance;

  constructor(uint256 amountToMint) {
    balanceOf[msg.sender] = amountToMint;
  }

  function transfer(address recipient, uint256 amount) external override returns (bool) {
    _transfer(msg.sender, recipient, amount);
    return true;
  }

  function approve(address spender, uint256 amount) external override returns (bool) {
    allowance[msg.sender][spender] = amount;
    emit Approval(msg.sender, spender, amount);
    return true;
  }

  function transferFrom(address sender, address recipient, uint256 amount) external override returns (bool) {
    allowance[sender][msg.sender] -= amount;
    _transfer(sender, recipient, amount);
    return true;
  }

  function _transfer(address sender, address recipient, uint256 amount) private {
    require(amount != 0, 'zero transfer');
    balanceOf[sender] -= amount;
    balanceOf[recipient] += amount;
    emit Transfer(sender, recipient, amount);
  }
}
