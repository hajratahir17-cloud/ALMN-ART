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

## One-time setup requirement, discovered via `tests/04-authority.ts`

Before the Permanent Delegate can ever successfully recall anything, its
own wallet must be run through `add_verified_wallet` once, exactly like a
normal user:

```ts
await program.methods.addVerifiedWallet()
  .accounts({ payer, authority: complianceAuthority, config, owner: permanentDelegate.publicKey, allowlist, velocity, systemProgram })
  .rpc();
```

This is **not** real KYC for the delegate — its `is_verified` flag is
never actually read during a recall (the bypass in `transfer_hook_logic`
returns before reaching that check). It's a structural requirement: when
the delegate signs a transfer, Token-2022 places the delegate's own
pubkey at the "owner" position in the hook's account list (not the token
account's real owner) - and `source_allowlist`/`source_velocity` are
derived from that same position. Anchor requires those accounts to exist
and deserialize correctly *before* the handler runs at all, regardless of
whether the bypass logic will ever read them. Skip this step and the
first real recall attempt fails with `AccountNotInitialized`, not a
silent bypass.

This is a known design gap, not a security issue (nothing is bypassed
that shouldn't be) - just an easy-to-miss operational prerequisite.
Fixing it properly (e.g. a dedicated delegate-only instruction path that
doesn't require these accounts at all) is a good candidate for hardening
before mainnet, but isn't required for correctness today.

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