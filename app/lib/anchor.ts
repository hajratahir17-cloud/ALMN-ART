import { AnchorProvider, Program } from "@coral-xyz/anchor";
import { Connection, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { AnchorWallet } from "@solana/wallet-adapter-react";
import idl from "./idl.json";
import { PROGRAM_ID } from "./constants";

// A minimal read-only "wallet" so we can build a Program instance for
// reading account data even before a real wallet connects.
const READONLY_WALLET: AnchorWallet = {
  publicKey: PublicKey.default,
  // These are never actually called for read-only fetches.
  signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T) => tx,
  signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) => txs,
} as unknown as AnchorWallet;

// Cast to `any` deliberately: the strict Idl type erases the specific
// account/instruction names our IDL declares, which would otherwise
// break every program.account.xxx / program.methods.xxx call below.
export function getProgram(connection: Connection, wallet?: AnchorWallet | null): Program<any> {
  const provider = new AnchorProvider(connection, wallet ?? READONLY_WALLET, {
    commitment: "confirmed",
  });
  return new Program(idl as any, provider);
}

export { PROGRAM_ID };
