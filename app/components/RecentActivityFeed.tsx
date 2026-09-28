"use client";

import { useEffect, useState, useCallback } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { MINT, DECIMALS } from "../lib/constants";
import { formatGrams, truncateAddress, timeAgo } from "../lib/formatters";

type ActivityRow = {
  signature: string;
  from: string;
  to: string;
  amountGrams: number;
  timestamp: number | null;
};

export default function RecentActivityFeed() {
  const { connection } = useConnection();
  const [rows, setRows] = useState<ActivityRow[] | null>(null);

  const refresh = useCallback(async () => {
    try {
      const sigs = await connection.getSignaturesForAddress(MINT, { limit: 10 }, "confirmed");
      if (sigs.length === 0) {
        setRows([]);
        return;
      }
      const txs = await connection.getParsedTransactions(
        sigs.map((s) => s.signature),
        { maxSupportedTransactionVersion: 0 }
      );

      const parsed: ActivityRow[] = [];
      txs.forEach((tx, i) => {
        if (!tx) return;
        for (const ix of tx.transaction.message.instructions) {
          const parsedIx = (ix as any).parsed;
          if (!parsedIx) continue;
          if (parsedIx.type !== "transferChecked" && parsedIx.type !== "transfer") continue;
          const info = parsedIx.info;
          const rawAmount = info.tokenAmount?.amount ?? info.amount;
          if (!rawAmount) continue;
          parsed.push({
            signature: sigs[i].signature,
            from: info.source,
            to: info.destination,
            amountGrams: Number(rawAmount) / 10 ** DECIMALS,
            timestamp: tx.blockTime ?? null,
          });
        }
      });
      setRows(parsed.slice(0, 8));
    } catch {
      setRows([]);
    }
  }, [connection]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 15000);
    return () => clearInterval(interval);
  }, [refresh]);

  return (
    <div className="border-t border-[#262626] pt-8 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#22c55e] opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#22c55e]" />
          </span>
          <h4 className="text-base font-bold uppercase tracking-wider text-[#ffffff]">
            Recent On-Chain Activity
          </h4>
        </div>
        <span className="text-sm font-mono text-[#a3a3a3]">Live Solana Devnet Feed</span>
      </div>

      <div className="overflow-hidden rounded-xl border border-[#262626] bg-[#000000]">
        {rows === null ? (
          <div className="py-8 text-center text-base text-[#a3a3a3]">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="py-8 text-center text-base text-[#a3a3a3]">No transfers yet.</div>
        ) : (
          <table className="w-full text-left text-base">
            <thead className="border-b border-[#262626] bg-[#0a0a0a] text-[#a3a3a3] font-bold">
              <tr>
                <th className="py-4 px-4 sm:px-6">From</th>
                <th className="py-4 px-4 sm:px-6">To</th>
                <th className="py-4 px-4 sm:px-6 text-right">Amount</th>
                <th className="py-4 px-4 sm:px-6 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262626]">
              {rows.map((tx) => (
                <tr key={tx.signature} className="hover:bg-[#0a0a0a]/80 transition-colors">
                  <td className="py-4 px-4 sm:px-6 font-mono text-[#ffffff]">
                    {truncateAddress(tx.from, 6, 5)}
                  </td>
                  <td className="py-4 px-4 sm:px-6 font-mono text-[#a3a3a3]">
                    {truncateAddress(tx.to, 6, 5)}
                  </td>
                  <td className="py-4 px-4 sm:px-6 text-right font-mono font-bold text-[#ea580c] tabular-nums">
                    {formatGrams(tx.amountGrams, 2)} g
                  </td>
                  <td className="py-4 px-4 sm:px-6 text-right font-mono text-sm text-[#a3a3a3]">
                    <a
                      href={`https://explorer.solana.com/tx/${tx.signature}?cluster=custom&customUrl=${encodeURIComponent(
                        connection.rpcEndpoint
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-[#ea580c] transition-colors"
                    >
                      {timeAgo(tx.timestamp)}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

