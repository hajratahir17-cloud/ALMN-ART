# Deployments

## Devnet

- **Program ID:** `FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e`
- **Upgrade authority:** `D34ETPwzMqyWvZ5xAERhd2ep1FEGtMgFwS7W5X8Q5CWZ`
- **Deployed:** 2026-09-24
- **Cluster:** `https://api.devnet.solana.com`
- **Verify:**
  ```
  solana program show FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e --url devnet
  ```

### What's live at this deployment

- Reserve-gated minting (`mint_tokens` checks `grams_issued <= grams_committed`)
- Per-wallet KYC allowlist (`add_verified_wallet` / `revoke_wallet`)
- Per-wallet rolling 24h velocity cap, enforced inside `transfer_hook`
- Permanent Delegate bypass for compliance recalls
- Transfer Hook wired into Token-2022 via `initialize_extra_account_meta_list`

### Verified working (localnet + devnet build, same source)

- `scripts/evidence.ts` - full lifecycle script against devnet, all 19 steps pass as expected (see evidence/lifecycle.json)
- `tests/01-deny-path.ts` - 4/4 named-error deny-path tests pass:
  1. Legacy (non-checked) `Transfer` rejected outright
  2. Frozen destination account rejected (`Account is frozen`)
  3. Never-verified wallet rejected (`AccountNotInitialized` on its Allowlist PDA)
  4. Non-authority `add_verified_wallet` rejected (`Unauthorized`); revoked wallet's next transfer rejected (`NotVerified`)

## Localnet

Same program, redeployed continuously during development. No persistent
address - re-deployed fresh each `solana-test-validator` session.
