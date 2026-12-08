// The sealed snapshot as this entry reads it: its types, its parse, and the lanes every protocol is
// filed in. Nothing here ranks: it only says what the snapshot states and which of its four lanes a
// protocol belongs to, from the snapshot's own ten fields.

/** One protocol as the sealed input carries it: exactly these ten fields. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Why a file is not a snapshot this entry can read. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** The text of a string field, else null. */
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
/** A finite number, else null. */
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The snapshot out of a file's text, refused unless it carries the shape the radar scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  const as_of = str(o.as_of);
  if (as_of === null || !/^\d{4}-\d{2}-\d{2}$/.test(as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  const source = str(o.source);
  if (source === null) throw new SnapshotError('snapshot.json has no source');
  const floor = num(o.floor_usd);
  if (floor === null || floor <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    const slug = str(p.slug);
    const name = str(p.name);
    const tvl = num(p.tvl_usd);
    if (slug === null || name === null || tvl === null) throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    return {
      slug,
      name,
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: tvl,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at),
      gecko_id: str(p.gecko_id),
      symbol: str(p.symbol),
    };
  });
  return { as_of, source, floor_usd: floor, protocols, watchlist: o.watchlist as string[] };
}

/** Days between the tracking day and the snapshot's day; null when the snapshot names no tracking day. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether the protocol's record carries no token: no market cap, no CoinGecko id and no symbol. */
export function recordsNoToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The house's version-marker rule: a name ending in a release is one deployment of a protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** The house's whole-word rule for wrapped, staked and staking products. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** The exchanges whose name at the head of a protocol's name marks it as the exchange's own product. */
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
/** The categories the watchlist's rule leaves out as bridged, staked or restaked products. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/** The four lanes the board files every protocol in. */
export type Lane = 'watchlist' | 'early' | 'trades' | 'offlist';

/** Whether the watchlist rule's own filters keep a protocol: not an exchange, not a bridged, staked or restaked category, no wrapped or staked word, no version marker. */
function passesRule(p: Protocol): boolean {
  if (p.category === 'CEX') return false;
  if (EXCHANGES.some((x) => p.name.startsWith(x))) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  return !VERSIONED.test(p.name);
}

/**
 * Which lane a protocol belongs to: the snapshot's watchlist; the early ones, below its floor and kept
 * by the watchlist rule's own filters; the exchanges and products the rule leaves out at any size; and
 * the ones whose token trades.
 */
export function laneOf(p: Protocol, watchlist: Set<string>, floorUsd: number): Lane {
  if (!recordsNoToken(p)) return 'trades';
  if (watchlist.has(p.slug)) return 'watchlist';
  return p.tvl_usd < floorUsd && passesRule(p) ? 'early' : 'offlist';
}

/** Why a protocol that records no token is off the watchlist, read from its own fields in the watchlist rule's order; the last is the rule's one clause the snapshot cannot show. */
export function offlistReason(p: Protocol): string {
  if (p.category === 'CEX') return 'Centralized exchange';
  if (EXCHANGES.some((x) => p.name.startsWith(x))) return "An exchange's own product";
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'Bridge';
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return 'Staked or restaked product';
  if (WRAPPED_WORD.test(p.name)) return 'Wrapped or staked product';
  if (VERSIONED.test(p.name)) return 'A versioned deployment';
  return 'Filed under a parent protocol';
}
