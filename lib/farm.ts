// Farm plans: what to do on one protocol, what each step costs in dollars and how long it takes.
// Every plan is built from the protocol's own record (its category, its chains, its TVL and how long it
// has run with no token) and from stated assumptions about chains, never from a list of names.

import { ageDays } from './snapshot.ts';
import type { Protocol } from './snapshot.ts';

/** What one transaction costs on a chain in dollars: the fee token's price and a typical load. */
const CHAIN_FEES: Record<string, number> = {
  Ethereum: 3, Bitcoin: 2.5, Tron: 1.5, Ripple: 0.2, Cardano: 0.2, 'Binance Smart Chain': 0.05, Binance: 0.05,
  Base: 0.05, Arbitrum: 0.1, Optimism: 0.05, Avalanche: 0.08, Polygon: 0.02, 'Polygon zkEVM': 0.02, Solana: 0.01,
  Sui: 0.01, Aptos: 0.01, Near: 0.01, TON: 0.05, 'Hyperliquid L1': 0.05, Sei: 0.01, Monad: 0.02, Plasma: 0.01,
  Ink: 0.02, Algorand: 0.01, Doge: 0.1, Zcash: 0.05, Stacks: 0.1, Starknet: 0.05, Scroll: 0.05, Linea: 0.05,
  Unichain: 0.03, Berachain: 0.05, Sonic: 0.02, 'Robinhood Chain': 0.02, Katana: 0.02, Arc: 0.02, Mantle: 0.02,
  Flare: 0.05, Hemi: 0.03, Pharos: 0.02, Citrea: 0.02, 'Plume Mainnet': 0.03, Provenance: 0.05, Mezo: 0.02,
  Noble: 0.01, Bittensor: 0.1, 'Babylon Genesis': 0.05, RSK: 0.2, XRPL: 0.2, 'Etherlink': 0.02, Tempo: 0.02,
  Morph: 0.03, Stable: 0.02, Fluent: 0.02, TAC: 0.02, BOB: 0.05, 'World Chain': 0.03, zkSync: 0.05, Sophon: 0.02,
};
/** The fee assumed for a chain the table does not name. */
const DEFAULT_FEE = 0.1;
/** Well-known chains, in the order a farmer meets them: a protocol's first one is where its plan works. */
const HOME_CHAINS = ['Ethereum', 'Solana', 'Base', 'Arbitrum', 'Binance', 'Optimism', 'Avalanche', 'Polygon', 'Tron', 'Bitcoin', 'Sui'];

/** One step of a plan: the action, the fees it costs, the capital it commits (still the farmer's own), the work and the calendar time. */
export interface FarmStep {
  text: string;
  fee_usd: number;
  capital_usd: number;
  minutes: number;
  days: number;
}

export interface FarmPlan {
  chain: string;
  deposit_usd: number;
  hold_days: number;
  steps: FarmStep[];
  fee_usd: number;
  capital_usd: number;
  minutes: number;
  days: number;
}

/** Whole dollars with thin group separators, written by hand: no locale is needed to print them. */
function group(n: number): string {
  const d = String(n);
  return d.replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
}

/** A dollar figure as a farmer reads it: cents under a dollar, whole dollars above, no decimals. */
export function usd(n: number): string {
  if (n < 1) return `${Math.max(1, Math.round(n * 100))}\u00a2`;
  return '$' + group(Math.round(n));
}

/** Minutes as hours and minutes. */
export function hours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} minutes`;
  if (m === 0) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${h} hour${h === 1 ? '' : 's'} ${m} minutes`;
}

/**
 * The chain a plan works on: the first well-known chain the protocol itself lists (its home chain), else
 * the first it lists at all. A protocol that names Base before Ethereum is farmed on Base.
 */
export function planChain(chains: string[]): string {
  const home = chains.find((c) => HOME_CHAINS.includes(c));
  return home ?? chains[0] ?? 'its chain';
}

/** What one transaction costs there. */
export function chainFee(chain: string): number {
  return CHAIN_FEES[chain] ?? DEFAULT_FEE;
}

/**
 * The deposit a plan commits: scaled to the protocol's size on a log scale, $150 at a $5M protocol and
 * $2,500 at a $10B one, rounded to $50. It is the position of one ordinary user, never a whale's share.
 */
