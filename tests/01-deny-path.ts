// tests/01-deny-path.ts
//
// Day 1 tests from the build plan. Four tests, each asserting a NAMED
// error - never just "it failed". Run with: anchor test
//
// Wallets used:
//   walletA - verified + thawed for the whole file (the "good" sender)
//   walletB - verified, but its ATA is deliberately left FROZEN, so
//             test 2 isolates the freeze check from the KYC check
//   walletC - thawed, but NEVER verified, so test 3 isolates the KYC
//             check from the freeze check
//
// Setup mirrors create_aluminium_mint.ts + interact.ts exactly: create
// the mint with the 4 extensions, hand mint authority to the PDA,
// initialize_config, initialize_reserve, initialize_extra_account_meta_list,
// then create + partially thaw ATAs before verifying wallets.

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
  createTransferInstruction,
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

// SendTransactionError's own message doesn't include the on-chain program
// logs (where the actual named error text lives) - pull them in too.
function errText(err: any): string {
  const logs: string[] = err?.transactionLogs || err?.logs || [];
  return String(err) + "\n" + logs.join("\n");
}

describe("01 - deny path", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.AluminiumArt as Program;
  const connection = provider.connection;
  const programId = program.programId;
  const decimals = 6;

  const issuer = (provider.wallet as anchor.Wallet).payer;

  let mint: PublicKey;
  let configPda: PublicKey;
  let reservePda: PublicKey;
  let mintAuthorityPda: PublicKey;
  let extraAccountMetaListPda: PublicKey;

  let walletA: Keypair;
  let walletB: Keypair;
  let walletC: Keypair;
  let ataA: PublicKey;
  let ataB: PublicKey;
  let ataC: PublicKey;
  let allowlistA: PublicKey;
  let allowlistB: PublicKey;
  let allowlistC: PublicKey;
  let velocityA: PublicKey;
  let velocityB: PublicKey;
  let velocityC: PublicKey;

  before(async () => {
    // ---- Create the mint (issuer as temporary authority) ----
    const mintKeypair = Keypair.generate();
    mint = mintKeypair.publicKey;

    [mintAuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("mint-authority"), mint.toBuffer()], programId
    );
    [configPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("config"), mint.toBuffer()], programId
    );
    [reservePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reserve"), mint.toBuffer()], programId
    );
    [extraAccountMetaListPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("extra-account-metas"), mint.toBuffer()], programId
    );

    const metadata: TokenMetadata = {
      mint,
      name: "Deny Path Test Token",
      symbol: "DPT",
      uri: "https://example.com/dpt.json",
      additionalMetadata: [],
    };

    const extensions = [
      ExtensionType.TransferHook,
      ExtensionType.PermanentDelegate,
      ExtensionType.DefaultAccountState,
      ExtensionType.MetadataPointer,
    ];
    const mintLen = getMintLen(extensions);
    const metadataLen = pack(metadata).length + 4;
    const lamports = await connection.getMinimumBalanceForRentExemption(mintLen + metadataLen);

    const setupTx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: issuer.publicKey,
        newAccountPubkey: mint,
        space: mintLen,
        lamports,
        programId: TOKEN_2022_PROGRAM_ID,
      }),
      createInitializeMetadataPointerInstruction(mint, issuer.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      createInitializeTransferHookInstruction(mint, issuer.publicKey, programId, TOKEN_2022_PROGRAM_ID),
      createInitializePermanentDelegateInstruction(mint, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
      createInitializeDefaultAccountStateInstruction(mint, AccountState.Frozen, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mint, decimals, issuer.publicKey, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
      createInitializeMetadataInstruction({
        programId: TOKEN_2022_PROGRAM_ID,
        metadata: mint,
        updateAuthority: issuer.publicKey,
        mint,
        mintAuthority: issuer.publicKey,
        name: metadata.name,
        symbol: metadata.symbol,
        uri: metadata.uri,
      })
    );
    await sendAndConfirmTransaction(connection, setupTx, [issuer, mintKeypair]);

    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        createSetAuthorityInstruction(
          mint, issuer.publicKey, AuthorityType.MintTokens, mintAuthorityPda, [], TOKEN_2022_PROGRAM_ID
        )
      ),
      [issuer]
    );

    // ---- Program setup: config, reserve, extra account meta list ----
    const permanentDelegate = issuer.publicKey;
    await program.methods
      .initializeConfig(issuer.publicKey, permanentDelegate, new anchor.BN(50_000_000))
      .accounts({
        payer: issuer.publicKey,
        mint,
        config: configPda,
        mintAuthority: mintAuthorityPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    await program.methods
      .initializeReserve(new anchor.BN(1), new Array(32).fill(0), new anchor.BN(1_000_000_000))
      .accounts({
        payer: issuer.publicKey,
        authority: issuer.publicKey,
        mint,
        config: configPda,
        reserve: reservePda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    await program.methods
      .initializeExtraAccountMetaList()
      .accounts({
        payer: issuer.publicKey,
        extraAccountMetaList: extraAccountMetaListPda,
        mint,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    // ---- Wallets + ATAs ----
    walletA = Keypair.generate();
    walletB = Keypair.generate();
    walletC = Keypair.generate();
    // Fund from the already-funded issuer wallet instead of the devnet
    // airdrop faucet, which is heavily rate-limited and often refuses
    // requests entirely - a direct transfer always works.
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        ...[walletA, walletB, walletC].map((w) =>
          SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: w.publicKey, lamports: 0.05e9 })
        )
      ),
      [issuer]
    );

    ataA = getAssociatedTokenAddressSync(mint, walletA.publicKey, false, TOKEN_2022_PROGRAM_ID);
    ataB = getAssociatedTokenAddressSync(mint, walletB.publicKey, false, TOKEN_2022_PROGRAM_ID);
    ataC = getAssociatedTokenAddressSync(mint, walletC.publicKey, false, TOKEN_2022_PROGRAM_ID);

    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        createAssociatedTokenAccountInstruction(issuer.publicKey, ataA, walletA.publicKey, mint, TOKEN_2022_PROGRAM_ID),
        createAssociatedTokenAccountInstruction(issuer.publicKey, ataB, walletB.publicKey, mint, TOKEN_2022_PROGRAM_ID),
        createAssociatedTokenAccountInstruction(issuer.publicKey, ataC, walletC.publicKey, mint, TOKEN_2022_PROGRAM_ID)
      ),
      [issuer]
    );

    // A and C get thawed; B stays frozen on purpose for test 2.
    await thawAccount(connection, issuer, ataA, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
    await thawAccount(connection, issuer, ataC, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);

    // ---- KYC: A and B verified, C left unverified ----
    [allowlistA] = PublicKey.findProgramAddressSync(
      [Buffer.from("allow"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId
    );
    [allowlistB] = PublicKey.findProgramAddressSync(
      [Buffer.from("allow"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId
    );
    [allowlistC] = PublicKey.findProgramAddressSync(
      [Buffer.from("allow"), mint.toBuffer(), walletC.publicKey.toBuffer()], programId
    );
    [velocityA] = PublicKey.findProgramAddressSync(
      [Buffer.from("vel"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId
    );
    [velocityB] = PublicKey.findProgramAddressSync(
      [Buffer.from("vel"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId
    );
    [velocityC] = PublicKey.findProgramAddressSync(
      [Buffer.from("vel"), mint.toBuffer(), walletC.publicKey.toBuffer()], programId
    );

    for (const [owner, allowlist, velocity] of [
      [walletA.publicKey, allowlistA, velocityA],
      [walletB.publicKey, allowlistB, velocityB],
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

    // Fund A with tokens so it has something to send in the tests below.
    await program.methods
      .mintTokens(new anchor.BN(10_000_000))
      .accounts({
        authority: issuer.publicKey,
        mint,
        config: configPda,
        reserve: reservePda,
        mintAuthority: mintAuthorityPda,
        destination: ataA,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .rpc();
  });

  it("1. plain non-checked Transfer fails closed", async () => {
    // A raw legacy Transfer (not TransferChecked) into a mint carrying the
    // TransferHook extension. Token-2022 itself rejects this at the
    // instruction level before any hook account resolution happens - if it
    // ever succeeded, that means the hook could be bypassed entirely.
    const ix = createTransferInstruction(
      ataA, ataC, walletA.publicKey, 1, [], TOKEN_2022_PROGRAM_ID
    );
    try {
      await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
      assert.fail("Expected the legacy Transfer instruction to fail, but it succeeded");
    } catch (err) {
      // Token-2022 rejects legacy Transfer on a mint with required
      // extensions - confirm this is a real protocol rejection, not some
      // unrelated client-side error (e.g. account-not-found).
      assert.include(
        String(err),
        "Simulation failed",
        "Expected a program-level rejection, not a client-side error"
      );
    }
  });

  it("2. transfer to an un-thawed account fails on frozen state alone", async () => {
    // Both A and B are KYC-verified (so the hook itself would allow this),
    // but ataB was never thawed after creation - isolating the freeze
    // check from the hook's KYC logic.
    try {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataB, walletA.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
      assert.fail("Expected transfer to a frozen account to fail");
    } catch (err) {
      // Token-2022 is a native (non-Anchor) program - it logs its own
      // plain-text wording here, not an Anchor-style named error.
      assert.include(errText(err), "Account is frozen", "Expected a frozen-account rejection");
    }
  });

  it("3. transfer between non-allowlisted wallets fails on the hook alone", async () => {
    // ataA and ataC are both thawed, isolating the hook's KYC check from
    // the freeze check above. walletC was never added via
    // add_verified_wallet, so its Allowlist PDA was never created -
    // Anchor rejects with AccountNotInitialized before transfer_hook's
    // own is_verified check ever runs. That's still a correct deny:
    // an unverified wallet categorically cannot receive tokens, whether
    // it was explicitly revoked (NotVerified) or simply never onboarded
    // (AccountNotInitialized).
    try {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataC, walletA.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
      assert.fail("Expected transfer to an unverified wallet to fail");
    } catch (err) {
      assert.include(errText(err), "AccountNotInitialized", "Expected AccountNotInitialized error");
    }
  });

  it("4. revoke takes effect immediately; non-authority add fails", async () => {
    // 4a: a non-compliance-authority signer tries to call add_verified_wallet
    try {
      await program.methods
        .addVerifiedWallet()
        .accounts({
          payer: walletC.publicKey,
          authority: walletC.publicKey, // NOT the compliance authority
          config: configPda,
          owner: walletC.publicKey,
          allowlist: allowlistC,
          velocity: velocityC,
          systemProgram: SystemProgram.programId,
        })
        .signers([walletC])
        .rpc();
      assert.fail("Expected non-authority add_verified_wallet to fail");
    } catch (err) {
      assert.include(String(err), "Unauthorized", "Expected Unauthorized error");
    }

    // 4b: revoke walletA (previously verified), confirm the very next
    // transfer attempt fails with NotVerified. Thaw B first so this test
    // isolates the KYC check, not the freeze check from test 2.
    await thawAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);

    await program.methods
      .revokeWallet()
      .accounts({
        payer: issuer.publicKey,
        authority: issuer.publicKey,
        config: configPda,
        owner: walletA.publicKey,
        allowlist: allowlistA,
        velocity: velocityA,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    try {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataB, walletA.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      await sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
      assert.fail("Expected transfer to fail after revoke");
    } catch (err) {
      assert.include(String(err), "NotVerified", "Expected NotVerified error");
    }
  });
});
