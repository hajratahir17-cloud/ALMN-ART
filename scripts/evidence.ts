// scripts/evidence.ts
//
// Runs a complete program lifecycle - setup, mint, deny-path, transfer,
// compliance recall - against a live cluster, and writes structured
// evidence for PVARA review into evidence/:
//
//   evidence/lifecycle.json        every step: name, tx signature, ok/fail,
//                                   before/after reserve state
//   evidence/program-logs.txt      raw on-chain program logs for every tx
//   evidence/invariant-report.txt  grams_issued <= grams_committed check
//                                   at every step of the run
//   evidence/verify-hash.txt       program ID, on-chain program data hash,
//                                   and the git commit this evidence was
//                                   generated from
//
// Run with:
//   npx tsc scripts/evidence.ts --outDir dist --module commonjs --target es2020 --esModuleInterop --skipLibCheck --resolveJsonModule
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json node dist/evidence.js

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
  freezeAccount,
  createTransferCheckedWithTransferHookInstruction,
} from "@solana/spl-token";
import {
  createInitializeInstruction as createInitializeMetadataInstruction,
  pack,
  TokenMetadata,
} from "@solana/spl-token-metadata";
import * as fs from "fs";
import * as path from "path";
import { execSync } from "child_process";

type StepResult = {
  step: number;
  name: string;
  expected: "success" | "failure";
  outcome: "success" | "failure";
  asExpected: boolean;
  signature: string | null;
  gramsIssued: string | null;
  gramsCommitted: string | null;
  timestamp: string;
};

const steps: StepResult[] = [];
const allSignatures: string[] = [];

