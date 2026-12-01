// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title ReceiptRegistry — one verifiable on-chain receipt per released milestone (SettleSafe)
/// @notice Only the MilestoneEscrow may record receipts. The escrow address is set as owner
///         at deploy time. One receipt per (jobId, milestoneIdx); duplicates revert.
contract ReceiptRegistry is Ownable {
    struct Receipt {
        uint256 jobId;
        uint256 milestoneIdx;
        bytes32 mandateHash;
        uint256 amount;
        bytes32 verifierDecision; // "ACCEPT" (bytes32) for released milestones
        uint256 timestamp;
    }

    mapping(uint256 => mapping(uint256 => Receipt)) public receipts;
    mapping(uint256 => mapping(uint256 => bool)) public hasReceipt;
    uint256 public receiptCount;

    event ReceiptRecorded(
        uint256 indexed jobId,
        uint256 indexed milestoneIdx,
        bytes32 mandateHash,
        uint256 amount,
        bytes32 verifierDecision
    );

    error ReceiptAlreadyExists();
    error ZeroAmount();

    /// @param escrow_ The MilestoneEscrow address — becomes the owner / only authorized caller.
    constructor(address escrow_) Ownable(escrow_) {}

    /// @notice Record a receipt. Only the MilestoneEscrow (owner) may call.
    function recordReceipt(
        uint256 jobId,
        uint256 milestoneIdx,
        bytes32 mandateHash,
        uint256 amount,
        bytes32 verifierDecision
    ) external onlyOwner {
        if (hasReceipt[jobId][milestoneIdx]) revert ReceiptAlreadyExists();
        if (amount == 0) revert ZeroAmount();

        receipts[jobId][milestoneIdx] = Receipt({
            jobId: jobId,
            milestoneIdx: milestoneIdx,
            mandateHash: mandateHash,
            amount: amount,
            verifierDecision: verifierDecision,
            timestamp: block.timestamp
        });
        hasReceipt[jobId][milestoneIdx] = true;
        receiptCount++;

        emit ReceiptRecorded(jobId, milestoneIdx, mandateHash, amount, verifierDecision);
    }

    function getReceipt(uint256 jobId, uint256 milestoneIdx) external view returns (Receipt memory) {
        return receipts[jobId][milestoneIdx];
    }
}