export function depositFor(tvlUsd: number): number {
  const lo = 5_000_000;
  const hi = 10_000_000_000;
  const share = Math.min(1, Math.max(0, Math.log(Math.max(tvlUsd, 1) / lo) / Math.log(hi / lo)));
  return Math.round((150 + 2_350 * share) / 50) * 50;
}

/** How long to hold: a young protocol is further from its launch, so its position is held longer. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 75;
  if (age < 180) return 90;
  if (age < 365) return 75;
  return 60;
}

/** The kind of farming a category calls for, read from the category's own words. */
function family(category: string | null): string {
  const c = (category ?? '').toLowerCase();
  if (/curator|allocator|liquidity manager|aggregator|collateral management|^farm$/.test(c)) return 'vault';
  if (/lend|cdp|collateral/.test(c)) return 'lend';
  if (/dex/.test(c)) return 'dex';
  if (/bridge/.test(c)) return 'bridge';
  if (/rwa/.test(c)) return 'rwa';
  if (/basis|derivative|leveraged|synthetic|option|interest rate|algo/.test(c)) return 'margin';
  if (/insurance/.test(c)) return 'cover';
  if (/payment|card|otc/.test(c)) return 'transact';
  if (/^chain$/.test(c)) return 'chain';
  if (/stak|restak|anchor btc|decentralized btc|governance incentives/.test(c)) return 'stake';
  if (/stablecoin|reserve currency|dual-token/.test(c)) return 'stable';
  if (/cex|exchange/.test(c)) return 'cex';
  if (/index/.test(c)) return 'index';
  return 'generic';
}

/** A step as the gate's board.json carries it: the action, its cost, its time. */
export function stepText(step: FarmStep): string {
  const fee = step.fee_usd > 0 ? `${usd(step.fee_usd)} in fees` : 'no fee';
  const capital = step.capital_usd > 0 ? `, ${usd(step.capital_usd)} of your own capital committed` : '';
  const work = step.minutes > 0 ? hours(step.minutes) : '';
  const time = step.minutes > 0 && step.days > 0 ? `${work}, spread over ${step.days} days` : step.days > 0 ? `${step.days} days` : work;
  let s = `${step.text} Cost: ${fee}${capital}. Time: ${time}.`.trim();
  if (s.length > 600) s = `${s.slice(0, 597).trimEnd()}...`;
  if (s.length < 20) s = `${s} Keep a log of every transaction.`;
  return s;
}

/**
 * The farm plan for one protocol: seven steps, each with its cost and its time, and their totals.
 */
