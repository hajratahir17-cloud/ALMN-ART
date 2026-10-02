"use client";

import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { RPC_ENDPOINT } from "../lib/constants";

export type Tab = "balance" | "transfer" | "reserve";

const TABS: { id: Tab; label: string }[] = [
  { id: "balance", label: "Balance" },
  { id: "transfer", label: "Transfer" },
  { id: "reserve", label: "Proof of Reserve" },
];

const network = RPC_ENDPOINT.includes("127.0.0.1") || RPC_ENDPOINT.includes("localhost")
  ? "Localnet"
  : RPC_ENDPOINT.includes("devnet")
  ? "Devnet"
  : "Custom RPC";

export default function Header({
  activeTab,
  onTabChange,
}: {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
}) {
  return (
    <header className="sticky top-0 z-30 w-full border-b border-[#262626] bg-[#000000]/90 backdrop-blur-xl">
      <div className="mx-auto flex h-20 max-w-[1280px] items-center justify-between px-4 sm:px-8">
        <div className="flex items-center gap-4">
          <div className="relative flex h-12 w-12 items-center justify-center rounded-xl border border-[#c8ced3] bg-[#0a0a0a] shadow-[0_0_14px_rgba(34,197,94,0.45)]">
            <svg
              className="h-6 w-6 text-[#22c55e]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5" />
              <path d="M2 12l10 5 10-5" />
            </svg>
          </div>

          <div className="flex items-baseline gap-3">
            <span className="text-4xl font-bold tracking-tight text-[#ffffff]">
              Aluminium ART
            </span>
            <span className="font-mono text-lg font-bold text-[#c8ced3]">
              ALAL
            </span>
          </div>

          <span className="rounded-lg border border-[#262626] bg-[#121212] px-3.5 py-1.5 font-mono text-sm font-semibold text-[#c8ced3]">
            {network}
          </span>
        </div>

        <div className="flex items-center gap-7">
          <WalletMultiButton
            style={{
              backgroundColor: "#22c55e",
              color: "#000000",
              fontFamily: "var(--font-sans)",
              fontWeight: 700,
              fontSize: "18px",
              borderRadius: "0.75rem",
              height: "auto",
              padding: "0.85rem 1.75rem",
            }}
          />
        </div>
      </div>

      <div className="w-full border-t border-[#262626]">
        <div className="mx-auto flex max-w-[1280px] px-4 sm:px-8">
          <nav className="flex space-x-10" aria-label="Tabs">
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => onTabChange(tab.id)}
                  className={`relative py-5 text-xl font-bold transition-colors cursor-pointer focus:outline-none ${
                    isActive ? "text-[#ffffff]" : "text-[#a3a3a3] hover:text-[#ffffff]"
                  }`}
                >
                  <span>{tab.label}</span>
                  {isActive && (
                    <span
                      className="absolute inset-x-0 bottom-0 h-[3px] bg-[#c8ced3] shadow-[0_0_10px_rgba(200,206,211,0.7)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </header>
  );
}

