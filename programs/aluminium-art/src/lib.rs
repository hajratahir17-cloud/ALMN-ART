// Aluminium ART Token - Transfer Hook + Reserve-Gated Issuance Program
//
// This program is the compliance and issuance engine for the aluminium
// token. It plugs into Solana's Token-2022 program via the Transfer
// Hook extension, meaning Token-2022 automatically calls this program
// on every single transfer to ask "is this allowed?"
//
// What this program enforces:
//   1. Reserve-gated minting  - tokens cannot be minted beyond verified
//      physical aluminium recorded on-chain (Day 2 requirement)
//   2. Per-user Velocity caps - a rolling-window transaction limit,
//      enforced inside the hook itself (Day 2 requirement)
//   3. Permanent Delegate bypass - compliance recalls are no longer
//      blocked by the KYC check (Day 3, constraint #3)
//
// Allowlist is one small PDA per (mint, owner) - each user gets their
// own tiny record, rather than one giant shared list.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface};
use sha2::{Digest, Sha256};
use spl_tlv_account_resolution::{account::ExtraAccountMeta, seeds::Seed, state::ExtraAccountMetaList};
use spl_transfer_hook_interface::instruction::{ExecuteInstruction, TransferHookInstruction};

// This becomes your program's real on-chain address after `anchor build`
// generates a keypair and `anchor keys sync` fills it in automatically.
declare_id!("FC1PDDpAGmfFwN8NP44soKd9oRAnRLdBb1D4Luaz2P3e");

// How long a "velocity window" lasts before it resets, in seconds.
// 86400 seconds = 24 hours, so each wallet gets a fresh transfer
// allowance once per day.
const VELOCITY_WINDOW_SECONDS: i64 = 86_400;

#[program]
pub mod aluminium_art {
    use super::*;

    // =================================================================
    // SECTION 1: ONE-TIME SETUP INSTRUCTIONS
    // These only run once, right after the token mint itself is created.
    // =================================================================

