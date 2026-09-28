import { PublicKey } from "@solana/web3.js";

// Values from demo-mint.json, produced by scripts/seed.ts.
// Re-run the seed script and update these if you seed a new mint.
export const RPC_ENDPOINT =
  process.env.NEXT_PUBLIC_RPC_ENDPOINT || "http://127.0.0.1:8899";

export const PROGRAM_ID = new PublicKey(
  "FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e"
);
export const MINT = new PublicKey(
  "CESbaiJWH3Mwy7xN2V5gFVcXqjmuFKBTZXLtMixSzYnq"
);
export const CONFIG_PDA = new PublicKey(
  "Eqy7TXcrGnXNWM8NfVHWpP62ADp2ryAJeJkAoBNx2jfv"
);
export const RESERVE_PDA = new PublicKey(
  "GEnN4jEQFWDCD3QvcBwB42xFzKPT65nrhaSBJiS2D3Dk"
);
export const EXTRA_ACCOUNT_META_LIST_PDA = new PublicKey(
  "5VVmsE5wcJYbsxe4NXWFkukqW7ijaHboVnarskDwhJ6d"
);
export const DECIMALS = 6;

export const TOKEN_2022_PROGRAM_ID = new PublicKey(
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
);

export function allowlistPda(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("allow"), MINT.toBuffer(), owner.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function velocityPda(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vel"), MINT.toBuffer(), owner.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function gramsToDisplay(rawAmount: bigint | number | string): string {
  const n = typeof rawAmount === "bigint" ? rawAmount : BigInt(rawAmount);
  const whole = n / BigInt(10 ** DECIMALS);
  const frac = n % BigInt(10 ** DECIMALS);
  const fracStr = frac.toString().padStart(DECIMALS, "0").slice(0, 2);
  return `${whole}.${fracStr}`;
}
