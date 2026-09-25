// tests/03-reserve-invariant.ts
//
// Day 2 tests from the build plan - runs a sequence of randomised
// mint / burn / transfer operations and proves the reserve-backing
// invariant never breaks under any of them.
//
// Plan's pass criteria:
//   6. mint without a reserve record fails; mint beyond recorded grams fails
//   7. circulating_supply == reserve.grams_committed holds across the full
//      100-operation sequence
//
// NOTE on test 7's exact wording: in this program's actual design,
// grams_committed is a CEILING (how much real aluminium backs the token),
// not a target that's always fully minted - mint_tokens is allowed to mint
// any amount up to that ceiling, not forced to mint all of it immediately.
// So the literal equality "circulating_supply == grams_committed" would
// only hold by coincidence. The real structural invariant this program
// guarantees - and the one this file actually checks after every single
// operation - is:
//   (a) reserve.grams_issued never exceeds reserve.grams_committed
//   (b) the mint's real on-chain supply always exactly equals
//       reserve.grams_issued (our internal counter never drifts from
//       on-chain reality)
// That is the meaningful version of "supply matches the reserve record"
// for this design, and is what test 7 below verifies.

import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  ExtensionType,
  createInitializeMintInstruction,
  createInitializeTransferHookInstruction,
  createInitializePermanentDelegateInstruction,
  createInitializeDefaultAccountStateInstruction,
  createInitializeMetadataPointerInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedWithTransferHookInstruction,
  createBurnCheckedInstruction,
  AuthorityType,
  getMintLen,
  AccountState,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  thawAccount,
  getAccount,
  getMint,
} from "@solana/spl-token";
import {
  createInitializeInstruction as createInitializeMetadataInstruction,
  pack,
  TokenMetadata,
} from "@solana/spl-token-metadata";
import { assert } from "chai";

function errText(err: any): string {
  const logs: string[] = err?.transactionLogs || err?.logs || [];
  return String(err) + "\n" + logs.join("\n");
}