async function record(
  name: string,
  expected: "success" | "failure",
  fn: () => Promise<string | null>,
  reserveState: () => Promise<{ issued: string; committed: string } | null>
) {
  let outcome: "success" | "failure" = "success";
  let signature: string | null = null;
  try {
    signature = await fn();
    if (signature) allSignatures.push(signature);
  } catch (err) {
    outcome = "failure";
  }
  const reserve = await reserveState();
  const result: StepResult = {
    step: steps.length + 1,
    name,
    expected,
    outcome,
    asExpected: outcome === expected,
    signature,
    gramsIssued: reserve?.issued ?? null,
    gramsCommitted: reserve?.committed ?? null,
    timestamp: new Date().toISOString(),
  };
  steps.push(result);
  const mark = result.asExpected ? "OK" : "MISMATCH";
  console.log(`[${result.step}] ${name} -> ${outcome} (expected ${expected}) [${mark}]`);
}

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;

  const program = anchor.workspace.AluminiumArt as Program;
  const programId = program.programId;

  const issuer = (provider.wallet as anchor.Wallet).payer;
  const clusterUrl = connection.rpcEndpoint;

  console.log("Program ID:", programId.toBase58());
  console.log("Issuer:", issuer.publicKey.toBase58());
  console.log("Cluster:", clusterUrl);

  const evidenceDir = path.join(__dirname, "..", "evidence");
  fs.mkdirSync(evidenceDir, { recursive: true });

  // -------------------------------------------------------------
  // Mint + PDAs
  // -------------------------------------------------------------
  const mintKeypair = Keypair.generate();
  const mint = mintKeypair.publicKey;

  // Generated up front (not later) because it must be wired into the
  // mint's NATIVE Token-2022 PermanentDelegate extension at creation time.
  // This is a distinct thing from config.permanent_delegate (our own
  // program's field) - both must point at the same key, or the delegate
  // can pass our program's bypass check yet still be rejected by
  // Token-2022 itself for lacking real authority over the token account.
  const permanentDelegate = Keypair.generate();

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
    name: "Aluminium ART Evidence Run",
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

  async function reserveState() {
    const r = await (program.account as any).reserve.fetchNullable(reservePda).catch(() => null);
    if (!r) return null;
    return {
      issued: (r as any).gramsIssued.toString(),
      committed: (r as any).gramsCommitted.toString(),
    };
  }

  // -------------------------------------------------------------
  // STEP 1-2: create mint, hand off authority
  // -------------------------------------------------------------
  await record(
    "Create mint (Transfer Hook + Permanent Delegate + Default Frozen + Metadata) and hand off mint authority to program PDA",
    "success",
    async () => {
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
        createInitializePermanentDelegateInstruction(mint, permanentDelegate.publicKey, TOKEN_2022_PROGRAM_ID),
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
      const sig1 = await sendAndConfirmTransaction(connection, setupTx, [issuer, mintKeypair]);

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
      return sig1;
    },
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 3-5: initialize_config, initialize_reserve, extra account meta list
  // -------------------------------------------------------------
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: permanentDelegate.publicKey, lamports: 0.006e9 })
    ),
    [issuer]
  );

  const perTxCap = new anchor.BN(50_000_000); // 50 grams

  await record(
    "initialize_config (per_tx_cap = 50g, permanent_delegate = dedicated compliance keypair)",
    "success",
    async () =>
      program.methods
        .initializeConfig(issuer.publicKey, permanentDelegate.publicKey, perTxCap)
        .accounts({
          payer: issuer.publicKey,
          mint,
          config: configPda,
          mintAuthority: mintAuthorityPda,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  const lotId = new anchor.BN(1);
  const assayRef = new Array(32).fill(0);
  const gramsCommitted = new anchor.BN(1_000_000_000); // 1000 grams

  await record(
    "initialize_reserve (grams_committed = 1000g, lot_id = 1)",
    "success",
    async () =>
      program.methods
        .initializeReserve(lotId, assayRef, gramsCommitted)
        .accounts({
          payer: issuer.publicKey,
          authority: issuer.publicKey,
          mint,
          config: configPda,
          reserve: reservePda,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  await record(
    "initialize_extra_account_meta_list (wires the Transfer Hook into Token-2022)",
    "success",
    async () =>
      program.methods
        .initializeExtraAccountMetaList()
        .accounts({
          payer: issuer.publicKey,
          extraAccountMetaList: extraAccountMetaListPda,
          mint,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  // -------------------------------------------------------------
  // Wallets A (verified), B (unverified until step later), custody
  // -------------------------------------------------------------
  const walletA = Keypair.generate();
  const walletB = Keypair.generate();
  const custody = Keypair.generate();

  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletA.publicKey, lamports: 0.006e9 }),
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: walletB.publicKey, lamports: 0.006e9 }),
      SystemProgram.transfer({ fromPubkey: issuer.publicKey, toPubkey: custody.publicKey, lamports: 0.006e9 })
    ),
    [issuer]
  );

  const ataA = getAssociatedTokenAddressSync(mint, walletA.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const ataB = getAssociatedTokenAddressSync(mint, walletB.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const ataCustody = getAssociatedTokenAddressSync(mint, custody.publicKey, false, TOKEN_2022_PROGRAM_ID);

  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      createAssociatedTokenAccountInstruction(issuer.publicKey, ataA, walletA.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(issuer.publicKey, ataB, walletB.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(issuer.publicKey, ataCustody, custody.publicKey, mint, TOKEN_2022_PROGRAM_ID)
    ),
    [issuer]
  );

  await thawAccount(connection, issuer, ataA, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  await thawAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);
  await thawAccount(connection, issuer, ataCustody, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID);

  const [allowlistA] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId);
  const [allowlistB] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId);
  const [allowlistDelegate] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), permanentDelegate.publicKey.toBuffer()], programId);
  const [allowlistCustody] = PublicKey.findProgramAddressSync([Buffer.from("allow"), mint.toBuffer(), custody.publicKey.toBuffer()], programId);
  const [velocityA] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletA.publicKey.toBuffer()], programId);
  const [velocityB] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), walletB.publicKey.toBuffer()], programId);
  const [velocityDelegate] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), permanentDelegate.publicKey.toBuffer()], programId);
  const [velocityCustody] = PublicKey.findProgramAddressSync([Buffer.from("vel"), mint.toBuffer(), custody.publicKey.toBuffer()], programId);

  // -------------------------------------------------------------
  // STEP 6: verify wallet A only
  // -------------------------------------------------------------
  await record(
    "add_verified_wallet(A) - B intentionally left unverified",
    "success",
    async () =>
      program.methods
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
        .rpc(),
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 7: mint_tokens within reserve - success
  // -------------------------------------------------------------
  const mintAmount = new anchor.BN(10_000_000); // 10 grams
  await record(
    "mint_tokens(10g) to wallet A - within reserve, expect success",
    "success",
    async () =>
      program.methods
        .mintTokens(mintAmount)
        .accounts({
          authority: issuer.publicKey,
          mint,
          config: configPda,
          reserve: reservePda,
          mintAuthority: mintAuthorityPda,
          destination: ataA,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .rpc(),
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 8: mint beyond reserve - must fail (deny path)
  // -------------------------------------------------------------
  await record(
    "mint_tokens(5000g) to wallet A - exceeds 1000g reserve, expect ReserveExceeded failure",
    "failure",
    async () => {
      const tooMuch = new anchor.BN(5_000_000_000);
      return program.methods
        .mintTokens(tooMuch)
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
    },
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 9: transfer to unverified wallet B - must fail (deny path)
  // -------------------------------------------------------------
  await record(
    "Transfer 1g, A -> B while B is unverified, expect NotVerified/AccountNotInitialized failure",
    "failure",
    async () => {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataB, walletA.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      return sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
    },
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 10: verify wallet B, then transfer succeeds
  // -------------------------------------------------------------
  await record(
    "add_verified_wallet(B)",
    "success",
    async () =>
      program.methods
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
        .rpc(),
    reserveState
  );

  await record(
    "Transfer 1g, A -> B, both now verified, expect success",
    "success",
    async () => {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataB, walletA.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      return sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
    },
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 11: transfer above per-tx cap - must fail (deny path)
  // -------------------------------------------------------------
  await record(
    "Transfer 60g, A -> B (per_tx_cap is 50g), expect CapExceeded failure",
    "failure",
    async () => {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataA, mint, ataB, walletA.publicKey,
        BigInt(60_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      return sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletA]);
    },
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 12: revoke wallet B for a compliance breach
  // -------------------------------------------------------------
  await record(
    "revoke_wallet(B) - simulated compliance breach",
    "success",
    async () =>
      program.methods
        .revokeWallet()
        .accounts({
          payer: issuer.publicKey,
          authority: issuer.publicKey,
          config: configPda,
          owner: walletB.publicKey,
          allowlist: allowlistB,
          velocity: velocityB,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  await record(
    "Transfer 1g, B -> A after B's revocation, expect NotVerified failure",
    "failure",
    async () => {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataB, mint, ataA, walletB.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      return sendAndConfirmTransaction(connection, new Transaction().add(ix), [walletB]);
    },
    reserveState
  );

  await record(
    "Compliance proactively freezes B's account ahead of recall (models a real breach response, separate from revoke_wallet)",
    "success",
    async () => freezeAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID),
    reserveState
  );

  // -------------------------------------------------------------
  // STEP 13-16: Permanent Delegate compliance recall (thaw -> transfer -> freeze)
  // Per RECALL.md: the delegate must itself be run through
  // add_verified_wallet once (structural requirement, not real KYC).
  // -------------------------------------------------------------
  await record(
    "add_verified_wallet(permanent_delegate) - one-time structural setup, not real KYC (see RECALL.md)",
    "success",
    async () =>
      program.methods
        .addVerifiedWallet()
        .accounts({
          payer: issuer.publicKey,
          authority: issuer.publicKey,
          config: configPda,
          owner: permanentDelegate.publicKey,
          allowlist: allowlistDelegate,
          velocity: velocityDelegate,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  await record(
    "add_verified_wallet(custody) - the recall destination's owner also needs this structurally: Anchor requires destination_allowlist/destination_velocity to deserialize before the handler body runs, even though the delegate bypass never reads is_verified on them (see RECALL.md)",
    "success",
    async () =>
      program.methods
        .addVerifiedWallet()
        .accounts({
          payer: issuer.publicKey,
          authority: issuer.publicKey,
          config: configPda,
          owner: custody.publicKey,
          allowlist: allowlistCustody,
          velocity: velocityCustody,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
    reserveState
  );

  await record(
    "Recall step 1/3: thaw B's token account (frozen-by-default, must be thawed before any debit)",
    "success",
    async () => thawAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID),
    reserveState
  );

  await record(
    "Recall step 2/3: Permanent Delegate transfers B's remaining balance to custody - bypasses KYC/cap/velocity",
    "success",
    async () => {
      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection, ataB, mint, ataCustody, permanentDelegate.publicKey,
        BigInt(1_000_000), decimals, [], "confirmed", TOKEN_2022_PROGRAM_ID
      );
      return sendAndConfirmTransaction(connection, new Transaction().add(ix), [permanentDelegate]);
    },
    reserveState
  );

  await record(
    "Recall step 3/3: re-freeze B's account, restoring default-deny state",
    "success",
    async () => freezeAccount(connection, issuer, ataB, mint, issuer, [], undefined, TOKEN_2022_PROGRAM_ID),
    reserveState
  );

  // -------------------------------------------------------------
  // Write evidence files
  // -------------------------------------------------------------
  const lifecycle = {
    generatedAt: new Date().toISOString(),
    cluster: clusterUrl,
    programId: programId.toBase58(),
    mint: mint.toBase58(),
    issuer: issuer.publicKey.toBase58(),
    permanentDelegate: permanentDelegate.publicKey.toBase58(),
    walletA: walletA.publicKey.toBase58(),
    walletB: walletB.publicKey.toBase58(),
    custody: custody.publicKey.toBase58(),
    steps,
    allStepsAsExpected: steps.every((s) => s.asExpected),
  };
  fs.writeFileSync(path.join(evidenceDir, "lifecycle.json"), JSON.stringify(lifecycle, null, 2));
  console.log("\nWrote evidence/lifecycle.json");

  // program-logs.txt: raw logs for every signature collected above
  let logsOut = "";
  for (const sig of allSignatures) {
    logsOut += `===== ${sig} =====\n`;
    try {
      const tx = await connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      const logs = tx?.meta?.logMessages ?? [];
      logsOut += logs.join("\n") + "\n\n";
    } catch (e) {
      logsOut += `(failed to fetch logs: ${e})\n\n`;
    }
  }
  fs.writeFileSync(path.join(evidenceDir, "program-logs.txt"), logsOut);
  console.log("Wrote evidence/program-logs.txt");

  // invariant-report.txt: grams_issued <= grams_committed at every step
  let invariantOut = "Invariant checked: grams_issued <= grams_committed\n";
  invariantOut += "=".repeat(60) + "\n\n";
  let allHeld = true;
  for (const s of steps) {
    if (s.gramsIssued === null || s.gramsCommitted === null) continue;
    const issued = BigInt(s.gramsIssued);
    const committed = BigInt(s.gramsCommitted);
    const held = issued <= committed;
    if (!held) allHeld = false;
    invariantOut += `[${s.step}] ${s.name}\n`;
    invariantOut += `    grams_issued=${s.gramsIssued} grams_committed=${s.gramsCommitted} -> ${held ? "HELD" : "VIOLATED"}\n\n`;
  }
  invariantOut += `\nOverall: invariant ${allHeld ? "HELD at every observed step" : "VIOLATED"}\n`;
  fs.writeFileSync(path.join(evidenceDir, "invariant-report.txt"), invariantOut);
  console.log("Wrote evidence/invariant-report.txt");

  // verify-hash.txt: program ID, on-chain program data hash, git commit
  let verifyOut = "";
  verifyOut += `Program ID: ${programId.toBase58()}\n`;
  verifyOut += `Cluster: ${clusterUrl}\n`;
  verifyOut += `Generated: ${new Date().toISOString()}\n\n`;
  try {
    const gitCommit = execSync("git rev-parse HEAD", { cwd: path.join(__dirname, "..") }).toString().trim();
    verifyOut += `Source git commit: ${gitCommit}\n`;
  } catch {
    verifyOut += `Source git commit: (unavailable - not run inside a git checkout)\n`;
  }
  try {
    // The Program account itself (under the BPF Upgradeable Loader) is
    // just a 36-byte pointer to a separate ProgramData account - the
    // actual deployed executable lives there, so that's what must be
    // hashed for this to mean anything as a verification artifact.
    const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
    const [programDataAddress] = PublicKey.findProgramAddressSync([programId.toBuffer()], BPF_LOADER_UPGRADEABLE);
    const programDataInfo = await connection.getAccountInfo(programDataAddress);
    if (programDataInfo?.data) {
      const crypto = require("crypto");
      const hash = crypto.createHash("sha256").update(programDataInfo.data).digest("hex");
      verifyOut += `ProgramData account: ${programDataAddress.toBase58()}\n`;
      verifyOut += `ProgramData account data length: ${programDataInfo.data.length} bytes\n`;
      verifyOut += `ProgramData account data SHA-256 (this IS the deployed executable): ${hash}\n`;
    } else {
      verifyOut += `ProgramData account: (not found - is this program actually deployed on ${clusterUrl}?)\n`;
    }
  } catch (e) {
    verifyOut += `On-chain program hash: (fetch failed: ${e})\n`;
  }
  verifyOut += `\nTo independently re-verify:\n`;
  verifyOut += `  solana program show ${programId.toBase58()} --url ${clusterUrl}\n`;
  verifyOut += `  solana program dump ${programId.toBase58()} program.so --url ${clusterUrl} && sha256sum program.so\n`;
  fs.writeFileSync(path.join(evidenceDir, "verify-hash.txt"), verifyOut);
  console.log("Wrote evidence/verify-hash.txt");

  console.log(`\nDone. ${steps.filter((s) => s.asExpected).length}/${steps.length} steps behaved as expected.`);
  if (!lifecycle.allStepsAsExpected) {
    console.log("WARNING: at least one step did not behave as expected - review evidence/lifecycle.json");
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

