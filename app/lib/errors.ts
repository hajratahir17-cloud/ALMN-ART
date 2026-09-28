// Day 4 requirement: map every #[error_code] variant (and the native
// Token-2022 / Anchor errors we can actually hit) to plain-language text.
// Never show a user a hex code or a raw AnchorError dump.

export type PlainError = {
  title: string;
  message: string;
};

// Every named error our own program can return, from lib.rs's #[error_code].
const PROGRAM_ERRORS: Record<string, PlainError> = {
  NotVerified: {
    title: "Verification required",
    message: "This wallet hasn't completed identity verification yet.",
  },
  Unauthorized: {
    title: "Not authorized",
    message: "You don't have permission to perform this action.",
  },
  CapExceeded: {
    title: "Daily limit reached",
    message: "This transfer would exceed the daily spending limit.",
  },
  ReserveExceeded: {
    title: "Insufficient reserve",
    message: "This would issue more tokens than the physical reserve backs.",
  },
  MathOverflow: {
    title: "Amount too large",
    message: "That number is too large to process safely.",
  },
};

// Errors that come from Anchor's own account-validation layer, or from
// Token-2022 itself (a native, non-Anchor program) - not our own named
// errors, but things a real user can genuinely encounter.
const INFRASTRUCTURE_ERRORS: { match: string; error: PlainError }[] = [
  {
    match: "AccountNotInitialized",
    error: {
      title: "Verification required",
      message: "This wallet hasn't completed identity verification yet.",
    },
  },
  {
    match: "Account is frozen",
    error: {
      title: "Account frozen",
      message: "This account is frozen and cannot send or receive tokens yet.",
    },
  },
  {
    match: "insufficient funds",
    error: {
      title: "Insufficient balance",
      message: "This wallet doesn't have enough tokens for this transfer.",
    },
  },
  {
    match: "0x1",
    error: {
      title: "Insufficient balance",
      message: "This wallet doesn't have enough tokens for this transfer.",
    },
  },
];

/**
 * Given a remaining-cap amount (in raw token units) and the per-tx cap,
 * builds the exact plain-language string the plan requires:
 * "Daily limit reached - X g remaining"
 */
export function capExceededMessage(remainingGrams: string): PlainError {
  return {
    title: "Daily limit reached",
    message: `Daily limit reached - ${remainingGrams} g remaining.`,
  };
}

/**
 * Translates any error thrown by an Anchor .rpc() call, a wallet-adapter
 * send, or a raw SendTransactionError into a plain-language {title, message}
 * - never a hex code, never a raw stack dump.
 */
export function explainError(err: unknown): PlainError {
  const raw = errorToString(err);

  for (const [name, plain] of Object.entries(PROGRAM_ERRORS)) {
    if (raw.includes(name)) return plain;
  }
  for (const { match, error } of INFRASTRUCTURE_ERRORS) {
    if (raw.includes(match)) return error;
  }

  // Genuinely unrecognized - still plain language, no hex/stack noise.
  return {
    title: "Transfer failed",
    message: "Something went wrong and the transfer could not be completed.",
  };
}

function errorToString(err: unknown): string {
  if (!err) return "";
  const anyErr = err as any;
  const logs: string[] = anyErr?.logs || anyErr?.transactionLogs || [];
  return `${String(err)}\n${logs.join("\n")}`;
}

