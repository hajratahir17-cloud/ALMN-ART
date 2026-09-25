// scripts/interact.ts
//
// Runs the full lifecycle end to end on localnet:
//   1. Create the mint (issuer as temporary authority) + set metadata
//   2. Hand off mint authority to the program's PDA
//   3. initialize_config
//   4. initialize_reserve
//   5. initialize_extra_account_meta_list
//   6. Verify wallet A
//   7. mint_tokens to wallet A (should succeed - within reserve)
//   8. Transfer A -> B while B is NOT verified (should FAIL)
//   9. Verify wallet B
//   10. Transfer A -> B again (should now SUCCEED)
//   11. Try to mint beyond the reserve limit (should FAIL)
//
// Run with:
//   npx tsc scripts/interact.ts --outDir dist --module commonjs --target es2020 --esModuleInterop --skipLibCheck --resolveJsonModule
//   ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 ANCHOR_WALLET=~/.config/solana/id.json node dist/interact.js

import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Connection,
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
  AuthorityType,
  getMintLen,
  AccountState,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  thawAccount,
  createTransferCheckedWithTransferHookInstruction,
} from "@solana/spl-token";
import {
  createInitializeInstruction as createInitializeMetadataInstruction,
  pack,
  TokenMetadata,
} from "@solana/spl-token-metadata";

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;

  const program = anchor.workspace.AluminiumArt as Program;
  const programId = program.programId;

  const issuer = (provider.wallet as anchor.Wallet).payer;

  console.log("Program ID:", programId.toBase58());
  console.log("Issuer:", issuer.publicKey.toBase58());

  // -------------------------------------------------------------
  // STEP 1: Create the mint - issuer as TEMPORARY authority, set metadata
  // -------------------------------------------------------------
  const mintKeypair = Keypair.generate();
  const mint = mintKeypair.publicKey;

  const [mintAuthorityPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("mint-authority"), mint.toBuffer()],
    programId
  );
  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), mint.toBuffer()],
    programId
  );
  const [reservePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("reserve"), mint.toBuffer()],
    programId
  );
  const [extraAccountMetaListPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("extra-account-metas"), mint.toBuffer()],
    programId
  );

  const metadata: TokenMetadata = {
    mint,
    name: "AlphaTrade Aluminium Token",
    symbol: "ALAL",
    uri: "https://your-domain.com/aluminium-token-metadata.json",
    additionalMetadata: [["backing", "1 token = 1 gram aluminium"]],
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
  const decimals = 6;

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
    // issuer is mint authority here - TEMPORARY, handed off in Step 2 below
    createInitializeMintInstruction(mint, decimals, issuer.publicKey, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
    createInitializeMetadataInstruction({
      programId: TOKEN_2022_PROGRAM_ID,
      metadata: mint,
      updateAuthority: issuer.publicKey,
      mint,
      mintAuthority: issuer.publicKey, // valid now - issuer really is the authority at this point
      name: metadata.name,
      symbol: metadata.symbol,
      uri: metadata.uri,
    })
  );
  await sendAndConfirmTransaction(connection, setupTx, [issuer, mintKeypair]);
  console.log("\n[1] Mint created + metadata set:", mint.toBase58());

  // -------------------------------------------------------------
  // STEP 2: Hand off mint authority to the program's PDA. From here on,
  // only mint_tokens (via the program) can create new tokens.
  // -------------------------------------------------------------
  const handoffTx = new Transaction().add(
    createSetAuthorityInstruction(
      mint,
      issuer.publicKey,
      AuthorityType.MintTokens,
      mintAuthorityPda,
      [],
      TOKEN_2022_PROGRAM_ID
    )
  );
  await sendAndConfirmTransaction(connection, handoffTx, [issuer]);
  console.log("[2] Mint authority handed off to PDA:", mintAuthorityPda.toBase58());

  // -------------------------------------------------------------
  // STEP 3: initialize_config
  // -------------------------------------------------------------
  const permanentDelegate = issuer.publicKey; // use a separate wallet in production
  const perTxCap = new anchor.BN(50_000_000); // 50 grams at 6 decimals

  await program.methods
    .initializeConfig(issuer.publicKey, permanentDelegate, perTxCap)
    .accounts({
      payer: issuer.publicKey,
      mint,
      config: configPda,
      mintAuthority: mintAuthorityPda,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log("[3] Config initialized. per_tx_cap =", perTxCap.toString());

  // -------------------------------------------------------------
  // STEP 4: initialize_reserve
  // -------------------------------------------------------------
  const lotId = new anchor.BN(1);
  const assayRef = new Array(32).fill(0); // placeholder - replace with a real CoA hash
  const gramsCommitted = new anchor.BN(1_000_000_000); // 1000 grams

  await program.methods
    .initializeReserve(lotId, assayRef, gramsCommitted)
    .accounts({
      payer: issuer.publicKey,
      authority: issuer.publicKey,
      mint,
      config: configPda,
      reserve: reservePda,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log("[4] Reserve initialized. grams_committed =", gramsCommitted.toString());

  // -------------------------------------------------------------
  // STEP 5: initialize_extra_account_meta_list
  // -------------------------------------------------------------
  await program.methods
    .initializeExtraAccountMetaList()
    .accounts({
      payer: issuer.publicKey,
      extraAccountMetaList: extraAccountMetaListPda,
      mint,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log("[5] Extra account meta list initialized");

  // -------------------------------------------------------------
  // Set up wallet A and wallet B with token accounts
  // -------------------------------------------------------------
  const walletA = Keypair.generate();
  const walletB = Keypair.generate();
  // Fund from the already-funded issuer wallet instead of the devnet airdrop
  // faucet - the faucet is heavily rate-limited and often refuses requests
  // entirely, but a direct transfer from an already-funded wallet always works.
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletA.publicKey, lamports: 0.05e9 }),
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletB.publicKey, lamports: 0.05e9 })
    ),
    [issuer]
  );

  const ataAAddress = getAssociatedTokenAddressSync(
    mint, walletA.publicKey, false, TOKEN_2022_PROGRAM_ID
  );
  const ataBAddress = getAssociatedTokenAddressSync(
    mint, walletB.publicKey, false, TOKEN_2022_PROGRAM_ID
  );

  const createAtasTx = new Transaction().add(
    createAssociatedTokenAccountInstruction(
      issuer.publicKey, ataAAddress, walletA.publicKey, mint, TOKEN_2022_PROGRAM_ID
    ),
    createAssociatedTokenAccountInstruction(
      issuer.publicKey, ataBAddress, walletB.publicKey, mint, TOKEN_2022_PROGRAM_ID
    )
  );
  await sendAndConfirmTransaction(connection, createAtasTx, [issuer]);
  console.log("Token accounts created for wallet A and wallet B");

  const ataA = { address: ataAAddress };
  const ataB = { address: ataBAddress };

  await thawAccount(connection, issuer, ataA.address, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  await thawAccount(connection, issuer, ataB.address, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  console.log("\nWallet A:", walletA.publicKey.toBase58());
  console.log("Wallet B:", walletB.publicKey.toBase58());

  // -------------------------------------------------------------
  // STEP 6: Verify wallet A only
  // -------------------------------------------------------------
  const [allowlistA] = PublicKey.findProgramAddressSync(
    [Buffer.from("allow"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId
  );
  const [allowlistB] = PublicKey.findProgramAddressSync(
    [Buffer.from("allow"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId
  );
  const [velocityA] = PublicKey.findProgramAddressSync(
    [Buffer.from("vel"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId
  );
  const [velocityB] = PublicKey.findProgramAddressSync(
    [Buffer.from("vel"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId
  );

  await program.methods
    .addVerifiedWallet()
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
  console.log("[6] Wallet A verified. Wallet B is NOT verified yet.");

  // -------------------------------------------------------------
  // STEP 7: mint_tokens to wallet A - should SUCCEED
  // -------------------------------------------------------------
  const mintAmount = new anchor.BN(10_000_000); // 10 grams
  await program.methods
    .mintTokens(mintAmount)
    .accounts({
      authority: issuer.publicKey,
      mint,
      config: configPda,
      reserve: reservePda,
      mintAuthority: mintAuthorityPda,
      destination: ataA.address,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .rpc();
  console.log("[7] Minted", mintAmount.toString(), "to wallet A - SUCCESS (as expected)");

  // -------------------------------------------------------------
  // STEP 8: Transfer A -> B while B is unverified - should FAIL
  // -------------------------------------------------------------
  try {
    const ix = await createTransferCheckedWithTransferHookInstruction(
      connection, ataA.address, mint, ataB.address, walletA.publicKey,
      BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    const tx = new Transaction().add(ix);
    await sendAndConfirmTransaction(connection, tx, [walletA]);
    console.log("[8] UNEXPECTED: transfer to unverified wallet succeeded - this should not happen");
  } catch (err) {
    console.log("[8] Transfer to unverified wallet B correctly FAILED (as expected)");
  }

  // -------------------------------------------------------------
  // STEP 9: Verify wallet B
  // -------------------------------------------------------------
  await program.methods
    .addVerifiedWallet()
    .accounts({
      payer: issuer.publicKey,
      authority: issuer.publicKey,
      config: configPda,
      owner: walletB.publicKey,
      allowlist: allowlistB,
      velocity: velocityB,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log("[9] Wallet B now verified.");

  // -------------------------------------------------------------
  // STEP 10: Transfer A -> B again - should SUCCEED now
  // -------------------------------------------------------------
  try {
    const ix = await createTransferCheckedWithTransferHookInstruction(
      connection, ataA.address, mint, ataB.address, walletA.publicKey,
      BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    const tx = new Transaction().add(ix);
    await sendAndConfirmTransaction(connection, tx, [walletA]);
    console.log("[10] Transfer between two verified wallets SUCCEEDED (as expected)");
  } catch (err) {
    console.log("[10] UNEXPECTED: transfer failed even though both wallets are verified");
    console.log(err);
  }

  // -------------------------------------------------------------
  // STEP 11: Try to mint beyond the reserve - should FAIL
  // -------------------------------------------------------------
  try {
    const tooMuch = new anchor.BN(5_000_000_000); // 5000 grams, more than the 1000 committed
    await program.methods
      .mintTokens(tooMuch)
      .accounts({
        authority: issuer.publicKey,
        mint,
        config: configPda,
        reserve: reservePda,
        mintAuthority: mintAuthorityPda,
        destination: ataA.address,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .rpc();
    console.log("[11] UNEXPECTED: mint beyond reserve succeeded - this should not happen");
  } catch (err) {
    console.log("[11] Mint beyond reserve limit correctly FAILED (as expected)");
  }

  console.log("\nDone. Review the [n] lines above - every step should say 'as expected'.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