    /// Creates the Config account for this mint. Config is the
    /// "rulebook" - it records who is allowed to manage KYC and the
    /// reserve (compliance_authority), who is allowed to recall tokens
    /// for legal reasons (permanent_delegate), and the maximum amount
    /// any single wallet can move per transfer/window (per_tx_cap).
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        compliance_authority: Pubkey,
        permanent_delegate: Pubkey,
        per_tx_cap: u64,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.mint = ctx.accounts.mint.key();
        config.compliance_authority = compliance_authority;
        config.permanent_delegate = permanent_delegate;
        config.per_tx_cap = per_tx_cap;
        // "bump" values are saved so later instructions can re-derive
        // these same PDA addresses without recalculating them each time.
        config.bump = ctx.bumps.config;
        config.mint_authority_bump = ctx.bumps.mint_authority;
        Ok(())
    }

    /// Creates the Reserve account for this mint. Reserve is the
    /// "proof of backing" record: grams_committed is how much real
    /// aluminium has been verified and put into custody, grams_issued
    /// is how many tokens' worth have actually been minted so far.
    /// These two numbers must never let grams_issued exceed
    /// grams_committed - that rule is enforced in mint_tokens() below.
    pub fn initialize_reserve(
        ctx: Context<InitializeReserve>,
        lot_id: u64,
        assay_ref: [u8; 32], // hash/reference to an off-chain Certificate of Analysis
        grams_committed: u64,
    ) -> Result<()> {
        // Only the compliance authority (set in Config) is allowed to
        // create/manage the reserve - prevents a random wallet from
        // declaring fake aluminium backing.
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );
        let reserve = &mut ctx.accounts.reserve;
        reserve.mint = ctx.accounts.mint.key();
        reserve.lot_id = lot_id;
        reserve.assay_ref = assay_ref;
        reserve.grams_committed = grams_committed;
        reserve.grams_issued = 0; // nothing minted yet at setup time
        reserve.bump = ctx.bumps.reserve;
        Ok(())
    }

    /// Registers, with Token-2022 itself, which extra accounts this
    /// hook program needs every time it's called during a transfer.
    /// Token-2022 doesn't automatically know your hook needs the
    /// Allowlist/Velocity/Config PDAs - this instruction tells it, once,
    /// so it can auto-attach them on every future transfer.
    pub fn initialize_extra_account_meta_list(
        ctx: Context<InitializeExtraAccountMetaList>,
    ) -> Result<()> {
        // Each entry below describes ONE extra account Token-2022 must
        // resolve and pass in automatically. The seeds are built
        // dynamically using Seed::AccountKey, which points at the
        // position of another account already in the transfer's
        // account list (e.g. index 1 = the mint, index 3 = the sender).
        let account_metas = vec![
            // Entry 1: the SENDER's Allowlist PDA - seeds [b"allow", mint, source_owner]
            ExtraAccountMeta::new_with_seeds(
                &[
                    Seed::Literal { bytes: b"allow".to_vec() },
                    Seed::AccountKey { index: 1 }, // mint account's position in the Execute account list
                    Seed::AccountKey { index: 3 }, // source owner account's position
                ],
                false, // not a signer
                false, // not writable - we only read the KYC flag during transfer
            )?,
            // Entry 2: the RECEIVER's Allowlist PDA - seeds [b"allow", mint, destination_owner].
            // There is no standalone "destination_owner" account in the standard
            // 5-account Execute list (0=source,1=mint,2=destination,3=owner,
            // 4=extra_account_meta_list) - the owner has to be read directly out of
            // the destination token account's data (owner field lives at byte
            // offset 32 in the base SPL Token / Token-2022 account layout).
            ExtraAccountMeta::new_with_seeds(
                &[
                    Seed::Literal { bytes: b"allow".to_vec() },
                    Seed::AccountKey { index: 1 },
                    Seed::AccountData { account_index: 2, data_index: 32, length: 32 },
                ],
                false,
                false,
            )?,
            // Entry 3: the SENDER's Velocity PDA - seeds [b"vel", mint, source_owner]
            ExtraAccountMeta::new_with_seeds(
                &[
                    Seed::Literal { bytes: b"vel".to_vec() },
                    Seed::AccountKey { index: 1 },
                    Seed::AccountKey { index: 3 },
                ],
                false,
                true, // writable - the hook updates the rolling window total here
            )?,
            // Entry 4: the Config PDA - seeds [b"config", mint]
            // Needed to read per_tx_cap and the permanent_delegate address
            ExtraAccountMeta::new_with_seeds(
                &[
                    Seed::Literal { bytes: b"config".to_vec() },
                    Seed::AccountKey { index: 1 },
                ],
                false,
                false,
            )?,
        ];

        // Work out how many bytes this list needs, and how much rent
        // (SOL) is required to keep it permanently stored on-chain.
        let account_size = ExtraAccountMetaList::size_of(account_metas.len())? as u64;
        let lamports = Rent::get()?.minimum_balance(account_size as usize);

        // Build the PDA "signer seeds" so this program can sign for
        // creating its own extra_account_meta_list account.
        let mint_key = ctx.accounts.mint.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"extra-account-metas",
            mint_key.as_ref(),
            &[ctx.bumps.extra_account_meta_list],
        ]];

        // Actually allocate the account on-chain via a CPI (Cross-Program
        // Invocation) into the System Program - the same program that
        // creates any regular account.
        anchor_lang::system_program::create_account(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::CreateAccount {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.extra_account_meta_list.to_account_info(),
                },
            )
            .with_signer(signer_seeds),
            lamports,
            account_size,
            ctx.program_id,
        )?;

        // Write the actual list (built above) into that new account's data.
        ExtraAccountMetaList::init::<ExecuteInstruction>(
            &mut ctx.accounts.extra_account_meta_list.try_borrow_mut_data()?,
            &account_metas,
        )?;

        Ok(())
    }

    // =================================================================
    // SECTION 2: KYC / ALLOWLIST MANAGEMENT
    // Called by the compliance authority whenever a user's verification
    // status changes.
    // =================================================================

    /// Marks a wallet as KYC-verified. Creates its Allowlist PDA if it
    /// doesn't exist yet (init_if_needed), or just flips it to true if
    /// it already exists (e.g. re-verifying someone previously revoked).
    /// Also ensures the wallet's Velocity PDA exists - transfer_hook reads
    /// it on every transfer and expects it already initialized, so it has
    /// to be created no later than the moment a wallet becomes eligible
    /// to send tokens. init_if_needed here is idempotent: if the wallet is
    /// being re-verified after a revoke, its existing rolling-window
    /// totals are left untouched rather than reset.
    pub fn add_verified_wallet(ctx: Context<UpdateAllowlist>) -> Result<()> {
        // Only the compliance authority can approve someone - prevents
        // users from verifying themselves.
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );
        let allow = &mut ctx.accounts.allowlist;
        allow.owner = ctx.accounts.owner.key();
        allow.mint = ctx.accounts.config.mint;
        allow.is_verified = true;
        allow.bump = ctx.bumps.allowlist;
        Ok(())
    }

    /// Flips a wallet's Allowlist entry back to unverified - used for
    /// compliance breaches or failed re-verification. Does not delete
    /// the account, so it can simply be flipped back to true later.
    pub fn revoke_wallet(ctx: Context<UpdateAllowlist>) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );
        ctx.accounts.allowlist.is_verified = false;
        Ok(())
    }

    // =================================================================
    // SECTION 3: RESERVE-GATED ISSUANCE
    // Everything to do with keeping token supply tied to real aluminium.
    // =================================================================

    /// Increases the recorded physical reserve. Run this every time NEW
    /// aluminium is verified and placed into custody - only after this
    /// runs does the corresponding amount become available to mint.
    pub fn update_reserve(ctx: Context<UpdateReserve>, additional_grams: u64) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );
        let reserve = &mut ctx.accounts.reserve;
        // checked_add prevents silent integer overflow - if the numbers
        // ever got large enough to wrap around, this fails loudly
        // instead of corrupting the reserve total.
        reserve.grams_committed = reserve
            .grams_committed
            .checked_add(additional_grams)
            .ok_or(HookError::MathOverflow)?;
        Ok(())
    }

    /// The ONLY instruction capable of creating new tokens. This is the
    /// core of "reserve-gated minting": it checks that grams_issued
    /// (after adding this new amount) would NOT exceed grams_committed,
    /// and refuses if it would. This makes "mint without real backing"
    /// impossible at the protocol level, not just against internal policy.
    pub fn mint_tokens(ctx: Context<MintTokens>, amount: u64) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );

        // Step 1: check the reserve BEFORE minting anything.
        let reserve = &mut ctx.accounts.reserve;
        let new_issued = reserve
            .grams_issued
            .checked_add(amount)
            .ok_or(HookError::MathOverflow)?;
        require!(new_issued <= reserve.grams_committed, HookError::ReserveExceeded);
        reserve.grams_issued = new_issued;

        // Step 2: actually mint the tokens, signing as the program's
        // own PDA mint authority (not a human wallet - this is what
        // makes the reserve check unbypassable, since nobody else
        // holds the private key for this authority; it doesn't exist).
        let mint_key = ctx.accounts.mint.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"mint-authority",
            mint_key.as_ref(),
            &[ctx.accounts.config.mint_authority_bump],
        ]];

        token_interface::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                token_interface::MintTo {
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.mint_authority.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
        )?;

        Ok(())
    }

    /// Call this AFTER tokens have been burned for a redemption (the
    /// user cashed in their tokens for real aluminium/cash). Reduces
    /// grams_issued so future mint_tokens calls correctly see the
    /// freed-up capacity.
    pub fn record_redemption(ctx: Context<UpdateReserve>, amount_burned: u64) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.config.compliance_authority,
            HookError::Unauthorized
        );
        let reserve = &mut ctx.accounts.reserve;
        reserve.grams_issued = reserve
            .grams_issued
            .checked_sub(amount_burned)
            .ok_or(HookError::MathOverflow)?;
        Ok(())
    }

    // =================================================================
    // SECTION 4: THE TRANSFER HOOK ITSELF
    // This is what Token-2022 automatically calls on every transfer.
    // =================================================================

    pub fn transfer_hook(ctx: Context<TransferHook>, amount: u64) -> Result<()> {
        transfer_hook_logic(ctx.accounts, amount)
    }

    // =================================================================
    // FALLBACK - MUST live inside this #[program] module (confirmed by
    // reading Anchor's own dispatch.rs codegen for this installed
    // version). It is NOT called directly by us - Anchor's generated
    // dispatcher only reaches this when incoming instruction data
    // doesn't match any of the instructions above by discriminator.
    // Token-2022 always calls Transfer Hook programs using a raw,
    // standardized format (from the SPL Transfer Hook interface), which
    // never matches an Anchor discriminator - so every hook call lands
    // here, and this function translates it into a proper call to
    // transfer_hook() above.
    // =================================================================
    pub fn fallback<'info>(
        program_id: &Pubkey,
        accounts: &'info [AccountInfo<'info>],
        data: &[u8],
    ) -> Result<()> {
        let instruction = TransferHookInstruction::unpack(data)?;
        let amount = match instruction {
            TransferHookInstruction::Execute { amount } => amount,
            _ => return Err(ProgramError::InvalidInstructionData.into()),
        };

        // A program invoking itself via a real CPI (invoke()) is not
        // reliably supported by every validator/runtime version - it
        // failed here with "Unknown program" purely from the self-
        // recursion, regardless of account layout. Building a full
        // Context<TransferHook> here doesn't work either: Context's
        // accounts field is `&'info mut T`, which requires the exact
        // 'info lifetime fallback was called with - a local stack
        // variable can't satisfy that for a universally-generic 'info.
        // So skip Context entirely: deserialize the accounts the same
        // way Anchor would, then call the shared logic function (below,
        // outside this module) directly on a plain &mut reference.
        let mut bumps = TransferHookBumps::default();
        let mut reallocs = std::collections::BTreeSet::new();
        let mut remaining_accounts: &[AccountInfo] = accounts;
        let mut accounts = TransferHook::try_accounts(
            program_id,
            &mut remaining_accounts,
            data,
            &mut bumps,
            &mut reallocs,
        )?;
        transfer_hook_logic(&mut accounts, amount)?;
        accounts.exit(program_id)
    }
}

