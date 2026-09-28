# How a Compliance Recall Works

**In one sentence:** this is how a compliance team can legally take tokens back from a wallet - for example, if a court order or sanctions match requires it - even if that wallet's normal permissions have already been switched off.

## Why a normal transfer rule wouldn't work here

Normally, both the sender and the receiver of a transfer have to be
identity-verified, or the transfer is blocked (see `transfer_hook` in
`programs/aluminium-art/src/lib.rs`). But a compliance recall needs to
work in exactly the situation where that rule would get in the way - for
example, pulling tokens out of a wallet the moment it's been flagged and
shut off. If the recall itself had to obey the same identity check, it
could never actually run when it's needed most.

So the code has a special first check: if the person signing the
transfer is the designated recall authority, every other check is
skipped entirely.

```rust
if accounts.owner.key() == config.permanent_delegate {
    msg!("Permanent Delegate recall - compliance checks bypassed");
    return Ok(());
}
```

This authority is set once, when the system is configured, and is meant
to be a multi-signature wallet - several trusted people who all have to
agree - never a single person acting alone.

## A mistake we found: two settings that both need to say the same thing

There turn out to be two separate places that both control "who can do a
recall," and they have to be set to the exact same key, or recalls
silently fail:

1. **Our own program's setting** (`config.permanent_delegate`) - this is
   what our code checks to decide whether to skip the normal rules.
2. **A separate, built-in Token-2022 setting** - this is what the
   underlying Solana token standard checks to decide whether that key is
   actually *allowed* to move someone else's tokens at all, completely
   independent of our own program.

Our program only controls #1. If #2 is set to a different key, the
recall authority passes our program's check but gets rejected by the
token standard itself - and the error message gives no hint that this
mismatch was the reason. It looks identical to any other failed
transfer.

**Why this was easy to miss:** during earlier testing, the same test
wallet was accidentally used for both roles, so the mismatch could never
happen - both settings pointed at the same key by coincidence, not by
design. It only showed up once we tested with a genuinely separate
recall-authority wallet, which is exactly how it's meant to be set up in
real use. We confirmed this by testing it directly, then fixed the setup
script (`create_aluminium_mint.ts`) so both settings are always wired to
the same key from the start.

**The rule going forward: whenever a new token is created, both of these
settings must be given the exact same key.**

## The three steps of an actual recall: unfreeze, move, refreeze

Every new wallet starts out frozen by default - it has to be explicitly
unlocked before it can hold or send tokens. A frozen wallet can't be
debited by anyone, including the recall authority; Solana enforces that
at the network level, no exceptions. So a recall is always three steps,
in this exact order:

### Step 1: Unfreeze the target wallet

```bash
spl-token thaw <TOKEN_ACCOUNT> --owner <RECALL_AUTHORITY> \
  --url devnet --program-2022
```

Whoever holds the "freeze authority" (set when the token was first
created) has to approve this step. In real use, this should also require
multiple people to sign off, not one person alone.

### Step 2: Move the tokens out, signed by the recall authority

This looks like an ordinary transfer, except it's signed by the recall
authority's key instead of the wallet owner's key:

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

Because the signer matches the recall authority, this goes through even
if the target wallet is unverified, has been revoked, or is over its
normal spending limit.

### Step 3: Refreeze the wallet

```bash
spl-token freeze <TOKEN_ACCOUNT> --owner <FREEZE_AUTHORITY> \
  --url devnet --program-2022
```

This puts the wallet back into its default locked state, so it can't
send or receive anything else until compliance deliberately re-verifies
and re-unlocks it.

## When this gets used

- A wallet has been shut off for a compliance issue, and its existing
  balance needs to be pulled back.
- A legal order - a subpoena, a court order, a sanctions match - requires
  seizing tokens from a specific wallet.
- Processing a redemption where tokens need to move out of a user's
  wallet into the burn/redemption process, without needing that user's
  own signature.

## Two setup steps that are easy to forget

**1. The recall authority's own wallet has to be verified once, in advance.**

```ts
await program.methods.addVerifiedWallet()
  .accounts({ payer, authority: complianceAuthority, config, owner: permanentDelegate.publicKey, allowlist, velocity, systemProgram })
  .rpc();
```

This is *not* real identity verification for the recall authority - its
verified status is never actually checked during a recall (the bypass
happens before that check would even run). It's a technical requirement:
the code needs certain records to already exist for the recall
authority, even though it never reads them during an actual recall.
Skip this step, and the very first real recall attempt fails with a
generic "account not initialized" error - not a helpful explanation, and
not a security problem either, just a confusing dead end.

**2. The wallet receiving the recalled tokens also has to be verified once, in advance.**

We only found this by testing an actual recall end-to-end: the same
technical requirement above also applies to whatever wallet is
*receiving* the recalled tokens (your custody or treasury wallet), not
just the recall authority itself. Skip this step and you get the exact
same confusing error, just for the receiving side instead. In a real
deployment this usually isn't an issue, since a custody wallet would
normally already be verified as part of normal setup - but it's very
easy to trip over while testing with a brand-new, throwaway wallet, and
the error gives no hint that the *receiving* wallet is what's missing.

Neither of these is a security problem - nothing is being bypassed that
shouldn't be. They're just two non-obvious setup steps that are easy to
miss, and worth simplifying before this goes into real production use.

## What a recall does NOT get around

- **The freeze step is still required** if the wallet is currently
  frozen - which, by default, every wallet is.
- **It doesn't affect the reserve count.** A recall just moves existing
  tokens around; it doesn't create new ones, so the "how much aluminium
  backs this" number is unaffected.
- **Changing who the recall authority is still requires reconfiguring
  the whole system** under the compliance authority's control - there's
  currently no separate, simpler way to just swap out that one key. This
  would be worth adding before this goes live for real, in case the
  recall authority ever needs to change without redeploying everything.

