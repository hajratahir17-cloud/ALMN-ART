// Aluminium ART Token - Mint Creation Script (UPDATED)
//
// Change from the earlier version: the Token-2022 mint authority is now
// the program's "mint-authority" PDA, not a wallet. This is required for
// reserve-gated minting in the updated transfer_hook_lib.rs to actually
// work - if a wallet could mint directly, the Reserve check could always
// be skipped, and the "cannot mint beyond verified backing" rule would
// only be a promise, not a real limit.
//
// Prerequisites:
//   npm install @solana/web3.js @solana/spl-token @solana/spl-token-metadata @coral-xyz/anchor

import {
  Connection,
  Keypair,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  PublicKey,
} from "@solana/web3.js";
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  createInitializeMintInstruction,
  createInitializeTransferHookInstruction,
  createInitializePermanentDelegateInstruction,
  createInitializeDefaultAccountStateInstruction,
  createInitializeMetadataPointerInstruction,
  getMintLen,
  AccountState,
} from "@solana/spl-token";
import {
  createInitializeInstruction as createInitializeMetadataInstruction,
  pack,
  TokenMetadata,
} from "@solana/spl-token-metadata";

async function main() {
  const connection = new Connection("http://127.0.0.1:8899", "confirmed");

  // Multisig / issuer authority - this becomes config.compliance_authority,
  // NOT the on-chain mint authority. Replace with your real Squads
  // multisig address once you move past local testing.
  const issuer = Keypair.generate();
  const airdropSig = await connection.requestAirdrop(issuer.publicKey, 2e9);
  await connection.confirmTransaction(airdropSig);

  // The Permanent Delegate. This MUST be the exact same key you later
  // pass as `permanent_delegate` to initialize_config - it is wired into
  // the mint's native Token-2022 PermanentDelegate extension below, and
  // Token-2022 itself (not just our program) checks this key's authority
  // when the delegate signs a recall transfer. If these two values ever
  // diverge, our program's bypass check still passes (it only compares
  // the signer against config.permanent_delegate) but Token-2022 rejects
  // the transfer outright, since the signer isn't actually authorized to
  // move tokens out of the account - the recall silently cannot work.
  // Replace with your real Squads multisig address before mainnet.
  const permanentDelegate = Keypair.generate();

  const mintKeypair = Keypair.generate();
  const mint = mintKeypair.publicKey;

  // Your deployed Transfer Hook / ART program ID (same program handles
  // the hook AND the reserve-gated mint_tokens instruction)
  const artProgramId = new PublicKey(
    "REPLACE_WITH_YOUR_DEPLOYED_PROGRAM_ID"
  );

  // Derive the mint-authority PDA - seeds must match transfer_hook_lib.rs
  // exactly: [b"mint-authority", mint]
  const [mintAuthorityPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("mint-authority"), mint.toBuffer()],
    artProgramId
  );

  // Derive the config PDA - seeds [b"config", mint], used later when
  // calling initialize_config (not shown in this script - that is an
  // Anchor program call, done via your Anchor client/IDL, not raw web3.js)
  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), mint.toBuffer()],
    artProgramId
  );

  const metadata: TokenMetadata = {
    mint,
    name: "AlphaTrade Aluminium Token",
    symbol: "ALAL",
    uri: "https://your-domain.com/aluminium-token-metadata.json",
    additionalMetadata: [
      ["backing", "Physical aluminium, 1 token = 1 gram"],
      ["custodian", "TBD - vault partner name"],
    ],
  };

  const extensions = [
    ExtensionType.TransferHook,
    ExtensionType.PermanentDelegate,
    ExtensionType.DefaultAccountState,
    ExtensionType.MetadataPointer,
  ];
  const mintLen = getMintLen(extensions);
  const metadataLen = pack(metadata).length + 4;
  const totalLen = mintLen + metadataLen;

  const lamports = await connection.getMinimumBalanceForRentExemption(totalLen);
  const decimals = 6;

  const transaction = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: issuer.publicKey,
      newAccountPubkey: mint,
      space: mintLen,
      lamports,
      programId: TOKEN_2022_PROGRAM_ID,
    }),

    createInitializeMetadataPointerInstruction(
      mint,
      issuer.publicKey,
      mint,
      TOKEN_2022_PROGRAM_ID
    ),

    createInitializeTransferHookInstruction(
      mint,
      issuer.publicKey,
      artProgramId,
      TOKEN_2022_PROGRAM_ID
    ),

    // Permanent Delegate - kept as a real wallet/multisig, since it needs
    // to actually SIGN recall transactions. The transfer_hook program
    // checks the *signer* against config.permanent_delegate to decide
    // whether to bypass compliance checks. Must match the value passed
    // to initialize_config's permanent_delegate argument exactly.
    createInitializePermanentDelegateInstruction(
      mint,
      permanentDelegate.publicKey,
      TOKEN_2022_PROGRAM_ID
    ),

    createInitializeDefaultAccountStateInstruction(
      mint,
      AccountState.Frozen,
      TOKEN_2022_PROGRAM_ID
    ),

    // KEY CHANGE: mint authority is now the program-controlled PDA,
    // not the issuer wallet. Freeze authority stays with the issuer/
    // multisig, since freezing is not part of the reserve-gating logic.
    createInitializeMintInstruction(
      mint,
      decimals,
      mintAuthorityPda,   // <-- mint authority = PDA, not issuer.publicKey
      issuer.publicKey,    // freeze authority
      TOKEN_2022_PROGRAM_ID
    ),

    createInitializeMetadataInstruction({
      programId: TOKEN_2022_PROGRAM_ID,
      metadata: mint,
      updateAuthority: issuer.publicKey,
      mint,
      mintAuthority: issuer.publicKey, // metadata init still needs a real
                                        // signer here per the spec; this
                                        // is separate from the token
                                        // mint authority set above
      name: metadata.name,
      symbol: metadata.symbol,
      uri: metadata.uri,
    })
  );

  const sig = await sendAndConfirmTransaction(connection, transaction, [
    issuer,
    mintKeypair,
  ]);

  console.log("Mint created:", mint.toBase58());
  console.log("Mint authority PDA:", mintAuthorityPda.toBase58());
  console.log("Config PDA:", configPda.toBase58());
  console.log("Permanent Delegate keypair:", permanentDelegate.publicKey.toBase58());
  console.log("Transaction signature:", sig);

  console.log(
    "\nNext steps (via your Anchor client, not raw web3.js):\n" +
    "1. Call initialize_config(compliance_authority, permanent_delegate, per_tx_cap) -\n" +
    "   permanent_delegate MUST be " + permanentDelegate.publicKey.toBase58() + " (the same key wired into the mint above)\n" +
    "2. Call initialize_reserve(lot_id, assay_ref, grams_committed)\n" +
    "3. Call initialize_extra_account_meta_list\n" +
    "4. Call add_verified_wallet for each KYC'd user\n" +
    "5. Call mint_tokens to issue tokens - this now checks the Reserve first"
  );
}

main().catch(console.error);

