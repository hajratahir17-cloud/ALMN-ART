"use client";

import { useState } from "react";
import Header, { Tab } from "../../components/Header";
import BalanceTab from "../../components/BalanceTab";
import TransferTab from "../../components/TransferTab";
import ReserveTab from "../../components/ReserveTab";

export default function Dashboard() {
  const [tab, setTab] = useState<Tab>("balance");

  return (
    <div className="relative min-h-screen bg-[#000000] text-[#ffffff] flex flex-col justify-between selection:bg-[#c8ced3]/30 selection:text-[#c8ced3]">
      <div
        className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(ellipse_70%_50%_at_50%_-10%,#c8ced3_0%,transparent_100%)] opacity-20"
        aria-hidden="true"
      />

      <div className="relative z-10 flex min-h-screen flex-col">
        <Header activeTab={tab} onTabChange={setTab} />

        <main className="flex-1 flex py-12 px-4 sm:px-10">
          <div className="mx-auto w-full max-w-[1280px] flex">
            <div className="w-full min-h-[72vh] flex flex-col justify-center rounded-2xl border border-[#262626] bg-[#0a0a0a] shadow-[0_12px_40px_-8px_rgba(0,0,0,0.8)] overflow-hidden">
              {tab === "balance" && <BalanceTab />}
              {tab === "transfer" && <TransferTab />}
              {tab === "reserve" && <ReserveTab />}
            </div>
          </div>
        </main>

        <footer className="w-full py-10 text-center border-t border-[#262626]">
          <p className="text-base text-[#a3a3a3]">
            Aluminium ART (ALAL) - reserve-backed, KYC-gated Token-2022 demo running on live Solana devnet.
          </p>
        </footer>
      </div>
    </div>
  );
}

