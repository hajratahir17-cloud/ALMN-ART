"use client";

import { useEffect, useState, useCallback } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { getAccount, TokenAccountNotFoundError, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MINT, TOKEN_2022_PROGRAM_ID, allowlistPda, gramsToDisplay } from "../lib/constants";
import { getProgram } from "../lib/anchor";

export default function BalanceTab() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();

  const [balance, setBalance] = useState<bigint | null>(null);
  const [hasAta, setHasAta] = useState(true);
  const [isVerified, setIsVerified] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!publicKey) return;
    setLoading(true);
    try {
      const ata = getAssociatedTokenAddressSync(MINT, publicKey, false, TOKEN_2022_PROGRAM_ID);
      try {
        const acc = await getAccount(connection, ata, "confirmed", TOKEN_2022_PROGRAM_ID);
        setBalance(acc.amount);
        setHasAta(true);
      } catch (e) {
        if (e instanceof TokenAccountNotFoundError) {
          setBalance(BigInt(0));
          setHasAta(false);
        } else {
          throw e;
        }
      }

      const program: any = getProgram(connection);
      const allowlist = allowlistPda(publicKey);
      const info = await program.account.allowlist.fetchNullable(allowlist).catch(() => null);
      setIsVerified(info ? (info as any).isVerified : false);
    } finally {
      setLoading(false);
    }
  }, [connection, publicKey]);

  useEffect(() => {
    refresh();
    if (!publicKey) return;
    const ata = getAssociatedTokenAddressSync(MINT, publicKey, false, TOKEN_2022_PROGRAM_ID);
    const sub1 = connection.onAccountChange(ata, () => refresh(), "confirmed");
    const sub2 = connection.onAccountChange(allowlistPda(publicKey), () => refresh(), "confirmed");
    return () => {
      connection.removeAccountChangeListener(sub1);
      connection.removeAccountChangeListener(sub2);
    };
  }, [connection, publicKey, refresh]);

  if (!publicKey) {
    return (
      <div className="flex min-h-[480px] flex-col items-center justify-center p-10 text-center sm:p-16">
        <h3 className="text-4xl font-bold tracking-tight text-[#ffffff]">Connect your wallet</h3>
        <p className="mt-4 max-w-lg text-lg text-[#a3a3a3] leading-relaxed">
          Connect a Solana wallet to view your token balance and KYC verification status.
        </p>
        <button
          onClick={() => setVisible(true)}
          className="mt-9 rounded-xl bg-[#22c55e] px-9 py-4.5 text-base font-bold text-[#000000] shadow-[0_0_16px_rgba(34,197,94,0.4)] transition-all hover:bg-[#16a34a] hover:shadow-[0_0_22px_rgba(34,197,94,0.6)] active:scale-95 cursor-pointer"
        >
          Connect Wallet
        </button>
      </div>
    );
  }

  return (
    <div className="p-10 sm:p-16">
      <div className="flex items-baseline gap-5">
        <span className="font-mono text-8xl font-bold tracking-tight text-[#ffffff] sm:text-9xl tabular-nums">
          {loading && balance === null ? "..." : gramsToDisplay(balance ?? BigInt(0))}
        </span>
        <span className="text-4xl font-bold text-[#c8ced3] sm:text-5xl">g ALAL</span>
      </div>

      {!hasAta && (
        <div className="mt-5 text-lg text-[#a3a3a3]">
          No token account yet - it will be created on your first transfer.
        </div>
      )}

      <div className="mt-8 flex items-center gap-3">
        {isVerified === null ? (
          <span className="text-base text-[#a3a3a3]">Checking verification...</span>
        ) : isVerified ? (
          <span className="rounded-full border border-[#22c55e] bg-[#22c55e]/15 px-6 py-2 text-base font-bold text-[#22c55e] shadow-[0_0_10px_rgba(34,197,94,0.3)]">
            Verified
          </span>
        ) : (
          <span className="rounded-full border border-[#c8ced3] bg-[#c8ced3]/15 px-6 py-2 text-base font-bold text-[#c8ced3] shadow-[0_0_10px_rgba(200,206,211,0.3)]">
            Verification Required
          </span>
        )}
      </div>

      <div className="mt-12 border-t border-[#262626] pt-9">
        <div className="flex items-start sm:items-center gap-3 text-base">
          <span className="mt-2 sm:mt-0 h-2.5 w-2.5 rounded-full bg-[#c8ced3] shrink-0" />
          <p className="leading-relaxed">
            <span className="font-bold text-[#ffffff]">Permanent Delegate Authority: </span>
            <span className="text-[#a3a3a3]">
              Token-2022 mint configured with Permanent Delegate capable of compliance-driven recall and transfer freeze.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}

