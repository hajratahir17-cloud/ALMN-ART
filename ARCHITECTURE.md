# How This System Is Built

This explains how the pieces fit together, and why certain design
decisions were made - written so both a technical reviewer and someone
without a programming background can follow it.

## The problem this solves

A token that claims to represent real aluminium needs three things an
ordinary digital token doesn't have by default:

1. **A hard limit on how many tokens can exist**, tied to something real
   in the physical world - not just a promise from whoever controls the
   system.
2. **A way to restrict who can hold the token** to people who have
   actually passed identity checks, without building an entirely
   separate system to do it.
3. **A way for a compliance authority to recover tokens from a specific
   wallet** when legally required - even if that wallet's normal
   permissions have already been shut off.

Solana's Token-2022 standard has optional add-on features ("extensions")
that make all three possible without having to build a token system from
scratch. Two matter most here: **Transfer Hook** (lets us run our own
checks on every transfer) and **Permanent Delegate** (lets a designated
authority move tokens out of any wallet). The `aluminium-art` program is
the custom logic that sits behind those two features.

## The pieces of data the system keeps track of

| What it's called | What it stores | In plain terms |
|---|---|---|
| `Config` | The compliance authority, the recall authority, and the per-transaction spending limit | The "settings" for the whole system |
| `Reserve` | How much aluminium is committed as backing, and how many tokens have been issued so far | The scale that keeps supply honest |
| `Allowlist` | One per wallet - whether that wallet passed identity verification | The KYC record for each user |
| `Velocity` | One per wallet - how much they've sent in the current 24-hour window | The spending-limit tracker for each user |

Every one of these is tied to a specific token deployment, so the same
program code could run multiple independent tokens (aluminium, or
something else entirely) without them interfering with each other.

## Why only the program - not a person - can create new tokens

If a person or company wallet held the power to create new tokens
directly, the reserve check could simply be skipped by minting through
the ordinary token program instead of going through our rules. To
prevent that, the power to create new tokens is held by the program
itself (specifically, an address the program controls, not any person's
wallet). That means the reserve check is not optional - it is the *only*
door through which new tokens can be created.

## What happens on every single transfer

Every time someone tries to send tokens, this logic runs automatically,
before the transfer can complete:

```
If the sender is the designated compliance/recall authority:
    allow it immediately, skip every other check (this is the recall path)
Otherwise:
    require the sender to be identity-verified
    require the receiver to be identity-verified
    require the amount to be within the per-transaction limit
    require the amount to be within the rolling 24-hour limit
```

New wallets are frozen by default the moment they're created - a wallet
has to be explicitly unlocked and verified before it can hold or send
anything at all. The system defaults to "no," not "yes unless."

### Why the compliance bypass has to run first, not last

If a compliance recall had to pass the same identity checks as everyone
else, it could never actually work in the situation it exists for -
pulling tokens out of a wallet that has *just* been flagged and shut off
for a compliance problem. So that check is deliberately the very first
thing that runs, not a special case bolted on afterward.

### A mistake we found and fixed: two different "authorities" that must match

There turned out to be two separate things both informally called "the
Permanent Delegate" in this system - our own program's setting, and a
separate native setting built into the Token-2022 standard itself. Both
need to point at the exact same key. If they don't, the recall passes
our program's own check but gets silently rejected by the underlying
token standard anyway, with no obvious explanation why. We found this by
actually testing a real recall with genuinely separate keys (instead of
reusing the same test wallet for both roles, which had been accidentally
hiding the problem). Full details and the fix are in `RECALL.md`.

## The web app

The `app/` folder is a real, working website with three screens, all
connected to live data on the blockchain (not sample/fake data):

- **Balance** - shows the connected wallet's real token balance and
  whether it's verified, pulled directly from the blockchain.
- **Transfer** - lets a verified user send tokens to another verified
  wallet, shows their remaining daily limit, and translates any error
  into a plain sentence instead of a technical error code.
- **Proof of Reserve** - a public page, no wallet needed, showing how
  many tokens exist versus how much aluminium backs them, so anyone can
  independently check the numbers add up.

## How this is tested

Four separate automated test files, each focused on one guarantee:

- **Deny-path tests** - every way a transfer *should* fail (frozen
  wallet, unverified wallet, revoked wallet, someone without permission
  trying to verify others).
- **Spending-limit tests** - the per-transaction and 24-hour limits,
  including what happens when the 24-hour window rolls over.
- **Reserve-math tests** - random sequences of minting and transferring,
  checking the token supply never exceeds the backing, no matter what
  order things happen in.
- **Authority tests** - the full compliance recall process end-to-end,
  and that no one can tamper with who holds which authority.

On top of the automated tests, `scripts/evidence.ts` is a separate,
complementary check: not a pass/fail test, but a full real run against
the live network that produces evidence anyone can inspect afterward -
actual transaction records and logs, not just "the tests passed."

