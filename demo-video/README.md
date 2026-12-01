# SettleSafe — demo video

**Final file: [settlesafe-demo.mp4](sandbox://workspace/hsk-track2/demo-video/settlesafe-demo.mp4)**
1280×720, 30 fps, H.264 + AAC, **2 min 34 s (153.8 s)**, 6.4 MB.
English narration (Miles TTS, speed 90), 11 voice segments, no music.
Verified: frames checked at 10 timestamps (title card, hire, verifier, receipts,
fail card, REJECT checklist, dashboard proof, end card); audio present in every
narration window (mean −24…−28 dB); no narration collisions; longest silent
stretch ≈ 14 s, always over 3× fast-forwarded tx waits.

## What it shows (all real, live UI, chain 133 — no animation, no mocks)

1. **Happy path — Job #8** (2 milestones × 1 mUSDC, preset hire):
   buyer signs HSP mandate → createJob + approve + fund → seller delivers M1
   → verifier ACCEPT 5/5 → M1 RELEASED + on-chain receipt → same for M2 →
   job SETTLED.
2. **Failure path — Job #9** (1 milestone × 1 mUSDC, empty artifact):
   seller delivers empty artifact → verifier REJECT (4 checks failed) →
   buyer REFUNDED.
3. **Closing proof shot**: dashboard with Job #9 REFUNDED and Job #8 SETTLED,
   both milestones RELEASED, both receipts recorded.

Honest note spoken + on the end card: the HSP Coordinator is a **local,
protocol-compatible adapter** (organizer QA is Sepolia-pinned + IP-allowlist,
unreachable from the sandbox); settlement token is team-deployed **mock USDC**.
No live-HSP claim anywhere. No mainnet, no real funds.

## On-chain receipts (HSK testnet 133, explorer testnet-explorer.hskchain.net)

Job #8 — SETTLED (mandate 0x3254612586b73a4b7061635209c45ff60c765722ba0f8208194765be6aa6ba8b)
- createJob 0x4b4be7e4120fd16ded0a9a01b13b1ccd371749f13eb9769bc982d23a6eb92f03
- approve   0x546ae9ccd4c9db6c051cc11c3747578ab7a2c3190759764ed9b7d0be4f5489e1
- fund      0x671de827fa1a83718a58a3a374b708292d50e227142bf6274780657c0c7b8ec6
- M1 deliver 0xbcf074c519a4a1a5739a07a584f2481cba4f58a1491f327d6b6727fd0d273144
  (deliveryHash 0xe5349b6011998ee997bdabf84fbbbb0df855e2e83943cb8b045d6719ef951156)
- M1 verify (ACCEPT) 0x0661085937afcc93811c88b750c704e17b6ed02009cd5d714decf3c15abca242
- M2 deliver 0x8cdf8c1131515efba78e00103b73baea73d46d9a7eaa4de4e17b89c82
  (deliveryHash 0x7e6a59a600897f0abda0f4234a376a1061b005c457cb3cf5857996a59c23b8e0)
- M2 verify (ACCEPT) 0x261f229acf7896001bbb8d0251c5104431bf994ad92d27eed0eda44bb9d15cec

Job #9 — REFUNDED (mandate 0xb3dca3e0795e0bb5601efa9b42238570e273ee4f2a74dcec376202e4538940cc)
- createJob 0xbf9ef06fd4e437faf2649a5d717a945afd77519dc9e760dbb161637c9fd091f8
- approve   0x43eba4f2558ce9eabb468aa5ef5677f237d40161efd1d4c907eb296def4e579d
- fund      0xdc3bcd0230842135bc959f42f7a70887f3c57a8c77be9de4077a4a3f826e6527
- deliver (empty) 0xec47c610c2057ee3d30e5fa5c7a5dcebecf883f9bddb286b73b538ecca93c4c2
  (deliveryHash 0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470)
- verify (REJECT) 0x9f555271aa19b9b9304c68628ce582c469e0391a2740263bbabf7bc8cdb06248

Contracts: MockUSDC 0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36,
MilestoneEscrow 0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e,
ReceiptRegistry 0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02.

## How it was made

- Screen recording: Playwright (python, `~/workspace/.venv-cloak`, chromium-1255),
  headless, 1280×720, video capture. Drivers: `record-drive.py` (job 8 + job 9
  hire), `record-fail.py` (job 9 failure path), `/tmp/record-dash.py` (closing
  dashboard shot). Edit: `edit.py` (ffmpeg cut + 3× speed-up of tx waits,
  title cards, TTS narration mix) + `/tmp/patch-audio.py` (2 bridge lines).
- Narration script: `narration.txt` (final texts + anchors).
- Raw recordings + events logs: `raw/` (happy 287.96 s, fail 80.32 s, dash 52.44 s).
- Edit intermediates + manifest: `edit/`.

## Issues found while recording (for the parent — NOT fixed, video worked around them)

1. **UI artifact auto-guess is stale (real product bug).** In `service/ui/app.js`,
   `doDeliver` calls `refreshAll()` (which re-renders the verifier dropdown from
   the OLD artifact list) BEFORE `loadArtifacts()`, so the auto-guess misses the
   just-written artifact and the dropdown falls back to the first file —
   `demo-output/job-fail-m0.txt` (0 bytes). First recording take (job 6) verified
   M1 against that empty file → wrongly REJECTED on camera; job 6 ended
   "SETTLED (partial)". The video drivers select the artifact explicitly by name
   (`ui-<job>-m<idx>-*.txt`), so the shipped video is correct — but a judge
   clicking through the live UI could hit the same trap. Recommend fixing the
   order in `doDeliver` (loadArtifacts before refreshAll, or re-run the guess
   after it).
2. **Transcript-marker trap (driver-side, fixed).** Bare `"ACCEPT"` also matches the
   welcome message, and `"is now FUNDED"` matches earlier jobs — waits must use
   unique markers (`"checks passed"`, `"funds refunded"`, `"is now FUNDED"` +
   count-before/after). Fixed in the drivers; the shipped video used the fixed
   drivers (v3 + fail-only).
3. **Chromium cannot reach testnet-explorer.hskchain.net from the sandbox**
   (proxy `ERR_TUNNEL_CONNECTION_FAILED`; curl works). The planned explorer
   segment was dropped; on-chain proof in-video is the dashboard (tx links +
   receipt boxes). Explorer URLs are listed above for the submission text.
4. **UI refresh is slow under polling**: `/api/jobs` takes ~9 s and the UI polls
   every 6 s, so post-tx refreshes can hold buttons disabled 30 s+. The driver
   waits for buttons to re-enable (up to 150 s). Cosmetic; no impact on the video.
5. Leftover test state on-chain (harmless, testnet): jobs 0/1 FUNDED (4 mUSDC
   locked, pre-fix demo runs), job 6 SETTLED (partial), job 7 FUNDED (M2 still
   locked). Buyer balance after the video: 988 mUSDC, 0.0054 tHSK.
