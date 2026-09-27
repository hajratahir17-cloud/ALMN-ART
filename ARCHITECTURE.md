# Architecture

How Aluminium ART's pieces fit together, and why the design is shaped
the way it is.

## The core problem

A token that claims to be backed by physical aluminium needs three
things a plain SPL token can't give you:

1. A hard limit on supply tied to something outside the chain (the
   physical reserve) - not just a mint authority's good intentions.
2. A way to restrict who can hold and transfer the token, without
   building a whole separate permissioning system.
3. A way for compliance to seize tokens from a specific wallet when
   legally required, even when that wallet is uncooperative or its
   normal transfer permissions have been revoked.

Token-2022's extensions - specifically **Transfer Hook** and **Permanent
Delegate** - make all three possible without forking the token program
itself. The `aluminium-art` Anchor program is the logic that sits behind
those extension points.

## On-chain accounts

| Account | Seeds | Purpose |
|---|---|---|
| `Config` | `["config", mint]` | Compliance authority, Permanent Delegate pubkey, per-transaction cap |
| `Reserve` | `["reserve", mint]` | `grams_committed` (physical backing), `grams_issued` (tokens minted), lot ID, assay reference |
| `Allowlist` | `["allow", mint, owner]` | One per wallet: whether that wallet is KYC-verified |
| `Velocity` | `["vel", mint, owner]` | One per wallet: rolling 24h window start + amount transferred in that window |
| Mint authority PDA | `["mint-authority", mint]` | Holds the mint's `MintTokens` authority - no wallet can mint directly |
| Extra Account Meta List | `["extra-account-metas", mint]` | Token-2022's standard Transfer Hook account-resolution list |

Every account is scoped per-mint (seeded by `mint`), so the same program
can back multiple independent token deployments without collision.

## Why the mint authority is a PDA, not a wallet

If a wallet held mint authority, the reserve check could always be
bypassed by minting directly through the SPL Token program, skipping our
program entirely. Handing mint authority to a PDA that only our program
can sign for means `mint_tokens` (and its `grams_issued <=
grams_committed` check) is the *only* path new tokens can ever take.

## The Transfer Hook: deny-by-default

Token-2022 calls `transfer_hook` on every transfer. The logic:

```
if signer == config.permanent_delegate:
    skip every other check   # compliance recall
else:
    require source wallet is KYC-verified
    require destination wallet is KYC-verified
    require amount <= per_tx_cap
    require amount + velocity_window_total <= implied daily limit
```

New token accounts default to **frozen** (`DefaultAccountState` extension)
so a wallet must be explicitly thawed and verified before it can hold
tokens at all - the system is deny-by-default, not allow-by-default with
exceptions bolted on.

### Why the Permanent Delegate bypass has to come first

If the delegate's recall transfer were subject to the same KYC check as
everyone else, it could never fire in the exact situations it exists
for - pulling tokens out of a wallet that was *just revoked* for a
compliance breach. The bypass is structurally first in the function, not
a special case handled after.

### Two independent "Permanent Delegate" concepts

This tripped up the evidence-generation run directly (see `RECALL.md` for
the full story): `config.permanent_delegate` (our program's own field)
and the mint's *native* Token-2022 `PermanentDelegate` extension
authority are two separate things that happen to need the same value.
Our program only checks the former; Token-2022 itself enforces the
latter. Get them out of sync and the delegate passes our check but
Token-2022 rejects the transfer anyway - the recall silently cannot work,
with no clear signal as to why. Both `create_aluminium_mint.ts` and
`scripts/evidence.ts` now wire the same keypair into both places.

## Self-CPI cannot work here, and why `fallback` exists instead

An earlier version of this program tried to have the mint's main
`declare_id!` program invoke itself via CPI from inside the transfer hook
dispatch. Solana's runtime does not reliably support a program invoking
itself this way. The fix: `fallback()` builds the `TransferHook` context
directly via `TransferHook::try_accounts()` and calls the hook logic as a
plain function, no CPI back into the same program ID required. This is
also why `TransferHook`'s account struct field order has to match the
*actual* runtime-supplied CPI account order exactly (empirically
determined via on-chain trace logging during development, not just
whatever order seemed logical) - Anchor does not reorder accounts to
match struct declaration order when accounts arrive via the Transfer
Hook interface rather than a normal instruction call.

## Frontend

`app/` is a Next.js app using `@solana/wallet-adapter-react` for real
wallet connections (not a mock). All three screens read live on-chain
state:

- **Balance** - the connected wallet's token balance and KYC status,
  fetched directly from its Associated Token Account and Allowlist PDA.
- **Transfer** - builds and sends a real
  `createTransferCheckedWithTransferHookInstruction`, shows the daily
  velocity limit pulled from the wallet's `Velocity` account, and maps
  every on-chain error to plain language via `lib/errors.ts` (see
  `evidence/` and the CI test suite for proof that every error string
  `errors.ts` matches is a string the program actually produces).
- **Proof of Reserve** - read-only, no wallet required: `grams_issued`
  vs `grams_committed` from the `Reserve` account, cross-checked against
  the mint's actual on-chain circulating supply.

## Testing strategy

Four test files, each targeting a distinct guarantee:

- `01-deny-path.ts` - every way a transfer *should* fail (frozen
  account, unverified wallet, revoked wallet, non-authority trying to
  verify someone).
- `02-caps.ts` - per-transaction cap and the 24h rolling velocity window,
  including window rollover.
- `03-reserve-invariant.ts` - randomized mint/transfer sequences,
  asserting `grams_issued <= grams_committed` never breaks.
- `04-authority.ts` - delegate recall end-to-end, and that tampering
  with authority relationships is rejected.

`scripts/evidence.ts` is a fifth, complementary layer: not a pass/fail
test suite but a full, reproducible run against a live cluster that
produces auditable artifacts (`evidence/`) - the difference between
"the tests pass" and "here is proof, with transaction signatures and raw
program logs, that the same guarantees hold on a real deployment."