// Shared logic behind transfer_hook, factored out so both the normal
// Anchor-dispatched path and fallback() (used by every real Token-2022
// call) can run the exact same checks without going through Context,
// whose accounts field requires a full 'info-lifetime mutable borrow
// that fallback's locally-constructed accounts struct can't provide.
fn transfer_hook_logic(accounts: &mut TransferHook, amount: u64) -> Result<()> {
    let config = &accounts.config;

    // BYPASS CHECK: if the Permanent Delegate is the one signing this
    // transfer, it's a compliance recall (a legally authorized seizure
    // of tokens), not a normal trade between two users. Skip every
    // other check so a legitimate recall can never be blocked by the
    // very rules it exists to enforce.
    if accounts.owner.key() == config.permanent_delegate {
        msg!("Permanent Delegate recall - compliance checks bypassed");
        return Ok(());
    }

    // CHECK 1: both wallets must be KYC verified.
    require!(accounts.source_allowlist.is_verified, HookError::NotVerified);
    require!(accounts.destination_allowlist.is_verified, HookError::NotVerified);

    // CHECK 2: no single transfer can exceed the cap, regardless of the
    // rolling window state.
    require!(amount <= config.per_tx_cap, HookError::CapExceeded);

    // CHECK 3: rolling 24-hour velocity cap on the SENDER.
    let clock = Clock::get()?;
    let velocity = &mut accounts.source_velocity;

    // If this is the wallet's first-ever transfer (window_start still
    // zero) or the previous window has expired, start a fresh window
    // right now.
    if velocity.window_start == 0
        || clock.unix_timestamp - velocity.window_start > VELOCITY_WINDOW_SECONDS
    {
        velocity.window_start = clock.unix_timestamp;
        velocity.amount_in_window = 0;
    }

    // Add this transfer to the running total for the window, and
    // reject if it would push the wallet over its cap.
    let new_total = velocity
        .amount_in_window
        .checked_add(amount)
        .ok_or(HookError::MathOverflow)?;
    require!(new_total <= config.per_tx_cap, HookError::CapExceeded);
    velocity.amount_in_window = new_total;

    msg!("Transfer of {} approved - KYC and velocity checks passed", amount);
    Ok(())
}

