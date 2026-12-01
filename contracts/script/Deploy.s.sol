// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MilestoneEscrow} from "../src/MilestoneEscrow.sol";
import {ReceiptRegistry} from "../src/ReceiptRegistry.sol";

/// @notice Deploy SettleSafe to a target chain.
/// @dev Usage:
///   export RPC_URL=<chain RPC>            # chain 133: https://testnet.hsk.xyz; see DEPLOYED-133.md
///   export PRIVATE_KEY=$(cat ../service/keys/deployer.key)
///   export BUYER_ADDRESS=0x201fC67Da53E62257BB97DC3559eAb0DF617fc16   # fresh test buyer keypair
///   forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast -vv
/// @dev NEVER run with --rpc-url pointing at HSK mainnet (chain 177) without Danny's explicit approval.
contract Deploy is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address buyer = vm.envAddress("BUYER_ADDRESS");
        address deployer = vm.addr(deployerKey);

        vm.startBroadcast(deployerKey);

        MockUSDC usdc = new MockUSDC();
        console.log("MockUSDC deployed:", address(usdc));

        MilestoneEscrow escrow = new MilestoneEscrow();
        console.log("MilestoneEscrow deployed:", address(escrow));

        ReceiptRegistry registry = new ReceiptRegistry(address(escrow));
        console.log("ReceiptRegistry deployed:", address(registry));

        escrow.setReceiptRegistry(address(registry));
        console.log("Escrow wired to ReceiptRegistry");

        // Demo seed: 1000 mUSDC (6 decimals) to the buyer agent.
        usdc.mint(buyer, 1_000_000_000);
        console.log("Minted 1000 mUSDC to buyer:", buyer);
        console.log("Deployer:", deployer);

        vm.stopBroadcast();
    }
}
