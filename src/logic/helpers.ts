import { ASSETS, Chains } from '../constants/constants'
import type { AssetStats, Deposit } from '../types'
import type { LoadContext } from './loadContext'
import type { FluidMarket } from './processFluid'

export type Market = LoadContext['pools'][number] | FluidMarket

export function marketAssets(market: Market) {
  return 'collateral' in market ? market.collateral.map((leg) => leg.asset) : [market.asset]
}

export function assetFilterKey(asset: ASSETS) {
  return asset === ASSETS.XDAI ? ASSETS.DAI : asset
}

export function populateCumulativeByAsset(
  cumulativeValuesByAsset: any,
  asset: ASSETS,
  oldUserSupplied: number,
  newUserSupplied: number,
  oldDailyEarnings: number,
  newDailyEarnings: number,
  maxDailyEarnings: number,
) {
  if (cumulativeValuesByAsset[asset]) {
    cumulativeValuesByAsset[asset].oldUserSupplied += oldUserSupplied
    cumulativeValuesByAsset[asset].newUserSupplied += newUserSupplied
    cumulativeValuesByAsset[asset].oldDailyEarnings += oldDailyEarnings
    cumulativeValuesByAsset[asset].newDailyEarnings += newDailyEarnings
    cumulativeValuesByAsset[asset].maxDailyEarnings += maxDailyEarnings
  } else {
    cumulativeValuesByAsset[asset] = {
      oldUserSupplied,
      newUserSupplied,
      oldDailyEarnings,
      newDailyEarnings,
      newUserSuppliedUsd: 0,
      oldDailyEarningsUsd: 0,
      maxDailyEarningsUsd: 0,
      currentAPR: 0,
      maxAPR: 0,
      maxDailyEarnings,
    }
  }
}

export function formatStats(stats: AssetStats, price: number, div: number) {
  return [
    ((stats.newUserSupplied / div) * price).toFixed(2),
    ((stats.oldDailyEarnings / div) * price).toFixed(2),
    ((stats.newDailyEarnings / div) * price).toFixed(2),
    ((stats.maxDailyEarnings / div) * price).toFixed(2),
  ]
}

const LIQUIDATION_THRESHOLD_MASK = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF0000FFFF')
const LIQUIDATION_THRESHOLD_START_BIT_POSITION = 16n

export function getLiquidationThreshold(configuration: bigint): number {
  console.log('configuration', configuration)

  return Number((configuration & ~LIQUIDATION_THRESHOLD_MASK) >> LIQUIDATION_THRESHOLD_START_BIT_POSITION)
}

export function sortByUserDeposit(byUser: { [user: string]: Deposit }) {
  const sortedUsers = Object.keys(byUser).sort((a, b) => {
    return byUser[b].usd === byUser[a].usd ? byUser[b].amount - byUser[a].amount : byUser[b].usd - byUser[a].usd
  })
  sortedUsers.forEach((x, i) => {
    if (i === 0) return
    const val = byUser[x]
    delete byUser[x]
    byUser[x] = val
  })
}

export function sortByUserSimple(byUser: { [user: string]: number }) {
  const sortedUsers = Object.keys(byUser).sort((a, b) => {
    return byUser[b] - byUser[a]
  })
  sortedUsers.forEach((x, i) => {
    if (i === 0) return
    const val = byUser[x]
    delete byUser[x]
    byUser[x] = val
  })
}

type SupplyLeg = Deposit & { asset: ASSETS; apr: number }

export function mergeDeposit(map: Record<string, Deposit>, key: string, leg: Deposit) {
  const entry = (map[key] ??= { bn: 0n, amount: 0, usd: 0 })
  entry.bn += leg.bn
  entry.amount += leg.amount
  entry.usd += leg.usd
}

function addSupply(map: Record<string, AssetStats>, leg: SupplyLeg) {
  const stats = (map[leg.asset] ??= {
    oldUserSupplied: 0,
    newUserSupplied: 0,
    newUserSuppliedUsd: 0,
    oldDailyEarnings: 0,
    oldDailyEarningsUsd: 0,
    newDailyEarnings: 0,
    maxDailyEarnings: 0,
    maxDailyEarningsUsd: 0,
    currentAPR: 0,
    maxAPR: 0,
  })
  stats.newUserSupplied += leg.amount
  stats.newUserSuppliedUsd += leg.usd
  stats.oldDailyEarnings += (leg.amount * leg.apr) / 36500
  stats.maxDailyEarnings += (leg.amount * leg.apr) / 36500
  stats.oldDailyEarningsUsd += (leg.usd * leg.apr) / 36500
  stats.maxDailyEarningsUsd += (leg.usd * leg.apr) / 36500
  stats.currentAPR = Number(((stats.oldDailyEarningsUsd * 36500) / stats.newUserSuppliedUsd).toFixed(2))
  stats.maxAPR = Number(((stats.maxDailyEarningsUsd * 36500) / stats.newUserSuppliedUsd).toFixed(2))
}

// Apply underlying amounts after the loader converts cumulative stats to human units.
export function applyMainnetSupply(ctx: LoadContext, user: string, leg: SupplyLeg) {
  const chain = Chains.MAINNET
  const stats = ctx.chainAggregatedStats[chain]
  addSupply(ctx.cumulativeValuesByAsset, leg)
  addSupply(ctx.cumulativeValuesByChains[chain], leg)
  const chainAssets = (ctx.suppliedByChainByAssetByUser[chain] ??= {})
  mergeDeposit((ctx.suppliedByAssetByUser[leg.asset] ??= {}), user, leg)
  mergeDeposit((chainAssets[leg.asset] ??= {}), user, leg)
  const chainUsers = (ctx.suppliedByChainByUser[chain] ??= {})
  chainUsers[user] = (chainUsers[user] ?? 0) + leg.usd
  ctx.suppliedByUser[user] = (ctx.suppliedByUser[user] ?? 0) + leg.usd
  stats.newUserSuppliedUsd += leg.usd
  stats.oldDailyEarningsUsd += (leg.usd * leg.apr) / 36500
  stats.maxDailyEarningsUsd += (leg.usd * leg.apr) / 36500
  stats.currentAPR = Number(((stats.oldDailyEarningsUsd * 36500) / stats.newUserSuppliedUsd).toFixed(2))
  stats.maxAPR = Number(((stats.maxDailyEarningsUsd * 36500) / stats.newUserSuppliedUsd).toFixed(2))
}