// =====================================================================
// STATE - the actual data stored on-chain in each account type
// =====================================================================

/// One per mint. The rulebook: who's in charge, and what the limits are.
#[account]
pub struct Config {
    pub mint: Pubkey,
    pub compliance_authority: Pubkey, // manages KYC and the reserve
    pub permanent_delegate: Pubkey,    // allowed to bypass compliance for recalls
    pub per_tx_cap: u64,                // max grams per transfer / per rolling window
    pub bump: u8,
    pub mint_authority_bump: u8,
}

/// One per mint. The proof-of-backing ledger.
#[account]
pub struct Reserve {
    pub mint: Pubkey,
    pub lot_id: u64,           // off-chain batch/lot reference
    pub assay_ref: [u8; 32],    // hash of the purity Certificate of Analysis
    pub grams_committed: u64,    // verified physical aluminium in custody
    pub grams_issued: u64,        // tokens actually minted so far
    pub bump: u8,
}

/// One per (mint, wallet) pair. A simple KYC yes/no flag.
#[account]
pub struct Allowlist {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub is_verified: bool,
    pub bump: u8,
}

/// One per (mint, wallet) pair. Tracks the rolling 24-hour transfer total.
#[account]
pub struct Velocity {
    pub window_start: i64,       // unix timestamp the current window began
    pub amount_in_window: u64,     // total transferred so far in this window
}

