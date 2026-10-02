"use client";

import Link from "next/link";

const FEATURES = [
  {
    title: "Reserve-Backed",
    desc: "Every token is backed 1:1 by real physical aluminium held in verified storage. The system will not let more tokens exist than there is metal to back them.",
  },
  {
    title: "KYC-Gated",
    desc: "Only identity-verified wallets can hold or send tokens. Every transfer is checked automatically, before it can complete.",
  },
  {
    title: "Spending Limits",
    desc: "Every wallet has a per-transaction cap and a rolling 24-hour limit, enforced on-chain, not just in a dashboard.",
  },
  {
    title: "Compliance Recall",
    desc: "A designated compliance authority can recover tokens from any wallet when legally required, independent of that wallet's normal permissions.",
  },
];

export default function Landing() {
  return (
    <div className="relative min-h-screen bg-[#000000] text-[#ffffff] flex flex-col selection:bg-[#c8ced3]/30 selection:text-[#c8ced3]">
      <div
        className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(ellipse_70%_50%_at_50%_-10%,#c8ced3_0%,transparent_100%)] opacity-20"
        aria-hidden="true"
      />

      <div className="relative z-10 flex min-h-screen flex-col">
        {/* Top bar */}
        <header className="w-full border-b border-[#262626]">
          <div className="mx-auto flex h-20 max-w-[1280px] items-center justify-between px-4 sm:px-10">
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
                <span className="text-2xl font-bold tracking-tight text-[#ffffff]">Aluminium ART</span>
                <span className="font-mono text-base font-bold text-[#c8ced3]">ALAL</span>
              </div>
            </div>
            <Link
              href="/dashboard"
              className="rounded-xl bg-[#22c55e] px-6 py-3 text-sm font-bold text-[#000000] hover:bg-[#16a34a] hover:shadow-[0_0_18px_rgba(34,197,94,0.5)] transition-all"
            >
              Enter App
            </Link>
          </div>
        </header>

        {/* Hero */}
        <main className="flex-1">
          <div className="mx-auto max-w-[1100px] px-6 sm:px-10 py-24 text-center">
            <span className="inline-block rounded-full border border-[#262626] bg-[#121212] px-4 py-1.5 font-mono text-sm font-semibold text-[#c8ced3] mb-8">
              Live on Solana Devnet
            </span>
            <h1 className="text-5xl sm:text-6xl font-bold tracking-tight leading-tight">
              Own Real Aluminium.
              <br />
              <span className="text-[#c8ced3]">Digitally.</span>
            </h1>
            <p className="mt-7 text-xl text-[#a3a3a3] leading-relaxed max-w-[700px] mx-auto">
              Aluminium ART lets verified users digitally own a share of real,
              physical aluminium, kept safely in secure storage. Every token
              is backed 1:1 by real metal, built on Solana using Token-2022.
            </p>
            <div className="mt-10 flex items-center justify-center gap-4">
              <Link
                href="/dashboard"
                className="rounded-xl bg-[#22c55e] px-8 py-4 text-base font-bold text-[#000000] hover:bg-[#16a34a] hover:shadow-[0_0_22px_rgba(34,197,94,0.6)] transition-all"
              >
                Enter App
              </Link>
              <a
                href="https://github.com/hajratahir17-cloud/ALMN-ART"
                target="_blank"
                rel="noreferrer"
                className="rounded-xl border border-[#262626] px-8 py-4 text-base font-bold text-[#ffffff] hover:border-[#c8ced3] transition-all"
              >
                View Source
              </a>
            </div>
          </div>

          {/* Feature grid */}
          <div className="mx-auto max-w-[1400px] px-6 sm:px-10 pb-24">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {FEATURES.map((f) => (
                <div
                  key={f.title}
                  className="rounded-2xl border border-[#262626] bg-[#0a0a0a] p-7 hover:border-[#c8ced3]/50 transition-colors"
                >
                  <div className="h-2 w-2 rounded-full bg-[#22c55e] mb-5" />
                  <h3 className="text-lg font-bold mb-3">{f.title}</h3>
                  <p className="text-sm text-[#a3a3a3] leading-relaxed">{f.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* What this is */}
          <div className="border-t border-[#262626]">
            <div className="mx-auto max-w-[1100px] px-6 sm:px-10 py-20 text-center">
              <h2 className="text-3xl font-bold mb-6">The Problem This Solves</h2>
              <p className="text-lg text-[#a3a3a3] leading-relaxed max-w-[750px] mx-auto">
                Buying and trading physical metal today is slow, requires
                large amounts, and is hard for an everyday person to access.
                Aluminium ART removes those barriers, offering fast,
                affordable, and transparent ownership of a real asset in
                small amounts, while bringing informal metal trading into a
                safer, regulated system - built for the PVARA regulatory
                sandbox.
              </p>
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