export function farmPlan(p: Protocol, asOf: string, age: number | null): FarmPlan {
  const chain = planChain(p.chains);
  const gas = chainFee(chain);
  const deposit = depositFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const weeks = Math.round(hold / 7);
  const top = Math.round(deposit / 10 / 5) * 5;
  const stake = deposit / 2;
  const kind = family(p.category);
  const date = new Date(`${asOf}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + hold);
  const until = date.toISOString().slice(0, 10);
  const steps: FarmStep[] = [];

  steps.push({
    text: `Open a fresh wallet for this farm alone and fund it with ${usd(deposit)} in stablecoins plus about ${usd(gas * 4)} for gas on ${chain}.`,
    fee_usd: 0,
    capital_usd: deposit,
    minutes: 15,
    days: 0,
  });

  const core: Record<string, [string, string, number]> = {
    vault: [
      `Deposit ${usd(deposit)} USDC into a ${p.name}-managed vault on ${chain}, its largest USDC or ETH vault, and keep the vault shares.`,
      `add ${usd(top)} USDC to the vault, or roll the deposit into its newest vault`,
      20,
    ],
    lend: [
      `Supply ${usd(deposit)} USDC to ${p.name} on ${chain}, borrow a quarter of it against the deposit, and repay within the week.`,
      `top up the supply by ${usd(top)}, or borrow and repay a small amount`,
      20,
    ],
    dex: [
      `Make ten swaps of about ${usd(Math.max(5, Math.round(deposit / 20 / 5) * 5))} each on ${p.name} on ${chain} over two weeks, then park ${usd(deposit)} in its deepest liquidity pool.`,
      `make two small swaps and check the pool's fees`,
      30,
    ],
    bridge: [
      `Bridge ${usd(deposit)} of USDC through ${p.name} to ${chain} from its other chain, leave it there a week, then bridge it back.`,
      `bridge ${usd(top)} each way`,
      20,
    ],
    rwa: [
      `Finish ${p.name}'s onboarding on ${chain} (KYC where it asks), then buy ${usd(deposit)} of its tokenised treasury or credit product.`,
      `reinvest the yield the position pays`,
      30,
    ],
    margin: [
      `Deposit ${usd(deposit)} USDC as margin on ${p.name} on ${chain} and open one small market-neutral position: long the spot, short the perpetual.`,
      `roll the position, or open and close one small trade`,
      25,
    ],
    cover: [
      `Buy ${usd(stake)} of cover from ${p.name} on ${chain} for a position you already hold elsewhere, and keep the policy to maturity.`,
      `renew the cover when a policy matures`,
      15,
    ],
    transact: [
      `Fund a ${p.name} account on ${chain} with ${usd(deposit)} and make five transfers or purchases over a month.`,
      `make one more transfer or purchase`,
      20,
    ],
    chain: [
      `Move ${usd(deposit)} to ${chain} through ${p.name}, stake it with a validator there, and leave it staked.`,
      `restake the rewards`,
      20,
    ],
    stake: [
      `Stake ${usd(deposit)} of ${chain}'s staking asset through ${p.name} and leave it staked for the whole hold.`,
      `stake the rewards, or redelegate once`,
      15,
    ],
    stable: [
      `Mint or wrap ${usd(deposit)} of ${p.name}'s stablecoin on ${chain}, hold it for a month, then redeem it once.`,
      `mint or redeem ${usd(top)} once more`,
      15,
    ],
    cex: [
      `Open an account at ${p.name}, deposit ${usd(deposit)} and make a few spot trades over a month.`,
      `make one more spot trade`,
      20,
    ],
    index: [
      `Buy ${usd(deposit)} of ${p.name}'s index on ${chain} and hold the units.`,
      `add ${usd(top)} to the position`,
      15,
    ],
    generic: [
      `Deposit ${usd(deposit)} USDC into ${p.name} on ${chain} and keep the position open.`,
      `add ${usd(top)} USDC to the position`,
      15,
    ],
  };
  const [coreText, weekly, coreMinutes] = core[kind]!;
  steps.push({ text: coreText, fee_usd: gas, capital_usd: deposit, minutes: coreMinutes, days: 0 });

  steps.push({
    text: `Every week for ${weeks} weeks make one more move on ${p.name} on ${chain}: ${weekly}. Recurring activity is what a launch snapshot weighs.`,
    fee_usd: +(gas * weeks).toFixed(2),
    capital_usd: top,
    minutes: 10 * weeks,
    days: hold,
  });
  steps.push({
    text: `Hold the position until ${until} (${hold} days, about ${weeks} weekly snapshots): an address active across many snapshots outweighs one large deposit.`,
    fee_usd: 0,
    capital_usd: deposit,
    minutes: 0,
    days: hold,
  });
  steps.push({
    text: `Once a week check ${p.name}'s own blog, docs and chat for a points programme, a snapshot or a token sale, and do each task it sets (a vote, a survey, a test run). None cost money; never pay to "register" a wallet for an airdrop.`,
    fee_usd: 0,
    capital_usd: 0,
    minutes: 5 * weeks,
    days: 0,
  });
  steps.push({
    text: `If a token is announced, claim only from the link on ${p.name}'s own domain, with this same wallet. Unclaimed tokens are usually forfeited after 30 to 90 days.`,
    fee_usd: gas,
    capital_usd: 0,
    minutes: 15,
    days: 0,
  });
  steps.push({
    text: `Log the wallet, the amounts and every date. When the farm ends, withdraw the ${usd(deposit)} or keep it if ${p.name} pays incentives meanwhile.`,
    fee_usd: gas,
    capital_usd: 0,
    minutes: 15,
    days: 0,
  });

  const round = (n: number): number => Math.round(n * 100) / 100;
  return {
    chain,
    deposit_usd: deposit,
    hold_days: hold,
    steps,
    fee_usd: round(steps.reduce((s, x) => s + x.fee_usd, 0)),
    capital_usd: deposit,
    minutes: steps.reduce((s, x) => s + x.minutes, 0),
    days: hold,
  };
}

/** The plan's age input, from the snapshot's date. */
export function planAge(p: Protocol, asOf: string): number | null {
  return ageDays(asOf, p.listed_at);
}