/// All the specific, named failure reasons this program can return.
/// Naming errors (instead of just failing generically) is what lets
/// tests assert exactly WHY something failed, not just THAT it failed.
#[error_code]
pub enum HookError {
    #[msg("Wallet is not KYC verified")]
    NotVerified,
    #[msg("Not authorized for this action")]
    Unauthorized,
    #[msg("Transfer exceeds the per-user cap")]
    CapExceeded,
    #[msg("Mint amount exceeds committed physical reserve")]
    ReserveExceeded,
    #[msg("Math overflow")]
    MathOverflow,
}

// =====================================================================
// ACCOUNT CONTEXTS
// Each struct below lists exactly which accounts a given instruction
// needs, and Anchor automatically validates them (checking PDAs,
// signers, ownership) before the instruction's actual code even runs.
// =====================================================================

/// Accounts needed by initialize_config.
#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub payer: Signer<'info>, // pays for creating the Config account
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        init, // create this account now
        payer = payer,
        space = 8 + 32 + 32 + 32 + 8 + 1 + 1, // discriminator + fields, see Config struct above
        seeds = [b"config", mint.key().as_ref()],
        bump
    )]
    pub config: Account<'info, Config>,
    /// CHECK: PDA with no data, becomes the mint's real Token-2022 mint authority
    #[account(seeds = [b"mint-authority", mint.key().as_ref()], bump)]
    pub mint_authority: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Accounts needed by initialize_reserve.
#[derive(Accounts)]
pub struct InitializeReserve<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>, // must match config.compliance_authority
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(seeds = [b"config", mint.key().as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = payer,
        space = 8 + 32 + 8 + 32 + 8 + 8 + 1, // discriminator + fields, see Reserve struct above
        seeds = [b"reserve", mint.key().as_ref()],
        bump
    )]
    pub reserve: Account<'info, Reserve>,
    pub system_program: Program<'info, System>,
}

/// Accounts needed by initialize_extra_account_meta_list.
#[derive(Accounts)]
pub struct InitializeExtraAccountMetaList<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: initialized here via manual CPI, layout defined by the SPL Transfer Hook interface
    #[account(mut, seeds = [b"extra-account-metas", mint.key().as_ref()], bump)]
    pub extra_account_meta_list: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    pub system_program: Program<'info, System>,
}

