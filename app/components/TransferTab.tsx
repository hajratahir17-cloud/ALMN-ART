"use client";

import { useEffect, useState, useCallback } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createTransferCheckedWithTransferHookInstruction,
} from "@solana/spl-token";
import {
  MINT,
  TOKEN_2022_PROGRAM_ID,
  CONFIG_PDA,
  DECIMALS,
  allowlistPda,
  velocityPda,
  gramsToDisplay,
} from "../lib/constants";
import { getProgram } from "../lib/anchor";
import { explainError, capExceededMessage, PlainError } from "../lib/errors";
import { formatGrams } from "../lib/formatters";
import RecentActivityFeed from "./RecentActivityFeed";

type Status = "idle" | "building" | "awaiting" | "confirming" | "confirmed" | "failed";

const VELOCITY_WINDOW_SECONDS = 86_400;

export default function TransferTab() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();

  const [isVerified, setIsVerified] = useState<boolean | null>(null);
  const [perTxCap, setPerTxCap] = useState<bigint | null>(null);
  const [usedInWindow, setUsedInWindow] = useState<bigint>(BigInt(0));

  const [recipient, setRecipient] = useState("");
  const [recipientValid, setRecipientValid] = useState<PublicKey | null>(null);
  const [recipientVerified, setRecipientVerified] = useState<boolean | null>(null);
  const [amount, setAmount] = useState("");

  const [status, setStatus] = useState<Status>("idle");
  const [statusError, setStatusError] = useState<PlainError | null>(null);
  const [signature, setSignature] = useState<string | null>(null);

  const refreshSelf = useCallback(async () => {
    if (!publicKey) return;
    const program: any = getProgram(connection);

    const allow = await program.account.allowlist.fetchNullable(allowlistPda(publicKey)).catch(() => null);
    setIsVerified(allow ? (allow as any).isVerified : false);

    const config = await program.account.config.fetchNullable(CONFIG_PDA).catch(() => null);
    if (config) setPerTxCap(BigInt((config as any).perTxCap.toString()));

    const vel = await program.account.velocity.fetchNullable(velocityPda(publicKey)).catch(() => null);
    if (vel) {
      const windowStart = Number((vel as any).windowStart.toString());
      const now = Math.floor(Date.now() / 1000);
      const expired = windowStart === 0 || now - windowStart > VELOCITY_WINDOW_SECONDS;
      setUsedInWindow(expired ? BigInt(0) : BigInt((vel as any).amountInWindow.toString()));
    } else {
      setUsedInWindow(BigInt(0));
    }
  }, [connection, publicKey]);

  useEffect(() => {
    refreshSelf();
    if (!publicKey) return;
    const subs = [
      connection.onAccountChange(allowlistPda(publicKey), refreshSelf, "confirmed"),
      connection.onAccountChange(velocityPda(publicKey), refreshSelf, "confirmed"),
    ];
    return () => subs.forEach((s) => connection.removeAccountChangeListener(s));
  }, [connection, publicKey, refreshSelf]);

  useEffect(() => {
    let cancelled = false;
    setRecipientVerified(null);
    try {
      const pk = new PublicKey(recipient);
      setRecipientValid(pk);
      const program: any = getProgram(connection);
      program.account.allowlist
        .fetchNullable(allowlistPda(pk))
        .then((info: any) => {
          if (!cancelled) setRecipientVerified(info ? info.isVerified : false);
        })
        .catch(() => !cancelled && setRecipientVerified(false));
    } catch {
      setRecipientValid(null);
    }
    return () => {
      cancelled = true;
    };
  }, [recipient, connection]);

  const remaining = perTxCap !== null ? perTxCap - usedInWindow : null;
  const amountRaw = amount ? BigInt(Math.floor(parseFloat(amount) * 10 ** DECIMALS || 0)) : BigInt(0);
  const amountExceedsCap = remaining !== null && amountRaw > remaining;

  const canSend =
    !!publicKey &&
    isVerified === true &&
    recipientValid !== null &&
    recipientVerified === true &&
    amountRaw > BigInt(0) &&
    !amountExceedsCap &&
    status !== "building" &&
    status !== "awaiting" &&
    status !== "confirming";

  let disabledReason: string | null = null;
  if (!publicKey) disabledReason = "Connect your wallet first.";
  else if (isVerified === false) disabledReason = "Verification required for your wallet.";
  else if (recipient && recipientValid === null) disabledReason = "Invalid recipient address.";
  else if (recipientValid && recipientVerified === false) disabledReason = "Recipient wallet is not verified.";
  else if (amountRaw <= BigInt(0)) disabledReason = "Enter an amount.";
  else if (amountExceedsCap && remaining !== null)
    disabledReason = capExceededMessage(gramsToDisplay(remaining < BigInt(0) ? BigInt(0) : remaining)).message;

  async function handleSend() {
    if (!publicKey || !recipientValid) return;
    setStatus("building");
    setStatusError(null);
    setSignature(null);
    try {
      const sourceAta = getAssociatedTokenAddressSync(MINT, publicKey, false, TOKEN_2022_PROGRAM_ID);
      const destAta = getAssociatedTokenAddressSync(MINT, recipientValid, false, TOKEN_2022_PROGRAM_ID);

      const ix = await createTransferCheckedWithTransferHookInstruction(
        connection,
        sourceAta,
        MINT,
        destAta,
        publicKey,
        amountRaw,
        DECIMALS,
        [],
        "confirmed",
        TOKEN_2022_PROGRAM_ID
      );
      const tx = new Transaction().add(ix);

      setStatus("awaiting");
      const sig = await sendTransaction(tx, connection);

      setStatus("confirming");
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");

      setSignature(sig);
      setStatus("confirmed");
      setAmount("");
      refreshSelf();
    } catch (err) {
      setStatusError(explainError(err));
      setStatus("failed");
    }
  }

  const remainingDisplay = remaining !== null ? formatGrams(Number(gramsToDisplay(remaining < BigInt(0) ? BigInt(0) : remaining)), 2) : "...";
  const usedDisplay = formatGrams(Number(gramsToDisplay(usedInWindow)), 2);
  const capDisplay = perTxCap !== null ? formatGrams(Number(gramsToDisplay(perTxCap)), 2) : "...";
  const capPercent =
    perTxCap && perTxCap > BigInt(0)
      ? Math.min(100, Number((usedInWindow * BigInt(100)) / perTxCap))
      : 0;

  const getProgressBarColor = (pct: number) => {
    if (pct >= 90) return "bg-[#c8ced3] shadow-[0_0_10px_rgba(200,206,211,0.8)]";
    if (pct >= 70) return "bg-[#f97316] shadow-[0_0_10px_rgba(249,115,22,0.6)]";
    return "bg-[#22c55e] shadow-[0_0_10px_rgba(34,197,94,0.6)]";
  };

  if (!publicKey) {
    return (
      <div className="flex min-h-[480px] items-center justify-center p-10 text-center sm:p-16 text-xl text-[#a3a3a3]">
        Connect your wallet to send a transfer.
      </div>
    );
  }

  return (
    <div className="p-10 sm:p-16 space-y-8">
      {perTxCap !== null && (
        <div className="rounded-xl border border-[#262626] bg-[#000000] p-7 space-y-4">
          <div className="flex items-center justify-between text-base text-[#a3a3a3]">
            <span className="font-semibold">Daily limit used</span>
            <span className="font-mono text-[#ffffff] font-bold text-lg">
              {usedDisplay} g / {capDisplay} g
            </span>
          </div>
          <div className="h-3 w-full overflow-hidden rounded-full bg-[#171717]">
            <div
              className={`h-full transition-all duration-300 rounded-full ${getProgressBarColor(capPercent)}`}
              style={{ width: `${capPercent}%` }}
            />
          </div>
          <div className="text-base text-[#a3a3a3]">
            <span className="font-mono text-[#c8ced3] font-bold">{remainingDisplay} g</span> remaining today
          </div>
        </div>
      )}

      {status === "confirmed" && signature && (
        <div className="rounded-xl border border-[#22c55e] bg-[#22c55e]/15 p-7 space-y-3 shadow-[0_0_16px_rgba(34,197,94,0.2)]">
          <div className="text-xl font-bold text-[#22c55e]">Transfer successful</div>
          <a
            href={`https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(
              connection.rpcEndpoint
            )}`}
            target="_blank"
            rel="noreferrer"
            className="text-base text-[#22c55e] underline hover:text-[#16a34a] font-medium"
          >
            View transaction on Explorer
          </a>
        </div>
      )}

      {status === "failed" && statusError && (
        <div className="rounded-xl border border-[#c8ced3] bg-[#c8ced3]/15 p-7 space-y-2 shadow-[0_0_16px_rgba(200,206,211,0.2)]">
          <div className="text-xl font-bold text-[#c8ced3]">{statusError.title}</div>
          <div className="text-base text-[#ffffff]">{statusError.message}</div>
        </div>
      )}

      <div className="space-y-2.5">
        <label className="text-base font-bold text-[#ffffff]">Recipient address</label>
        <input
          type="text"
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Solana address"
          className="w-full rounded-xl border border-[#262626] bg-[#000000] px-6 py-5 font-mono text-lg text-[#ffffff] placeholder-[#737373] focus:border-[#c8ced3] focus:outline-none transition-colors"
        />
        {recipient && (
          <div className="text-base font-bold">
            {recipientValid === null ? (
              <span className="text-[#c8ced3]">Invalid address</span>
            ) : recipientVerified === null ? (
              <span className="text-[#a3a3a3] font-normal">Checking verification...</span>
            ) : recipientVerified ? (
              <span className="text-[#22c55e]">Verified</span>
            ) : (
              <span className="text-[#c8ced3]">Not verified</span>
            )}
          </div>
        )}
      </div>

      <div className="space-y-2.5">
        <label className="text-base font-bold text-[#ffffff]">Amount (grams)</label>
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.00"
          className={`w-full rounded-xl border bg-[#000000] px-6 py-5 font-mono text-lg text-[#ffffff] placeholder-[#737373] focus:outline-none transition-colors ${
            amountExceedsCap
              ? "border-[#c8ced3] focus:border-[#c8ced3] ring-1 ring-[#c8ced3]"
              : "border-[#262626] focus:border-[#c8ced3]"
          }`}
        />
      </div>

      <div className="space-y-3 pt-2">
        {!canSend && disabledReason && (
          <div className="text-base font-bold text-[#c8ced3]">{disabledReason}</div>
        )}

        <button
          onClick={handleSend}
          disabled={!canSend}
          className={`w-full rounded-xl py-5 px-6 text-lg font-bold transition-all cursor-pointer ${
            !canSend
              ? "cursor-not-allowed border border-[#262626] bg-[#141414] text-[#737373]"
              : "bg-[#22c55e] text-[#000000] hover:bg-[#16a34a] hover:shadow-[0_0_18px_rgba(34,197,94,0.5)] active:scale-[0.99]"
          }`}
        >
          {status === "building"
            ? "Building transaction..."
            : status === "awaiting"
            ? "Awaiting wallet approval..."
            : status === "confirming"
            ? "Confirming on-chain..."
            : status === "confirmed"
            ? "Send Again"
            : status === "failed"
            ? "Retry Send"
            : "Send"}
        </button>
      </div>

      <RecentActivityFeed />
    </div>
  );
}

