# Compliance Recall Procedure

This document describes how the Permanent Delegate performs a compliance
recall — a legally authorized seizure of tokens from a wallet, independent
of that wallet's KYC/verification status.

## Why this exists

Normal transfers are blocked unless both the sender and receiver are
KYC-verified (see `transfer_hook` in `programs/aluminium-art/src/lib.rs`).
A compliance recall needs to work in exactly the cases where a normal
transfer wouldn't — for example, pulling tokens out of a wallet that has
just been revoked for a compliance breach. If the recall itself were
subject to the same KYC check, it could never fire in the cases that
actually need it.

To solve this, `transfer_hook` checks whether the transfer's signer
(`owner`) matches `config.permanent_delegate` and, if so, skips every
other check (KYC, per-tx cap, velocity window) entirely:

```rust
if accounts.owner.key() == config.permanent_delegate {
    msg!("Permanent Delegate recall - compliance checks bypassed");
    return Ok(());
}
```

The Permanent Delegate is set once, in `initialize_config`, and should be
the Squads multisig — never a single signer — so no one person can
unilaterally recall funds.

## The recall sequence: thaw -> transfer -> freeze

Token-2022's `DefaultAccountState` extension freezes every new token
account by default (see `create_aluminium_mint.ts` /
`initialize_extra_account_meta_list` setup). A frozen account can't be
debited at all, including by the Permanent Delegate — Token-2022 enforces
the freeze at the protocol level regardless of who's signing. So a recall
is always three steps, in this order:

### 1. Thaw the target account

```bash
spl-token thaw <TOKEN_ACCOUNT> --owner <PERMANENT_DELEGATE_KEYPAIR_OR_MULTISIG> \
  --url devnet --program-2022
```

The freeze authority (set at mint creation, `issuer.publicKey` in
`create_aluminium_mint.ts`) must sign this. In production this should
also route through the Squads multisig.

### 2. Transfer the tokens out, signed by the Permanent Delegate

This is a normal `TransferChecked` (with transfer-hook account
resolution), but signed by the Permanent Delegate's key instead of the
account owner's:

```ts
const ix = await createTransferCheckedWithTransferHookInstruction(
  connection,
  targetTokenAccount,      // the wallet being recalled from
  mint,
  recoveryTokenAccount,    // where the recalled tokens go (custody/treasury)
  permanentDelegate.publicKey,  // signer - NOT the wallet owner
  amount,
  decimals,
  [],
  "confirmed",
  TOKEN_2022_PROGRAM_ID
);
```

Because `owner.key() == config.permanent_delegate` inside `transfer_hook`,
this succeeds even though the target wallet may be unverified, revoked,
or over its normal velocity cap.

### 3. Re-freeze the account

```bash
spl-token freeze <TOKEN_ACCOUNT> --owner <FREEZE_AUTHORITY> \
  --url devnet --program-2022
```

Re-freezing afterward restores the default-deny state, so the wallet
can't receive or send anything further until compliance explicitly
re-verifies and re-thaws it.

## When to use this

- A wallet is revoked (`revoke_wallet`) for a compliance breach and its
  existing balance needs to be pulled back.
- A legal order (subpoena, court order, sanctions match) requires seizing
  tokens from a specific wallet.
- Redemption processing where tokens need to move from a user's wallet to
  the burn/redemption flow outside the user's own signature.

## What this does NOT bypass

- The freeze itself (Step 1 is mandatory if the target account is
  frozen — which, by default, every account is).
- Reserve accounting — a recall moves existing tokens, it does not mint
  new ones, so `Reserve.grams_issued` is unaffected.
- The requirement that `config.permanent_delegate` itself only be
  changed via re-running `initialize_config` under the compliance
  authority's control (there is currently no separate "update delegate"
  instruction - this is worth adding before mainnet if the delegate
  needs to rotate without redeploying).
