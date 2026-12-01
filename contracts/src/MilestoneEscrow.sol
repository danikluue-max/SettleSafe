// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

interface IReceiptRegistry {
    function recordReceipt(
        uint256 jobId,
        uint256 milestoneIdx,
        bytes32 mandateHash,
        uint256 amount,
        bytes32 verifierDecision
    ) external;
}

/// @title MilestoneEscrow — fund → verify → release milestone escrow for SettleSafe (HSK Track 2)
/// @notice Buyer funds escrow under an HSP Payment Mandate BEFORE work starts. Funds release
///         per milestone only after an independent verifier ACCEPTs the delivery; a REJECT or
///         a missed deadline refunds the buyer. One on-chain receipt per RELEASED milestone
///         is recorded in the ReceiptRegistry.
contract MilestoneEscrow is ReentrancyGuard, Ownable {
    using SafeERC20 for IERC20;

    enum MilestoneStatus {
        PENDING, // created, not funded
        FUNDED, // funded, awaiting delivery
        DELIVERED, // delivered, awaiting verification
        RELEASED, // verifier ACCEPTed, seller paid
        REFUNDED // verifier REJECTed or deadline expired, buyer refunded
    }

    struct MilestoneInput {
        uint256 amount;
        bytes32 criteriaHash;
        uint256 deadline;
    }

    struct Milestone {
        uint256 amount;
        bytes32 criteriaHash;
        uint256 deadline;
        MilestoneStatus status;
        bytes32 deliveryHash;
        bytes32 rationaleHash;
    }

    struct Job {
        address buyer;
        address seller;
        address verifier;
        address token;
        bool funded;
        uint256 totalAmount;
    }

    uint256 public jobCount;
    mapping(uint256 => Job) public jobs;
    mapping(uint256 => Milestone[]) public milestones;
    mapping(uint256 => bytes32) public jobMandateHash;

    /// @notice ReceiptRegistry wired once by the deployer (owner) after deployment.
    address public receiptRegistry;

    bytes32 public constant VERDICT_ACCEPT = bytes32("ACCEPT");
    bytes32 public constant VERDICT_REJECT = bytes32("REJECT");

    event JobCreated(
        uint256 indexed jobId,
        address indexed buyer,
        address indexed seller,
        address verifier,
        address token,
        uint256 totalAmount,
        bytes32 mandateHash
    );
    event JobFunded(uint256 indexed jobId, uint256 amount);
    event DeliverySubmitted(uint256 indexed jobId, uint256 indexed milestoneIdx, bytes32 deliveryHash);
    event MilestoneVerified(
        uint256 indexed jobId, uint256 indexed milestoneIdx, bool accepted, bytes32 rationaleHash
    );
    event MilestoneReleased(uint256 indexed jobId, uint256 indexed milestoneIdx, uint256 amount, address indexed seller);
    event MilestoneRefunded(uint256 indexed jobId, uint256 indexed milestoneIdx, uint256 amount, address indexed buyer);
    event ReceiptRegistrySet(address indexed registry);

    error OnlyBuyer();
    error OnlySeller();
    error OnlyVerifier();
    error JobNotFound();
    error AlreadyFunded();
    error NotFunded();
    error InvalidMilestone();
    error InvalidStatus(MilestoneStatus status);
    error DeadlinePassed();
    error DeadlineNotPassed();
    error RegistryNotSet();
    error RegistryAlreadySet();
    error EmptyMilestones();
    error ZeroAmount();
    error ZeroAddress();
    error DeadlineInPast();

    constructor() Ownable(msg.sender) {}

    /// @notice One-time wiring of the ReceiptRegistry (deployer only, after Registry is deployed).
    function setReceiptRegistry(address registry) external onlyOwner {
        if (receiptRegistry != address(0)) revert RegistryAlreadySet();
        if (registry == address(0)) revert ZeroAddress();
        receiptRegistry = registry;
        emit ReceiptRegistrySet(registry);
    }

    /// @notice Create a job. Returns the new jobId. Caller may be anyone (buyer agent creates it).
    function createJob(
        address buyer,
        address seller,
        address verifier,
        address token,
        MilestoneInput[] calldata _milestones
    ) external returns (uint256 jobId) {
        if (buyer == address(0) || seller == address(0) || verifier == address(0) || token == address(0)) {
            revert ZeroAddress();
        }
        if (_milestones.length == 0) revert EmptyMilestones();

        jobId = jobCount++;
        uint256 total;
        for (uint256 i = 0; i < _milestones.length; i++) {
            if (_milestones[i].amount == 0) revert ZeroAmount();
            if (_milestones[i].deadline <= block.timestamp) revert DeadlineInPast();
            total += _milestones[i].amount;
            milestones[jobId].push(
                Milestone({
                    amount: _milestones[i].amount,
                    criteriaHash: _milestones[i].criteriaHash,
                    deadline: _milestones[i].deadline,
                    status: MilestoneStatus.PENDING,
                    deliveryHash: bytes32(0),
                    rationaleHash: bytes32(0)
                })
            );
        }

        jobs[jobId] = Job({
            buyer: buyer,
            seller: seller,
            verifier: verifier,
            token: token,
            funded: false,
            totalAmount: total
        });

        // Deterministic mandate hash for this job (the HSP Payment Mandate identity):
        // binds job parties, token, milestones and chain. The service layer reads it via
        // jobMandateHash(jobId); the ReceiptRegistry records it per released milestone.
        bytes32 mandateHash = keccak256(
            abi.encode(jobId, buyer, seller, verifier, token, total, block.chainid)
        );
        jobMandateHash[jobId] = mandateHash;

        emit JobCreated(jobId, buyer, seller, verifier, token, total, mandateHash);
    }

    /// @notice Buyer funds the escrow with the full job total (buyer must approve() first).
    function fund(uint256 jobId) external nonReentrant {
        Job storage job = jobs[jobId];
        if (job.buyer == address(0)) revert JobNotFound();
        if (msg.sender != job.buyer) revert OnlyBuyer();
        if (job.funded) revert AlreadyFunded();

        job.funded = true;
        uint256 n = milestones[jobId].length;
        for (uint256 i = 0; i < n; i++) {
            milestones[jobId][i].status = MilestoneStatus.FUNDED;
        }
        IERC20(job.token).safeTransferFrom(msg.sender, address(this), job.totalAmount);
        emit JobFunded(jobId, job.totalAmount);
    }

    /// @notice Seller submits a delivery artifact hash for a milestone.
    function submitDelivery(uint256 jobId, uint256 milestoneIdx, bytes32 deliveryHash) external {
        Job storage job = jobs[jobId];
        if (job.buyer == address(0)) revert JobNotFound();
        if (msg.sender != job.seller) revert OnlySeller();
        Milestone storage m = _milestone(jobId, milestoneIdx);
        if (m.status != MilestoneStatus.FUNDED) revert InvalidStatus(m.status);
        if (block.timestamp > m.deadline) revert DeadlinePassed();

        m.deliveryHash = deliveryHash;
        m.status = MilestoneStatus.DELIVERED;
        emit DeliverySubmitted(jobId, milestoneIdx, deliveryHash);
    }

    /// @notice Verifier ACCEPTs or REJECTs a delivered milestone.
    ///         ACCEPT releases payment to the seller (+ records receipt); REJECT refunds the buyer.
    function verify(uint256 jobId, uint256 milestoneIdx, bool accept, bytes32 rationaleHash)
        external
        nonReentrant
    {
        Job storage job = jobs[jobId];
        if (job.buyer == address(0)) revert JobNotFound();
        if (msg.sender != job.verifier) revert OnlyVerifier();
        Milestone storage m = _milestone(jobId, milestoneIdx);
        if (m.status != MilestoneStatus.DELIVERED) revert InvalidStatus(m.status);
        if (block.timestamp > m.deadline) revert DeadlinePassed();

        m.rationaleHash = rationaleHash;
        emit MilestoneVerified(jobId, milestoneIdx, accept, rationaleHash);

        if (accept) {
            if (receiptRegistry == address(0)) revert RegistryNotSet();
            m.status = MilestoneStatus.RELEASED;
            IERC20(job.token).safeTransfer(job.seller, m.amount);
            emit MilestoneReleased(jobId, milestoneIdx, m.amount, job.seller);
            IReceiptRegistry(receiptRegistry).recordReceipt(
                jobId, milestoneIdx, jobMandateHash[jobId], m.amount, VERDICT_ACCEPT
            );
        } else {
            m.status = MilestoneStatus.REFUNDED;
            IERC20(job.token).safeTransfer(job.buyer, m.amount);
            emit MilestoneRefunded(jobId, milestoneIdx, m.amount, job.buyer);
        }
    }

    /// @notice Refund a milestone after its deadline. Callable by anyone once expired.
    ///         Covers FUNDED (never delivered) and DELIVERED (never verified) milestones.
    function refund(uint256 jobId, uint256 milestoneIdx) external nonReentrant {
        Job storage job = jobs[jobId];
        if (job.buyer == address(0)) revert JobNotFound();
        Milestone storage m = _milestone(jobId, milestoneIdx);
        if (m.status != MilestoneStatus.FUNDED && m.status != MilestoneStatus.DELIVERED) {
            revert InvalidStatus(m.status);
        }
        if (block.timestamp <= m.deadline) revert DeadlineNotPassed();

        m.status = MilestoneStatus.REFUNDED;
        IERC20(job.token).safeTransfer(job.buyer, m.amount);
        emit MilestoneRefunded(jobId, milestoneIdx, m.amount, job.buyer);
    }

    // ---- views ----

    function getJob(uint256 jobId)
        external
        view
        returns (address buyer, address seller, address verifier, address token, bool funded, uint256 totalAmount)
    {
        Job storage job = jobs[jobId];
        return (job.buyer, job.seller, job.verifier, job.token, job.funded, job.totalAmount);
    }

    function getMilestone(uint256 jobId, uint256 milestoneIdx)
        external
        view
        returns (
            uint256 amount,
            bytes32 criteriaHash,
            uint256 deadline,
            MilestoneStatus status,
            bytes32 deliveryHash,
            bytes32 rationaleHash
        )
    {
        Milestone storage m = _milestone(jobId, milestoneIdx);
        return (m.amount, m.criteriaHash, m.deadline, m.status, m.deliveryHash, m.rationaleHash);
    }

    function milestoneCount(uint256 jobId) external view returns (uint256) {
        return milestones[jobId].length;
    }

    function _milestone(uint256 jobId, uint256 milestoneIdx) internal view returns (Milestone storage) {
        if (milestoneIdx >= milestones[jobId].length) revert InvalidMilestone();
        return milestones[jobId][milestoneIdx];
    }
}