/// Accounts needed by add_verified_wallet and revoke_wallet.
#[derive(Accounts)]
pub struct UpdateAllowlist<'info> {
    #[account(mut)]
    pub payer: Signer<'info>, // funds the Allowlist account if it's new
    pub authority: Signer<'info>, // must match config.compliance_authority
    #[account(seeds = [b"config", config.mint.as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: the wallet being verified/revoked, not required to sign
    pub owner: UncheckedAccount<'info>,
    #[account(
        init_if_needed, // create it if this is the wallet's first-ever verification
        payer = payer,
        space = 8 + 32 + 32 + 1 + 1, // discriminator + fields, see Allowlist struct above
        seeds = [b"allow", config.mint.as_ref(), owner.key().as_ref()],
        bump
    )]
    pub allowlist: Account<'info, Allowlist>,
    // transfer_hook reads this on every transfer and requires it already
    // exists - create it here (idempotently) rather than leave the first
    // transfer to fail with AccountNotInitialized.
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + 8 + 8, // discriminator + window_start + amount_in_window
        seeds = [b"vel", config.mint.as_ref(), owner.key().as_ref()],
        bump
    )]
    pub velocity: Account<'info, Velocity>,
    pub system_program: Program<'info, System>,
}

/// Accounts needed by update_reserve and record_redemption.
#[derive(Accounts)]
pub struct UpdateReserve<'info> {
    pub authority: Signer<'info>, // must match config.compliance_authority
    #[account(seeds = [b"config", reserve.mint.as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"reserve", reserve.mint.as_ref()], bump = reserve.bump)]
    pub reserve: Account<'info, Reserve>,
}

/// Accounts needed by mint_tokens.
#[derive(Accounts)]
pub struct MintTokens<'info> {
    pub authority: Signer<'info>, // must match config.compliance_authority
    #[account(mut)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(seeds = [b"config", mint.key().as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"reserve", mint.key().as_ref()], bump = reserve.bump)]
    pub reserve: Account<'info, Reserve>,
    /// CHECK: PDA mint authority, no data, signs via seeds
    #[account(seeds = [b"mint-authority", mint.key().as_ref()], bump = config.mint_authority_bump)]
    pub mint_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub destination: InterfaceAccount<'info, TokenAccount>, // where the new tokens go
    pub token_program: Interface<'info, TokenInterface>,
}

/// Accounts Token-2022 automatically passes into transfer_hook on every
/// transfer. The first 4 (source_token through destination_owner) are
/// the standard SPL Transfer Hook interface accounts; the rest are the
/// "extra accounts" this program registered via
/// initialize_extra_account_meta_list.
#[derive(Accounts)]
pub struct TransferHook<'info> {
    #[account(token::mint = mint)]
    pub source_token: InterfaceAccount<'info, TokenAccount>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(token::mint = mint)]
    pub destination_token: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: transfer authority - the signer of the underlying transfer.
    /// For a normal transfer this is the token owner; for a compliance
    /// recall this is the Permanent Delegate.
    pub owner: UncheckedAccount<'info>,
    // Confirmed by direct on-chain trace logging: Token-2022 forwards to the
    // hook's Execute CPI exactly [source, mint, destination, owner,
    // extra_account_meta_list, ...extras in registration order] - 9 accounts
    // total, with NO separate account for the hook program's own address.
    // Field order below must match that exactly, since fallback() re-invokes
    // transfer_hook() with the same raw account slice Token-2022 provided,
    // and Anchor matches struct fields to accounts by position.
    /// CHECK: validated by Token-2022 itself against the PDA seeds before this hook runs
    #[account(seeds = [b"extra-account-metas", mint.key().as_ref()], bump)]
    pub extra_account_meta_list: UncheckedAccount<'info>,
    #[account(seeds = [b"allow", mint.key().as_ref(), owner.key().as_ref()], bump = source_allowlist.bump)]
    pub source_allowlist: Account<'info, Allowlist>,
    // destination_owner is NOT a standalone account here - it's read straight off
    // destination_token.owner (already loaded), matching how Entry 2's seed in
    // initialize_extra_account_meta_list pulls it out of the destination token
    // account's raw data off-chain.
    #[account(seeds = [b"allow", mint.key().as_ref(), destination_token.owner.as_ref()], bump = destination_allowlist.bump)]
    pub destination_allowlist: Account<'info, Allowlist>,
    #[account(mut, seeds = [b"vel", mint.key().as_ref(), owner.key().as_ref()], bump)]
    pub source_velocity: Account<'info, Velocity>,
    #[account(seeds = [b"config", mint.key().as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
}
