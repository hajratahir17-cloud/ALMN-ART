"use client";

import { useEffect, useState, useCallback } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { getMint } from "@solana/spl-token";
import { MINT, RESERVE_PDA, TOKEN_2022_PROGRAM_ID, gramsToDisplay } from "../lib/constants";
import { getProgram } from "../lib/anchor";
import { formatGrams } from "../lib/formatters";
import RecentActivityFeed from "./RecentActivityFeed";

export default function ReserveTab() {
  const { connection } = useConnection();
  const [gramsCommitted, setGramsCommitted] = useState<bigint | null>(null);
  const [gramsIssued, setGramsIssued] = useState<bigint | null>(null);
  const [lotId, setLotId] = useState<string | null>(null);
  const [circulatingSupply, setCirculatingSupply] = useState<bigint | null>(null);

  const refresh = useCallback(async () => {
    const program: any = getProgram(connection);
    const reserve = await program.account.reserve.fetchNullable(RESERVE_PDA).catch(() => null);
    if (reserve) {
      setGramsCommitted(BigInt((reserve as any).gramsCommitted.toString()));
      setGramsIssued(BigInt((reserve as any).gramsIssued.toString()));
      setLotId((reserve as any).lotId.toString());
    }
    const mintInfo = await getMint(connection, MINT, "confirmed", TOKEN_2022_PROGRAM_ID);
    setCirculatingSupply(mintInfo.supply);
  }, [connection]);

  useEffect(() => {
    refresh();
    const sub1 = connection.onAccountChange(RESERVE_PDA, refresh, "confirmed");
    const sub2 = connection.onAccountChange(MINT, refresh, "confirmed");
    return () => {
      connection.removeAccountChangeListener(sub1);
      connection.removeAccountChangeListener(sub2);
    };
  }, [connection, refresh]);

  const pctCommittedIssued =
    gramsCommitted && gramsCommitted > BigInt(0) && gramsIssued !== null
      ? (Number(gramsIssued) / Number(gramsCommitted)) * 100
      : 0;

  const matches = gramsIssued !== null && circulatingSupply !== null && gramsIssued === circulatingSupply;

  const issuedDisplay = gramsIssued !== null ? formatGrams(Number(gramsToDisplay(gramsIssued)), 2) : "...";
  const committedDisplay = gramsCommitted !== null ? formatGrams(Number(gramsToDisplay(gramsCommitted)), 2) : "...";
  const circulatingDisplay = circulatingSupply !== null ? formatGrams(Number(gramsToDisplay(circulatingSupply)), 2) : "...";

  return (
    <div className="p-10 sm:p-16 space-y-8">
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <div className="rounded-xl border border-[#262626] bg-[#000000] p-7">
          <div className="text-base font-bold text-[#c8ced3] mb-2.5 uppercase tracking-wider">grams issued</div>
          <div className="font-mono text-5xl font-bold tracking-tight text-[#ffffff] sm:text-6xl tabular-nums">
            {issuedDisplay}
          </div>
          <div className="mt-2 font-mono text-base text-[#a3a3a3]">g ALAL token supply</div>
        </div>

        <div className="rounded-xl border border-[#262626] bg-[#000000] p-7">
          <div className="text-base font-bold text-[#22c55e] mb-2.5 uppercase tracking-wider">grams committed</div>
          <div className="font-mono text-5xl font-bold tracking-tight text-[#ffffff] sm:text-6xl tabular-nums">
            {committedDisplay}
          </div>
          <div className="mt-2 font-mono text-base text-[#a3a3a3]">g physical reserve mass</div>
        </div>
      </div>

      <div className="rounded-xl border border-[#262626] bg-[#000000] p-6 space-y-4">
        <div className="flex items-center justify-between text-base">
          <span className="font-bold text-[#ffffff]">Committed reserve issued</span>
          <span className="font-mono font-bold text-[#c8ced3] text-lg">{pctCommittedIssued.toFixed(2)}%</span>
        </div>
        <div className="h-3.5 w-full overflow-hidden rounded-full bg-[#171717]">
          <div
            className="h-full bg-gradient-to-r from-[#c8ced3] to-[#22c55e] transition-all duration-300 rounded-full shadow-[0_0_10px_rgba(200,206,211,0.5)]"
            style={{ width: `${Math.min(100, pctCommittedIssued)}%` }}
          />
        </div>
      </div>

      <div className="border-t border-[#262626] pt-9 space-y-6 text-lg">
        <div className="flex items-center justify-between">
          <span className="text-[#a3a3a3] font-bold">Lot ID</span>
          <span className="font-mono font-bold text-[#c8ced3]">{lotId ?? "..."}</span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[#a3a3a3] font-bold">On-chain circulating supply</span>
          <span className="font-mono font-bold text-[#ffffff]">{circulatingDisplay} g</span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[#a3a3a3] font-bold">Matches grams issued</span>
          {gramsIssued !== null && circulatingSupply !== null ? (
            matches ? (
              <span className="rounded-md border border-[#22c55e] bg-[#22c55e]/15 px-4 py-1.5 font-bold text-[#22c55e]">
                Yes
              </span>
            ) : (
              <span className="rounded-md border border-[#c8ced3] bg-[#c8ced3]/15 px-4 py-1.5 font-bold text-[#c8ced3]">
                Mismatch
              </span>
            )
          ) : (
            <span className="text-[#a3a3a3]">...</span>
          )}
        </div>
      </div>

      <div className="pt-3 text-center">
        <p className="text-base text-[#a3a3a3]">
          This screen is read-only and requires no wallet connection - anyone can verify the token's backing
          independently.
        </p>
      </div>

      <RecentActivityFeed />
    </div>
  );
}

