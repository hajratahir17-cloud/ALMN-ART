// tests/02-caps.ts
//
// Day 2 tests from the build plan - per-transaction cap and rolling-window
// velocity checks, isolated from KYC/freeze logic (both wallets here are
// always verified and thawed).
//
// Plan's pass criteria:
//   5. transfer at cap succeeds, cap+1 reverts with a distinct error,
//      window rollover resets the counter
//
// NOTE on "window rollover resets the counter": the rolling window in
// transfer_hook_logic is a REAL 24 hours (VELOCITY_WINDOW_SECONDS = 86_400,
// hardcoded in lib.rs) checked against the validator's live Clock sysvar.
// There is no RPC call that can fast-forward a running validator's clock -
// that requires a different test harness (LiteSVM / BanksClient, which the
// plan itself lists separately as "Fast tests... keeps the suite runnable
// in CI all week" for exactly this reason). Waiting a real 24 hours inside
// a test suite isn't practical, so that specific assertion is written but
// marked skipped below, with this explanation, rather than faked as passing.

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
  AuthorityType,
  getMintLen,
  AccountState,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  thawAccount,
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

describe("02 - per-tx cap and velocity window", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.AluminiumArt as Program;
  const connection = provider.connection;
  const programId = program.programId;
  const decimals = 6;
  const issuer = (provider.wallet as anchor.Wallet).payer;

  // Deliberately small so "at cap" / "cap+1" transfers are easy numbers.
  const PER_TX_CAP = new anchor.BN(10_000_000); // 10 grams

  let mint: PublicKey;
  let configPda: PublicKey;
  let reservePda: PublicKey;
  let mintAuthorityPda: PublicKey;
  let extraAccountMetaListPda: PublicKey;

  // Fresh wallet pair per test keeps each test's velocity window independent.
  async function freshVerifiedPair() {
    const walletX = Keypair.generate();
    const walletY = Keypair.generate();
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletX.publicKey, lamports: 0.05e9 }),
        SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletY.publicKey, lamports: 0.05e9 })
      ),
      [issuer]
    );

    const ataX = getAssociatedTokenAddressSync(mint, walletX.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const ataY = getAssociatedTokenAddressSync(mint, walletY.publicKey, false, TOKEN_2022_PROGRAM_ID);
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        createAssociatedTokenAccountInstruction(issuer.publicKey, ataX, walletX.publicKey, mint, TOKEN_2022_PROGRAM_ID),
        createAssociatedTokenAccountInstruction(issuer.publicKey, ataY, walletY.publicKey, mint, TOKEN_2022_PROGRAM_ID)
      ),
      [issuer]
    );
    await thawAccount(connection, issuer, ataX, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
    await thawAccount(connection, issuer, ataY, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);

    const [allowlistX] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletX.publicKey.toBuffer()], programId);
    const [allowlistY] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletY.publicKey.toBuffer()], programId);
    const [velocityX] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletX.publicKey.toBuffer()], programId);
    const [velocityY] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletY.publicKey.toBuffer()], programId);

    for (const [owner, allowlist, velocity] of [
      [walletX.publicKey, allowlistX, velocityX],
      [walletY.publicKey, allowlistY, velocityY],
    ] as [PublicKey, PublicKey, PublicKey][]) {
      await program.methods
        .addVerifiedWallet()
        .accounts({
          payer: issuer.publicKey,
          authority: issuer.publicKey,
          config: configPda,
          owner,
          allowlist,
          velocity,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }

    // Fund X with plenty of tokens to test with.
    await program.methods
      .mintTokens(new anchor.BN(1_000_000_000)) // 1000 grams, well above any cap test
      .accounts({
        authority: issuer.publicKey,
        mint,
        config: configPda,
        reserve: reservePda,
        mintAuthority: mintAuthorityPda,
        destination: ataX,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .rpc();

    return { walletX, walletY, ataX, ataY };
  }

  before(async () => {
    const mintKeypair = Keypair.generate();
    mint = mintKeypair.publicKey;

    [mintAuthorityPda] = PublicKey.findProgramAddressSync([Buffer.from("mint-authority"), mint.toBuffer()], programId);
    [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config"), mint.toBuffer()], programId);
    [reservePda] = PublicKey.findProgramAddressSync([Buffer.from("reserve"), mint.toBuffer()], programId);
    [extraAccountMetaListPda] = PublicKey.findProgramAddressSync([Buffer.from("extra-account-metas"), mint.toBuffer()], programId);

    const metadata: TokenMetadata = {
      mint, name: "Caps Test Token", symbol: "CAPT", uri: "https://example.com/capt.json", additionalMetadata: [],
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

    // Generous reserve so this file's tests only ever hit the CAP logic,
    // never the reserve logic (that's 03-reserve-invariant.ts's job).
    await program.methods.initializeReserve(new anchor.BN(1), new Array(32).fill(0), new anchor.BN(1_000_000_000_000))
      .accounts({ payer: issuer.publicKey, authority: issuer.publicKey, mint, config: configPda, reserve: reservePda, systemProgram: SystemProgram.programId }).rpc();

    await program.methods.initializeExtraAccountMetaList()
      .accounts({ payer: issuer.publicKey, extraAccountMetaList: extraAccountMetaListPda, mint, systemProgram: SystemProgram.programId }).rpc();
  });

  it("1. a transfer of exactly the per-tx cap succeeds", async () => {
    const { walletX, ataX, ataY } = await freshVerifiedPair();
    const ix = await createTransferCheckedWithTransferHookInstruction(
      connection, ataX, mint, ataY, walletX.publicKey,
      BigInt(PER_TX_CAP.toString()), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    // Should not throw.
    await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletX]);
  });

  it("2. a single transfer of cap+1 reverts with CapExceeded", async () => {
    const { walletX, ataX, ataY } = await freshVerifiedPair();
    const overCap = PER_TX_CAP.add(new anchor.BN(1));
    try {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataX, mint, ataY, walletX.publicKey,
        BigInt(overCap.toString()), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletX]);
      assert.fail("Expected a single transfer above the cap to fail");
    } catch (err) {
      assert.include(errText(err), "CapExceeded", "Expected CapExceeded error");
    }
  });

  it("3. two transfers whose sum exceeds the cap in the same window revert on the second", async () => {
    const { walletX, ataX, ataY } = await freshVerifiedPair();
    const half = PER_TX_CAP.div(new anchor.BN(2)); // 5 grams
    const firstIx = await createTransferCheckedWithTransferHookInstruction(
      connection, ataX, mint, ataY, walletX.publicKey,
      BigInt(half.toString()), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    await sendAndConfirmTransaction(connection, new Transaction().add(firstIx), [walletX]);

    // half + half + 1 > PER_TX_CAP -> should revert on the second transfer,
    // even though half+1 alone is well under the per-tx cap.
    const secondAmount = half.add(new anchor.BN(1));
    try {
      const secondIx = await createTransferCheckedWithTransferHookInstruction(
        connection, ataX, mint, ataY, walletX.publicKey,
        BigInt(secondAmount.toString()), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      await sendAndConfirmTransaction(connection, new Transaction().add(secondIx), [walletX]);
      assert.fail("Expected the cumulative window total to exceed the cap and revert");
    } catch (err) {
      assert.include(errText(err), "CapExceeded", "Expected CapExceeded error");
    }
  });

  // Plan requirement: "window rollover resets the counter". This is real
  // behavior in the code (see the window_start check in transfer_hook_logic
  // in lib.rs), but proving it requires the validator's Clock sysvar to
  // actually advance by more than VELOCITY_WINDOW_SECONDS (24 real hours) -
  // not something a normal RPC-based test can fast-forward. Skipped here
  // rather than faked; would need a LiteSVM/BanksClient-based test harness
  // (which supports warping the Clock) to genuinely exercise this path.
  it.skip("4. window rollover resets the counter (needs Clock-warping test harness, see comment above)", async () => {
    // Intentionally left unimplemented - see explanation above.
  });
});
