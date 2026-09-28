// scripts/seed.ts
//
// Day 5 / Day 4 demo requirement: "seeds a demo mint and 3 wallets".
// Creates ONE mint plus three demo wallets against whatever cluster
// ANCHOR_PROVIDER_URL points at (a local validator, per the plan's own
// `make day4` demo, which boots a fresh local validator each time):
//
//   walletA - verified, thawed, holds tokens -> the "everything works" wallet
//   walletB - verified, thawed, empty        -> the transfer recipient
//   walletC - NOT verified, thawed           -> demonstrates the disabled
//                                               "Verification required" state
//              (thawed on purpose, so the ONLY thing blocking it is KYC,
//              not the freeze state - a clean, isolated demo case)
//
// Each wallet's secret key is saved (base58, same format Phantom's
// "Import Private Key" expects) to demo-mint.json so they can be
// imported into a browser wallet pointed at the local validator for the
// live demo.
//
// Run with:
//   npx tsc scripts/seed.ts --outDir dist --module commonjs --target es2020 --esModuleInterop --skipLibCheck --resolveJsonModule
//   ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 ANCHOR_WALLET=~/.config/solana/id.json node dist/seed.js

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
import bs58 from "bs58";
import * as fs from "fs";

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const program = anchor.workspace.AluminiumArt as Program;
  const programId = program.programId;
  const issuer = (provider.wallet as anchor.Wallet).payer;
  const decimals = 6;

  console.log("Program ID:", programId.toBase58());
  console.log("Issuer / compliance authority:", issuer.publicKey.toBase58());

  const mintKeypair = Keypair.generate();
  const mint = mintKeypair.publicKey;

  const [mintAuthorityPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("mint-authority"), mint.toBuffer()], programId
  );
  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), mint.toBuffer()], programId
  );
  const [reservePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("reserve"), mint.toBuffer()], programId
  );
  const [extraAccountMetaListPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("extra-account-metas"), mint.toBuffer()], programId
  );

  const metadata: TokenMetadata = {
    mint,
    name: "Aluminium ART",
    symbol: "ALAL",
    uri: "https://example.com/aluminium-art-metadata.json",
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

  const setupTx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: issuer.publicKey, newAccountPubkey: mint, space: mintLen, lamports, programId: TOKEN_2022_PROGRAM_ID,
    }),
    createInitializeMetadataPointerInstruction(mint, issuer.publicKey, mint, TOKEN_2022_PROGRAM_ID),
    createInitializeTransferHookInstruction(mint, issuer.publicKey, programId, TOKEN_2022_PROGRAM_ID),
    createInitializePermanentDelegateInstruction(mint, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
    createInitializeDefaultAccountStateInstruction(mint, AccountState.Frozen, TOKEN_2022_PROGRAM_ID),
    createInitializeMintInstruction(mint, decimals, issuer.publicKey, issuer.publicKey, TOKEN_2022_PROGRAM_ID),
    createInitializeMetadataInstruction({
      programId: TOKEN_2022_PROGRAM_ID, metadata: mint, updateAuthority: issuer.publicKey, mint,
      mintAuthority: issuer.publicKey, name: metadata.name, symbol: metadata.symbol, uri: metadata.uri,
    })
  );
  await sendAndConfirmTransaction(connection, setupTx, [issuer, mintKeypair]);
  console.log("[1] Mint created:", mint.toBase58());

  await sendAndConfirmTransaction(connection, new Transaction().add(
    createSetAuthorityInstruction(mint, issuer.publicKey, AuthorityType.MintTokens, mintAuthorityPda, [], TOKEN_2022_PROGRAM_ID)
  ), [issuer]);
  console.log("[2] Mint authority handed off to PDA");

  // compliance_authority AND permanent_delegate are both the issuer wallet
  // for this demo - keeps the seed script simple. Swap these for a real
  // Squads multisig before anything beyond a demo.
  const perTxCap = new anchor.BN(50_000_000); // 50 grams/day demo cap
  await program.methods
    .initializeConfig(issuer.publicKey, issuer.publicKey, perTxCap)
    .accounts({ payer: issuer.publicKey, mint, config: configPda, mintAuthority: mintAuthorityPda, systemProgram: SystemProgram.programId })
    .rpc();
  console.log("[3] Config initialized. per_tx_cap =", perTxCap.toString());

  const gramsCommitted = new anchor.BN(1_000_000_000); // 1000 grams demo reserve
  await program.methods
    .initializeReserve(new anchor.BN(1), new Array(32).fill(0), gramsCommitted)
    .accounts({ payer: issuer.publicKey, authority: issuer.publicKey, mint, config: configPda, reserve: reservePda, systemProgram: SystemProgram.programId })
    .rpc();
  console.log("[4] Reserve initialized. grams_committed =", gramsCommitted.toString());

  await program.methods
    .initializeExtraAccountMetaList()
    .accounts({ payer: issuer.publicKey, extraAccountMetaList: extraAccountMetaListPda, mint, systemProgram: SystemProgram.programId })
    .rpc();
  console.log("[5] Extra account meta list initialized");

  // ---- Three demo wallets ----
  const walletA = Keypair.generate(); // verified, holds tokens
  const walletB = Keypair.generate(); // verified, empty (transfer recipient)
  const walletC = Keypair.generate(); // NOT verified

  await sendAndConfirmTransaction(connection, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletA.publicKey, lamports: 1e9 }),
    SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletB.publicKey, lamports: 1e9 }),
    SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletC.publicKey, lamports: 1e9 })
  ), [issuer]);
  console.log("[6] Demo wallets funded with SOL");

  const ataA = getAssociatedTokenAddressSync(mint, walletA.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const ataB = getAssociatedTokenAddressSync(mint, walletB.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const ataC = getAssociatedTokenAddressSync(mint, walletC.publicKey, false, TOKEN_2022_PROGRAM_ID);
  await sendAndConfirmTransaction(connection, new Transaction().add(
    createAssociatedTokenAccountInstruction(issuer.publicKey, ataA, walletA.publicKey, mint, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountInstruction(issuer.publicKey, ataB, walletB.publicKey, mint, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountInstruction(issuer.publicKey, ataC, walletC.publicKey, mint, TOKEN_2022_PROGRAM_ID)
  ), [issuer]);
  // All three thawed - walletC's ONLY blocker will be its missing KYC,
  // not the freeze state, so the "Verification required" demo is clean.
  await thawAccount(connection, issuer, ataA, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  await thawAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  await thawAccount(connection, issuer, ataC, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  console.log("[7] Demo wallets' token accounts created and thawed");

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
  console.log("[8] Wallet A and B verified. Wallet C left UNverified on purpose.");

  await program.methods.mintTokens(new anchor.BN(30_000_000)) // 30 grams
    .accounts({ authority: issuer.publicKey, mint, config: configPda, reserve: reservePda, mintAuthority: mintAuthorityPda, destination: ataA, tokenProgram: TOKEN_2022_PROGRAM_ID })
    .rpc();
  console.log("[9] Minted 30g to wallet A");

  const out = {
    programId: programId.toBase58(),
    mint: mint.toBase58(),
    configPda: configPda.toBase58(),
    reservePda: reservePda.toBase58(),
    mintAuthorityPda: mintAuthorityPda.toBase58(),
    extraAccountMetaListPda: extraAccountMetaListPda.toBase58(),
    complianceAuthority: issuer.publicKey.toBase58(),
    permanentDelegate: issuer.publicKey.toBase58(),
    decimals,
    demoWallets: {
      walletA_verified_hasTokens: {
        publicKey: walletA.publicKey.toBase58(),
        secretKeyBase58: bs58.encode(walletA.secretKey),
      },
      walletB_verified_empty: {
        publicKey: walletB.publicKey.toBase58(),
        secretKeyBase58: bs58.encode(walletB.secretKey),
      },
      walletC_NOT_verified: {
        publicKey: walletC.publicKey.toBase58(),
        secretKeyBase58: bs58.encode(walletC.secretKey),
      },
    },
  };
  fs.writeFileSync("demo-mint.json", JSON.stringify(out, null, 2));
  console.log("\nSaved to demo-mint.json.");
  console.log("Mint:", mint.toBase58());
  console.log("\nImport walletA's secretKeyBase58 into your browser wallet to");
  console.log("demo the working path; import walletC's to demo the disabled,");
  console.log("'Verification required' state.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
