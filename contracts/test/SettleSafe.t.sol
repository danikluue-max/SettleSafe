// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MilestoneEscrow} from "../src/MilestoneEscrow.sol";
import {ReceiptRegistry} from "../src/ReceiptRegistry.sol";

contract SettleSafeTest is Test {
    MockUSDC public usdc;
    MilestoneEscrow public escrow;
    ReceiptRegistry public registry;

    address public deployer = makeAddr("deployer");
    address public buyer = makeAddr("buyer");
    address public seller = makeAddr("seller");
    address public verifier = makeAddr("verifier");
    address public stranger = makeAddr("stranger");

    uint256 public constant MILESTONE_AMT = 1_000_000; // 1 mUSDC (6 decimals)
    uint256 public constant TOTAL = 2_000_000; // 2 milestones

    bytes32 constant CRITERIA_1 = keccak256("milestone 1 criteria");
    bytes32 constant CRITERIA_2 = keccak256("milestone 2 criteria");

    function setUp() public {
        vm.startPrank(deployer);
        usdc = new MockUSDC();
        escrow = new MilestoneEscrow();
        registry = new ReceiptRegistry(address(escrow));
        escrow.setReceiptRegistry(address(registry));
        vm.stopPrank();

        // deployer mints 1000 mUSDC to buyer
        vm.prank(deployer);
        usdc.mint(buyer, 1_000_000_000);
    }

    function _milestones(uint256 deadlineOffset)
        internal
        view
        returns (MilestoneEscrow.MilestoneInput[] memory ms)
    {
        ms = new MilestoneEscrow.MilestoneInput[](2);
        ms[0] = MilestoneEscrow.MilestoneInput({
            amount: MILESTONE_AMT,
            criteriaHash: CRITERIA_1,
            deadline: block.timestamp + deadlineOffset
        });
        ms[1] = MilestoneEscrow.MilestoneInput({
            amount: MILESTONE_AMT,
            criteriaHash: CRITERIA_2,
            deadline: block.timestamp + deadlineOffset
        });
    }

    /// @dev Creates + funds a 2-milestone job; returns jobId.
    function _fundedJob() internal returns (uint256 jobId) {
        jobId = escrow.createJob(buyer, seller, verifier, address(usdc), _milestones(1 days));
        vm.startPrank(buyer);
        usdc.approve(address(escrow), TOTAL);
        escrow.fund(jobId);
        vm.stopPrank();
    }

    // ---------- happy path ----------

    function testHappyPath_ReleaseBothMilestones() public {
        uint256 jobId = _fundedJob();
        assertEq(usdc.balanceOf(address(escrow)), TOTAL);
        assertEq(usdc.balanceOf(buyer), 1_000_000_000 - TOTAL);

        // milestone 0: deliver -> verify ACCEPT -> release
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("delivery m0"));
        vm.prank(verifier);
        escrow.verify(jobId, 0, true, keccak256("looks good"));
        assertEq(usdc.balanceOf(seller), MILESTONE_AMT);
        assertTrue(registry.hasReceipt(jobId, 0));
        assertEq(registry.receiptCount(), 1);
        ReceiptRegistry.Receipt memory r = registry.getReceipt(jobId, 0);
        assertEq(r.amount, MILESTONE_AMT);
        assertEq(r.verifierDecision, bytes32("ACCEPT"));
        assertEq(r.mandateHash, escrow.jobMandateHash(jobId));

        // milestone 1: same
        vm.prank(seller);
        escrow.submitDelivery(jobId, 1, keccak256("delivery m1"));
        vm.prank(verifier);
        escrow.verify(jobId, 1, true, keccak256("approved"));
        assertEq(usdc.balanceOf(seller), TOTAL);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(registry.receiptCount(), 2);

        (, , , MilestoneEscrow.MilestoneStatus s0, , ) = escrow.getMilestone(jobId, 0);
        (, , , MilestoneEscrow.MilestoneStatus s1, , ) = escrow.getMilestone(jobId, 1);
        assertEq(uint256(s0), uint256(MilestoneEscrow.MilestoneStatus.RELEASED));
        assertEq(uint256(s1), uint256(MilestoneEscrow.MilestoneStatus.RELEASED));
    }

    // ---------- reject -> refund ----------

    function testReject_RefundsBuyer() public {
        uint256 jobId = _fundedJob();
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("garbage delivery"));
        vm.prank(verifier);
        escrow.verify(jobId, 0, false, keccak256("does not meet criteria"));

        assertEq(usdc.balanceOf(buyer), 1_000_000_000 - TOTAL + MILESTONE_AMT);
        assertEq(usdc.balanceOf(address(escrow)), MILESTONE_AMT);
        assertFalse(registry.hasReceipt(jobId, 0)); // no receipt on reject
        (, , , MilestoneEscrow.MilestoneStatus s0, , ) = escrow.getMilestone(jobId, 0);
        assertEq(uint256(s0), uint256(MilestoneEscrow.MilestoneStatus.REFUNDED));
    }

    // ---------- double actions revert ----------

    function testDoubleRelease_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
        vm.prank(verifier);
        escrow.verify(jobId, 0, true, keccak256("ok"));
        vm.prank(verifier);
        vm.expectRevert(
            abi.encodeWithSelector(MilestoneEscrow.InvalidStatus.selector, MilestoneEscrow.MilestoneStatus.RELEASED)
        );
        escrow.verify(jobId, 0, true, keccak256("again"));
    }

    function testDoubleFund_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(buyer);
        vm.expectRevert(MilestoneEscrow.AlreadyFunded.selector);
        escrow.fund(jobId);
    }

    function testDoubleRefund_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.warp(block.timestamp + 2 days);
        escrow.refund(jobId, 0);
        vm.expectRevert(
            abi.encodeWithSelector(MilestoneEscrow.InvalidStatus.selector, MilestoneEscrow.MilestoneStatus.REFUNDED)
        );
        escrow.refund(jobId, 0);
    }

    // ---------- wrong callers revert ----------

    function testFundByNonBuyer_Reverts() public {
        uint256 jobId = escrow.createJob(buyer, seller, verifier, address(usdc), _milestones(1 days));
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.OnlyBuyer.selector);
        escrow.fund(jobId);
    }

    function testSubmitByNonSeller_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(buyer);
        vm.expectRevert(MilestoneEscrow.OnlySeller.selector);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
        vm.prank(verifier);
        vm.expectRevert(MilestoneEscrow.OnlySeller.selector);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
    }

    function testVerifyByNonVerifier_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
        vm.prank(seller);
        vm.expectRevert(MilestoneEscrow.OnlyVerifier.selector);
        escrow.verify(jobId, 0, true, keccak256("ok"));
        vm.prank(buyer);
        vm.expectRevert(MilestoneEscrow.OnlyVerifier.selector);
        escrow.verify(jobId, 0, true, keccak256("ok"));
    }

    function testVerifyBeforeDelivery_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(verifier);
        vm.expectRevert(
            abi.encodeWithSelector(MilestoneEscrow.InvalidStatus.selector, MilestoneEscrow.MilestoneStatus.FUNDED)
        );
        escrow.verify(jobId, 0, true, keccak256("ok"));
    }

    function testFundWithoutApproval_Reverts() public {
        uint256 jobId = escrow.createJob(buyer, seller, verifier, address(usdc), _milestones(1 days));
        vm.prank(buyer);
        vm.expectRevert();
        escrow.fund(jobId);
    }

    // ---------- deadline expiry ----------

    function testDeadlineExpiry_RefundByAnyone() public {
        uint256 jobId = _fundedJob();
        uint256 buyerBefore = usdc.balanceOf(buyer);
        vm.warp(block.timestamp + 2 days);
        // stranger (anyone) can trigger the refund after deadline
        vm.prank(stranger);
        escrow.refund(jobId, 0);
        assertEq(usdc.balanceOf(buyer), buyerBefore + MILESTONE_AMT);
        // delivered-but-unverified milestone also refundable after deadline
        // (milestone 1 was never delivered; refund it too)
        escrow.refund(jobId, 1);
        assertEq(usdc.balanceOf(buyer), buyerBefore + TOTAL);
    }

    function testRefundBeforeDeadline_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.expectRevert(MilestoneEscrow.DeadlineNotPassed.selector);
        escrow.refund(jobId, 0);
    }

    function testVerifyAfterDeadline_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
        vm.warp(block.timestamp + 2 days);
        vm.prank(verifier);
        vm.expectRevert(MilestoneEscrow.DeadlinePassed.selector);
        escrow.verify(jobId, 0, true, keccak256("too late"));
    }

    function testSubmitAfterDeadline_Reverts() public {
        uint256 jobId = _fundedJob();
        vm.warp(block.timestamp + 2 days);
        vm.prank(seller);
        vm.expectRevert(MilestoneEscrow.DeadlinePassed.selector);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
    }

    // ---------- registry guards ----------

    function testRecordReceipt_OnlyEscrow() public {
        vm.prank(stranger);
        vm.expectRevert();
        registry.recordReceipt(0, 0, bytes32("m"), 1, bytes32("ACCEPT"));
    }

    function testRecordReceipt_DuplicateReverts() public {
        uint256 jobId = _fundedJob();
        vm.prank(seller);
        escrow.submitDelivery(jobId, 0, keccak256("d"));
        vm.prank(verifier);
        escrow.verify(jobId, 0, true, keccak256("ok"));
        // escrow itself cannot record twice for the same milestone
        // (compute mandateHash BEFORE prank: prank is consumed by the next call)
        bytes32 mh = escrow.jobMandateHash(jobId);
        vm.prank(address(escrow));
        vm.expectRevert(ReceiptRegistry.ReceiptAlreadyExists.selector);
        registry.recordReceipt(jobId, 0, mh, MILESTONE_AMT, bytes32("ACCEPT"));
    }

    // ---------- MockUSDC ----------

    function testMockUSDC_MetadataAndMint() public view {
        assertEq(usdc.name(), "MockUSDC");
        assertEq(usdc.symbol(), "mUSDC");
        assertEq(usdc.decimals(), 6);
        assertEq(usdc.minter(), deployer);
        assertEq(usdc.totalSupply(), 1_000_000_000);
        assertEq(usdc.balanceOf(buyer), 1_000_000_000);
    }

    function testMockUSDC_MintOnlyMinter() public {
        vm.prank(stranger);
        vm.expectRevert(MockUSDC.OnlyMinter.selector);
        usdc.mint(stranger, 1);
    }

    function testMockUSDC_TransferWithAuthorization() public {
        uint256 buyerKey = 0xB0B;
        address buyer2 = vm.addr(buyerKey);
        vm.prank(deployer);
        usdc.mint(buyer2, 100_000);

        bytes32 nonce = bytes32(uint256(1));
        uint256 validAfter = 0;
        uint256 validBefore = block.timestamp + 1 hours;
        bytes32 digest = usdc.DOMAIN_SEPARATOR();
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
                buyer2,
                seller,
                50_000,
                validAfter,
                validBefore,
                nonce
            )
        );
        bytes32 eip712Digest = keccak256(abi.encodePacked("\x19\x01", digest, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerKey, eip712Digest);

        vm.prank(stranger); // anyone can submit the signed authorization (gasless for buyer)
        usdc.transferWithAuthorization(buyer2, seller, 50_000, validAfter, validBefore, nonce, v, r, s);
        assertEq(usdc.balanceOf(seller), 50_000);
        assertTrue(usdc.authorizationState(buyer2, nonce));

        // replay with the same nonce reverts
        vm.expectRevert(MockUSDC.AuthorizationAlreadyUsed.selector);
        usdc.transferWithAuthorization(buyer2, seller, 50_000, validAfter, validBefore, nonce, v, r, s);
    }

    function testMockUSDC_TransferWithAuthorizationExpired_Reverts() public {
        uint256 buyerKey = 0xB0B;
        address buyer2 = vm.addr(buyerKey);
        vm.prank(deployer);
        usdc.mint(buyer2, 100_000);
        bytes32 nonce = bytes32(uint256(2));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            buyerKey,
            keccak256(
                abi.encodePacked(
                    "\x19\x01",
                    usdc.DOMAIN_SEPARATOR(),
                    keccak256(
                        abi.encode(
                            usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
                            buyer2,
                            seller,
                            1_000,
                            0,
                            block.timestamp - 1,
                            nonce
                        )
                    )
                )
            )
        );
        vm.expectRevert(MockUSDC.AuthorizationExpired.selector);
        usdc.transferWithAuthorization(buyer2, seller, 1_000, 0, block.timestamp - 1, nonce, v, r, s);
    }

    // ---------- job creation guards ----------

    function testCreateJob_ZeroAddressReverts() public {
        vm.expectRevert(MilestoneEscrow.ZeroAddress.selector);
        escrow.createJob(address(0), seller, verifier, address(usdc), _milestones(1 days));
    }

    function testCreateJob_EmptyMilestonesReverts() public {
        MilestoneEscrow.MilestoneInput[] memory empty = new MilestoneEscrow.MilestoneInput[](0);
        vm.expectRevert(MilestoneEscrow.EmptyMilestones.selector);
        escrow.createJob(buyer, seller, verifier, address(usdc), empty);
    }

    function testCreateJob_PastDeadlineReverts() public {
        MilestoneEscrow.MilestoneInput[] memory ms = new MilestoneEscrow.MilestoneInput[](1);
        ms[0] = MilestoneEscrow.MilestoneInput({
            amount: MILESTONE_AMT,
            criteriaHash: CRITERIA_1,
            deadline: block.timestamp
        });
        vm.expectRevert(MilestoneEscrow.DeadlineInPast.selector);
        escrow.createJob(buyer, seller, verifier, address(usdc), ms);
    }
}
