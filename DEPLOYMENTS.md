# Where This Is Live

## Devnet (Solana's public test network - real network, fake money, safe for testing)

- **Program address:** `FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e`
  This is the unique address of the deployed program on the blockchain -
  think of it like a permanent web address, but for code running on
  Solana.
- **Upgrade authority:** `D34ETPwzMqyWvZ5xAERhd2ep1FEGtMgFwS7W5X8Q5CWZ`
  The wallet allowed to publish updates to this program. In production
  this should be a multi-signature wallet (multiple people required to
  approve), not a single person's key.
- **First deployed:** 2026-09-24
- **To check this yourself:**
  ```
  solana program show FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e --url devnet
  ```
  Anyone with the free Solana command-line tool can run this and see the
  program is really there, with no need to trust this document.

### What this live version actually does

- Won't let more tokens be created than there's aluminium to back them
- Keeps a per-wallet record of who has passed identity verification, and
  lets that be turned on or off
- Enforces a rolling 24-hour spending limit per wallet
- Lets a designated compliance authority recall tokens from any wallet
- Runs its own checks automatically on every single transfer

### What's actually been verified against this live version

- **`scripts/evidence.ts`** - a full real run covering the entire
  system, 19 separate steps, every one behaved exactly as expected. The
  proof (real transaction records) is saved in `evidence/lifecycle.json`.
- **`tests/01-deny-path.ts`** - 4 out of 4 tests confirming the system
  correctly *refuses* invalid actions:
  1. An old-style transfer (bypassing our extra checks) gets rejected
     outright
  2. Sending to a frozen wallet gets rejected
  3. Sending to a wallet that was never verified gets rejected
  4. Someone without permission trying to verify a wallet gets rejected;
     and once a wallet is un-verified, its next transfer gets rejected
     too
- **`tests/02-caps.ts`** - 3 out of 3 tests confirming the spending
  limits work correctly:
  1. A transfer of exactly the per-transaction limit succeeds
  2. A single transfer one unit over that limit is rejected
  3. Two transfers that individually fit the limit, but together exceed
     it within the same 24-hour window, get rejected on the second one
- **`tests/03-reserve-invariant.ts`** - 3 out of 3 tests confirming the
  token supply can never exceed the physical backing:
  1. Trying to create tokens with no reserve on record fails
  2. Trying to create more tokens than the recorded reserve allows fails
  3. The backing limit holds across 100 randomised mint / burn / transfer
     operations run back-to-back, not just in a single simple case
- **`tests/04-authority.ts`** - 3 out of 3 tests confirming the recall
  process and account security work correctly:
  1. A wallet's own owner cannot move its tokens once it's frozen and
     revoked - only a real recall can
  2. The recall authority successfully recovers tokens from that same
     frozen, revoked wallet using the full unfreeze -> move -> refreeze
     process
  3. A transfer built with a substituted/tampered verification record is
     rejected outright, not silently ignored

## Localnet (a private test copy running only on a developer's own computer)

Same program code, but redeployed fresh every time a developer starts a
local test session - there's no single permanent address for this one,
since it's rebuilt from scratch each time for quick local testing during
development.