describe("03 - reserve invariant under randomised operations", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.AluminiumArt as Program;
  const connection = provider.connection;
  const programId = program.programId;
  const decimals = 6;
  const issuer = (provider.wallet as anchor.Wallet).payer;

  // Generous cap so this file's random transfers never hit CapExceeded -
  // that logic is 02-caps.ts's job. This file only exercises reserve math.
  const PER_TX_CAP = new anchor.BN(1_000_000_000);
  const GRAMS_COMMITTED = new anchor.BN(500_000_000); // 500 grams ceiling

  let mint: PublicKey;
  let configPda: PublicKey;
  let reservePda: PublicKey;
  let mintAuthorityPda: PublicKey;
  let extraAccountMetaListPda: PublicKey;
  let walletA: Keypair, walletB: Keypair, ataA: PublicKey, ataB: PublicKey;

  async function assertInvariant() {
    const reserve = await program.account.reserve.fetch(reservePda);
    assert.isTrue(
      reserve.gramsIssued.lte(reserve.gramsCommitted),
      `grams_issued (${reserve.gramsIssued}) exceeded grams_committed (${reserve.gramsCommitted})`
    );

    // getMint can briefly lag one commitment level behind the transaction
    // that just landed (rpc() confirms at the provider's own commitment,
    // which isn't necessarily "confirmed" the instant it returns) - retry
    // briefly instead of reading exactly once, rather than racing it.
    let mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    for (let attempt = 0; attempt < 10 && mintInfo.supply.toString() !== reserve.gramsIssued.toString(); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    }
    assert.strictEqual(
      mintInfo.supply.toString(),
      reserve.gramsIssued.toString(),
      `on-chain mint supply (${mintInfo.supply}) drifted from reserve.grams_issued (${reserve.gramsIssued})`
    );
  }

  before(async () => {
    const mintKeypair = Keypair.generate();
    mint = mintKeypair.publicKey;

    [mintAuthorityPda] = PublicKey.findProgramAddressSync([Buffer.from("mint-authority"), mint.toBuffer()], programId);
    [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config"), mint.toBuffer()], programId);
    [reservePda] = PublicKey.findProgramAddressSync([Buffer.from("reserve"), mint.toBuffer()], programId);
    [extraAccountMetaListPda] = PublicKey.findProgramAddressSync([Buffer.from("extra-account-metas"), mint.toBuffer()], programId);

    const metadata: TokenMetadata = {
      mint, name: "Reserve Invariant Test", symbol: "RIT", uri: "https://example.com/rit.json", additionalMetadata: [],
    };
    const extensions = [
      ExtensionType.TransferHook, ExtensionType.PermanentDelegate,
      ExtensionType.DefaultAccountState, ExtensionType.MetadataPointer,
    ];
    const mintLen = getMintLen(extensions);
    const metadataLen = pack(metadata).length + 4;
    const lamports = await connection.getMinimumBalanceForRentExemption(mintLen + metadataLen);

    await sendAndConfirmTransaction(connection, new Transaction().add(
      SystemProgram.createAccount({ fromPubkey: issuer.publicKey, newAccountPubkey: mint, space: mintLen, lamports, programId: TOKEN_2022_PROGRAM_ID }),
      createInitializeMetadataPointerInstruction(mint, issuer.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      createInitializeTransferHookInstruction(mint, issuer.publicKey, programId, TOKEN_2022_PROGRAM_ID),
      createInitializePermanentDelegateInstruction(mint, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
      createInitializeDefaultAccountStateInstruction(mint, AccountState.Frozen, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mint, decimals, issuer.publicKey, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
      createInitializeMetadataInstruction({ programId: TOKEN_2022_PROGRAM_ID, metadata: mint, updateAuthority: issuer.publicKey, mint, mintAuthority: issuer.publicKey, name: metadata.name, symbol: metadata.symbol, uri: metadata.uri })
    ), [issuer, mintKeypair]);

    await sendAndConfirmTransaction(connection, new Transaction().add(
      createSetAuthorityInstruction(mint, issuer.publicKey, AuthorityType.MintTokens, mintAuthorityPda, [], TOKEN_2022_PROGRAM_ID)
    ), [issuer]);

    await program.methods.initializeConfig(issuer.publicKey, issuer.publicKey, PER_TX_CAP)
      .accounts({ payer: issuer.publicKey, mint, config: configPda, mintAuthority: mintAuthorityPda, systemProgram: SystemProgram.programId }).rpc();

    await program.methods.initializeReserve(new anchor.BN(1), new Array(32).fill(0), GRAMS_COMMITTED)
      .accounts({ payer: issuer.publicKey, authority: issuer.publicKey, mint, config: configPda, reserve: reservePda, systemProgram: SystemProgram.programId }).rpc();

    await program.methods.initializeExtraAccountMetaList()
      .accounts({ payer: issuer.publicKey, extraAccountMetaList: extraAccountMetaListPda, mint, systemProgram: SystemProgram.programId }).rpc();

    walletA = Keypair.generate();
    walletB = Keypair.generate();
    await sendAndConfirmTransaction(connection, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletA.publicKey, lamports: 0.05e9 }),
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletB.publicKey, lamports: 0.05e9 })
    ), [issuer]);

    ataA = getAssociatedTokenAddressSync(mint, walletA.publicKey, false, TOKEN_2022_PROGRAM_ID);
    ataB = getAssociatedTokenAddressSync(mint, walletB.publicKey, false, TOKEN_2022_PROGRAM_ID);
    await sendAndConfirmTransaction(connection, new Transaction().add(
      createAssociatedTokenAccountInstruction(issuer.publicKey, ataA, walletA.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(issuer.publicKey, ataB, walletB.publicKey, mint, TOKEN_2022_PROGRAM_ID)
    ), [issuer]);
    await thawAccount(connection, issuer, ataA, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
    await thawAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);

    const [allowlistA] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId);
    const [allowlistB] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId);
    const [velocityA] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId);
    const [velocityB] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId);

    for (const [owner, allowlist, velocity] of [
      [walletA.publicKey, allowlistA, velocityA],
      [walletB.publicKey, allowlistB, velocityB],
    ] as [PublicKey, PublicKey, PublicKey][]) {
      await program.methods.addVerifiedWallet()
        .accounts({ payer: issuer.publicKey, authority: issuer.publicKey, config: configPda, owner, allowlist, velocity, systemProgram: SystemProgram.programId })
        .rpc();
    }
  });

  it("mint without any reserve record fails", async () => {
    // A mint whose Reserve PDA was never initialized - initializeReserve
    // simply never gets called for this second mint, so the reserve
    // account doesn't exist, and mint_tokens must fail closed.
    const mintKeypair2 = Keypair.generate();
    const mint2 = mintKeypair2.publicKey;
    const [mintAuthorityPda2] = PublicKey.findProgramAddressSync([Buffer.from("mint-authority"), mint2.toBuffer()], programId);
    const [configPda2] = PublicKey.findProgramAddressSync([Buffer.from("config"), mint2.toBuffer()], programId);
    const [reservePda2] = PublicKey.findProgramAddressSync([Buffer.from("reserve"), mint2.toBuffer()], programId);

    const mintLen = getMintLen([ExtensionType.TransferHook, ExtensionType.PermanentDelegate, ExtensionType.DefaultAccountState, ExtensionType.MetadataPointer]);
    const lamports = await connection.getMinimumBalanceForRentExemption(mintLen + 200);
    await sendAndConfirmTransaction(connection, new Transaction().add(
      SystemProgram.createAccount({ fromPubkey: issuer.publicKey, newAccountPubkey: mint2, space: mintLen, lamports, programId: TOKEN_2022_PROGRAM_ID }),
      createInitializeMetadataPointerInstruction(mint2, issuer.publicKey, mint2, TOKEN_2022_PROGRAM_ID),
      createInitializeTransferHookInstruction(mint2, issuer.publicKey, programId, TOKEN_2022_PROGRAM_ID),
      createInitializePermanentDelegateInstruction(mint2, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
      createInitializeDefaultAccountStateInstruction(mint2, AccountState.Frozen, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mint2, decimals, issuer.publicKey, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
    ), [issuer, mintKeypair2]);
    await sendAndConfirmTransaction(connection, new Transaction().add(
      createSetAuthorityInstruction(mint2, issuer.publicKey, AuthorityType.MintTokens, mintAuthorityPda2, [], TOKEN_2022_PROGRAM_ID)
    ), [issuer]);
    await program.methods.initializeConfig(issuer.publicKey, issuer.publicKey, PER_TX_CAP)
      .accounts({ payer: issuer.publicKey, mint: mint2, config: configPda2, mintAuthority: mintAuthorityPda2, systemProgram: SystemProgram.programId }).rpc();

    try {
      await program.methods.mintTokens(new anchor.BN(1_000_000))
        .accounts({
          authority: issuer.publicKey, mint: mint2, config: configPda2, reserve: reservePda2,
          mintAuthority: mintAuthorityPda2, destination: ataA, tokenProgram: TOKEN_2022_PROGRAM_ID,
        }).rpc();
      assert.fail("Expected mint_tokens to fail without an initialized Reserve account");
    } catch (err) {
      assert.include(errText(err), "AccountNotInitialized", "Expected AccountNotInitialized error");
    }
  });

  it("mint beyond the recorded grams fails", async () => {
    try {
      await program.methods.mintTokens(GRAMS_COMMITTED.add(new anchor.BN(1)))
        .accounts({
          authority: issuer.publicKey, mint, config: configPda, reserve: reservePda,
          mintAuthority: mintAuthorityPda, destination: ataA, tokenProgram: TOKEN_2022_PROGRAM_ID,
        }).rpc();
      assert.fail("Expected mint beyond grams_committed to fail");
    } catch (err) {
      assert.include(errText(err), "ReserveExceeded", "Expected ReserveExceeded error");
    }
    await assertInvariant();
  });

  it("invariant holds across 100 randomised mint / burn / transfer operations", async function () {
    this.timeout(180_000);

    for (let i = 0; i < 100; i++) {
      const balanceA = (await getAccount(connection, ataA, "confirmed", TOKEN_2022_PROGRAM_ID)).amount;
      const roll = Math.random();

      if (roll < 0.5 || balanceA === BigInt(0)) {
        // ---- MINT ----
        const reserve = await program.account.reserve.fetch(reservePda);
        const headroom = reserve.gramsCommitted.sub(reserve.gramsIssued);
        const amount = new anchor.BN(Math.floor(Math.random() * 20_000_000) + 1_000_000); // 1-20 grams

        if (amount.gt(headroom)) {
          // Expected to fail - reserve doesn't have room for this amount.
          try {
            await program.methods.mintTokens(amount)
              .accounts({
                authority: issuer.publicKey, mint, config: configPda, reserve: reservePda,
                mintAuthority: mintAuthorityPda, destination: ataA, tokenProgram: TOKEN_2022_PROGRAM_ID,
              }).rpc();
            assert.fail(`op ${i}: expected mint of ${amount} to exceed headroom ${headroom} and fail`);
          } catch (err) {
            assert.include(errText(err), "ReserveExceeded");
          }
        } else {
          await program.methods.mintTokens(amount)
            .accounts({
              authority: issuer.publicKey, mint, config: configPda, reserve: reservePda,
              mintAuthority: mintAuthorityPda, destination: ataA, tokenProgram: TOKEN_2022_PROGRAM_ID,
            }).rpc();
        }
      } else if (roll < 0.75) {
        // ---- BURN + record the redemption ----
        const burnAmount = new anchor.BN(
          Math.min(Number(balanceA), Math.floor(Math.random() * 10_000_000) + 1)
        );
        const burnIx = createBurnCheckedInstruction(
          ataA, mint, walletA.publicKey, BigInt(burnAmount.toString()), decimals, [], TOKEN_2022_PROGRAM_ID
        );
        await sendAndConfirmTransaction(connection, new Transaction().add(burnIx), [walletA]);
        await program.methods.recordRedemption(burnAmount)
          .accounts({ authority: issuer.publicKey, config: configPda, reserve: reservePda })
          .rpc();
      } else {
        // ---- TRANSFER (doesn't touch the reserve at all - proves
        // transfers can't accidentally corrupt the invariant either) ----
        const transferAmount = new anchor.BN(
          Math.min(Number(balanceA), Math.floor(Math.random() * 5_000_000) + 1)
        );
        const ix = await createTransferCheckedWithTransferHookInstruction(
          connection, ataA, mint, ataB, walletA.publicKey,
          BigInt(transferAmount.toString()), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
        );
        await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
      }

      await assertInvariant();
    }
  });
});
