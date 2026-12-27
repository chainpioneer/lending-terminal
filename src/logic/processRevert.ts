import { Call } from 'ethcall'

import { ASSETS, Chains, getDiv } from '../constants/constants'
import type { RevertMarket, RevertRates } from '../types'
import { accumulateDeposit, accumulateUsd, addDeposit, toDeposit } from '../utils/depositUtils'
import { getAssetPrice } from './assetPrices'
import { populateCumulativeByAsset } from './helpers'
import { LoadContext } from './loadContext'

const Q32 = 2n ** 32n
const Q64 = 2n ** 64n
const Q96 = 2n ** 96n
const YEAR_SECONDS = 365n * 24n * 3600n

function percentX64(rate: bigint) {
  return Number((rate * 10000n + Q64 / 2n) / Q64) / 100
}

export function revertStrategies(
  market: RevertMarket,
  supplied: bigint,
  budget = market.maxDeposit,
  alternativeApr = 0,
  {
    riskPremium = 0,
    maxExposure = supplied + budget,
    retain = 99,
  }: { riskPremium?: number; maxExposure?: bigint; retain?: number } = {},
) {
  if (!Number.isFinite(alternativeApr) || alternativeApr < 0 || budget < 0n) throw new RangeError('Invalid alternative')
  if (!Number.isFinite(riskPremium) || riskPremium < 0) throw new RangeError('Invalid risk premium')
  if (!Number.isFinite(retain) || retain < 0 || retain > 100) throw new RangeError('Invalid income percentage')
  const { debt, balance, maxDeposit, kinkX64, baseRateX64, multiplierX64, jumpMultiplierX64 } = market
  const min = -(supplied < balance ? supplied : balance)
  const limit = budget < maxDeposit ? budget : maxDeposit
  const max = maxExposure - supplied < limit ? maxExposure - supplied : limit
  if (max < min) throw new RangeError('Exposure limit below the minimum remaining position')
  const liquidity = debt + balance
  const other = Number(liquidity - supplied)
  const candidates = [min, max, 0n]
  const annual = Number(YEAR_SECONDS * 100n * (Q32 - market.reserveFactorX32)) / Number(Q32 * Q64)

  // On each side, income in utilization u is concave: (debt - other*u)*(a + b*u) - alternativeApr*debt/u + constant.
  // Deposits decrease u. Find the derivative's zero, then quote adjacent amounts with contract rounding.
  function search(lo: bigint, hi: bigint, slope: bigint, hurdle: number) {
    if (!debt || lo > hi) return
    const a = (Number(baseRateX64) + Number(multiplierX64 - slope) * (Number(kinkX64) / Number(Q64))) * annual
    const b = Number(slope) * annual
    while (lo < hi) {
      const mid = lo + (hi - lo) / 2n
      const u = Number(debt) / Number(liquidity + mid)
      const derivative = Number(debt) * (b + hurdle / (u * u)) - other * (a + 2 * b * u)
      if (derivative < 0) lo = mid + 1n
      else hi = mid
    }
    candidates.push(lo - 1n, lo, lo + 1n)
  }
  const kink = kinkX64 ? (debt * Q64) / kinkX64 - liquidity : max
  candidates.push(kink, kink + 1n)
  for (const hurdle of new Set([alternativeApr, alternativeApr + riskPremium])) {
    search(min, kink < max ? kink : max, jumpMultiplierX64, hurdle)
    search(kink + 1n > min ? kink + 1n : min, max, multiplierX64, hurdle)
  }

  const current = revertQuote(market, supplied)
  function allocation(delta: bigint) {
    const quote = revertQuote(market, supplied, delta)
    const outside = budget - delta
    const totalDaily = quote.daily + (Number(outside) * alternativeApr) / 36500
    const gain = quote.daily - current.daily - (Number(delta) * alternativeApr) / 36500
    // The premium prices exposure only for ranking. It is not income from the other pool.
    const adjustedGain = gain - (Number(delta) * riskPremium) / 36500
    return { ...quote, delta, gain, adjustedGain, inRevert: supplied + delta, outside, totalDaily }
  }

  const options = [...new Set(candidates)].filter((d) => d >= min && d <= max).map(allocation)
  let maximum = allocation(max < 0n ? max : 0n)
  let adjusted = maximum
  for (const option of options) {
    if (option.gain > maximum.gain) maximum = option
    if (option.adjustedGain > adjusted.adjustedGain) adjusted = option
  }

  // The target may be reached before the kink and lost again. Search up to the first qualifying peak.
  const target = maximum.totalDaily * (retain / 100)
  let lo = min
  let hi = maximum.delta
  for (const option of options) {
    if (option.delta < hi && option.totalDaily >= target) hi = option.delta
  }
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n
    if (allocation(mid).totalDaily >= target) hi = mid
    else lo = mid + 1n
  }
  const efficient = allocation(lo)
  const end = max > 0n ? max : 0n
  const span = end - min
  function curve(zoom = 1) {
    if (!Number.isInteger(zoom) || zoom < 1) throw new RangeError('Invalid chart zoom')
    const width = span > 0n && span < BigInt(zoom) ? 1n : span / BigInt(zoom)
    const desiredStart = maximum.delta - width / 2n
    const start = desiredStart < min ? min : desiredStart + width > end ? end - width : desiredStart
    // Include exact turns and markers even when the peak is narrower than one sample.
    const deltas = new Set([0n, lo, kink, ...options.map((option) => option.delta)])
    for (let i = 0n; i <= 200n; i++) deltas.add(start + (width * i) / 200n)
    return [...deltas]
      .filter((delta) => delta >= start && delta <= start + width)
      .sort((a, b) => Number(a - b))
      .map((delta) => {
        const { inRevert, totalDaily } = allocation(delta)
        return { inRevert, totalDaily, aboveCap: delta > max }
      })
  }
  return { current: allocation(0n), maximum, adjusted, efficient, span, curve }
}

// Mirror getRatesPerSecondX64 and the vault's reserve deduction, including each integer division.
export function revertQuote(market: RevertMarket, supplied: bigint, delta = 0n) {
  const { debt, balance, kinkX64, baseRateX64, multiplierX64, jumpMultiplierX64, reserveFactorX32 } = market
  if (delta > market.maxDeposit || -delta > supplied || -delta > balance) throw new RangeError('Outside vault limits')
  const utilization = debt > 0n ? (debt * Q64) / (debt + balance + delta) : 0n
  const normal = utilization < kinkX64 ? utilization : kinkX64
  const borrowRate = baseRateX64 + (normal * multiplierX64) / Q64 + ((utilization - normal) * jumpMultiplierX64) / Q64
  const supplyRate = (utilization * borrowRate) / Q64
  const netRate = (supplyRate * (Q32 - reserveFactorX32)) / Q32
  return {
    utilization: percentX64(utilization),
    apr: percentX64(netRate * YEAR_SECONDS),
    daily: (Number(supplied + delta) * Number(netRate * 86400n)) / Number(Q64),
  }
}

type ChainConf = {
  assets: { [addr: string]: ASSETS }
  revert?: {
    vaults: string[]
  }
}

export function parseRevertCall1Data(
  ctx: LoadContext,
  chain: Chains,
  conf: ChainConf,
  users: string[],
  call1Data: any[],
  calls1: Call[],
  calls3: Call[],
  callIndex: number,
  rates: RevertRates[],
): number {
  conf.revert!.vaults.forEach((vault, i) => {
    callIndex++ // interestRateModel used in call2

    // vaultInfo() returns (debt, lent, balance, reserves, debtExchangeRateX96, lendExchangeRateX96)
    const vaultInfoCall = calls1[callIndex]
    calls3.push(vaultInfoCall)
    const vaultInfoResult = call1Data[callIndex++]
    const debt = BigInt(vaultInfoResult[0])
    const lent = BigInt(vaultInfoResult[1])
    const balance = BigInt(vaultInfoResult[2])
    const lendExchangeRateX96 = BigInt(vaultInfoResult[5])

    const reserveFactorX32: bigint = call1Data[callIndex++]
    const assetAddress = call1Data[callIndex++]
    const asset = conf.assets[assetAddress]
    const maxDeposit: bigint = call1Data[callIndex++]

    ctx.revertPoolInfo[chain][vault] = {
      aggregatedDeposit: { bn: 0n, usd: 0, amount: 0 },
      asset,
      assetAddress,
      market: { ...rates[i], debt, balance, reserveFactorX32, maxDeposit, idle: null },
      lent,
      lendExchangeRateX96,
      supplied: {},
    }

    const div = getDiv(asset)

    users.forEach((u) => {
      const shares = call1Data[callIndex++]
      // User's asset value = shares * lendExchangeRateX96 / Q96
      const assetBalance: bigint = (BigInt(shares) * lendExchangeRateX96) / Q96
      const deposit = toDeposit(assetBalance, div, asset)
      ctx.revertPoolInfo[chain][vault].supplied[u] = deposit

      if (deposit.bn > 0n) {
        accumulateUsd(ctx.suppliedByUser, [u], deposit.usd)
        accumulateUsd(ctx.suppliedByChainByUser, [chain, u], deposit.usd)
        accumulateDeposit(ctx.suppliedByAssetByUser, [asset, u], deposit.bn, div, asset)
        accumulateDeposit(ctx.suppliedByChainByAssetByUser, [chain, asset, u], deposit.bn, div, asset)
        accumulateDeposit(ctx.suppliedByChainByBorrowableByUser, [chain, vault, u], deposit.bn, div, asset)
        addDeposit(ctx.revertPoolInfo[chain][vault].aggregatedDeposit, deposit.bn, div, asset)
      }
    })
  })

  return callIndex
}

export async function processRevertPools(
  ctx: LoadContext,
  chain: Chains,
  conf: ChainConf,
  call3Data: any[],
  cursor: number,
  blockTimestamp: number,
  timestamp: number,
  currentBlockNumber: number,
  pastBlockNumber: number,
): Promise<number> {
  conf.revert!.vaults.forEach((vault) => {
    const poolInfo = ctx.revertPoolInfo[chain][vault]

    // Old vaultInfo from past block
    const oldVaultInfo = call3Data[cursor++]
    const oldLendExchangeRateX96 = BigInt(oldVaultInfo[5])

    const timeDelta = timestamp ? blockTimestamp - timestamp : (currentBlockNumber - pastBlockNumber) * 2

    // APR from lendExchangeRateX96 change
    const aprOld =
      oldLendExchangeRateX96 > 0n && timeDelta > 0
        ? Number(
            ((poolInfo.lendExchangeRateX96 - oldLendExchangeRateX96) * YEAR_SECONDS * 10000n) /
              (BigInt(timeDelta) * oldLendExchangeRateX96),
          ) / 100
        : 0

    const totalDeposited = Number(poolInfo.aggregatedDeposit.bn)
    const earnings = (totalDeposited * aprOld) / 36500
    const quote = revertQuote(poolInfo.market, poolInfo.aggregatedDeposit.bn)

    // The model quote is a card comparison. Revert has no sync action for portfolio simulations.
    populateCumulativeByAsset(
      ctx.cumulativeValuesByAsset,
      poolInfo.asset,
      totalDeposited,
      totalDeposited,
      earnings,
      earnings,
      earnings,
    )
    populateCumulativeByAsset(
      ctx.cumulativeValuesByChains[chain],
      poolInfo.asset,
      totalDeposited,
      totalDeposited,
      earnings,
      earnings,
      earnings,
    )

    const asset = poolInfo.asset
    const div = getDiv(asset)
    // TVL = total lent (not just idle balance)
    const tvl = toDeposit(poolInfo.lent, div, asset)
    // Revert's rate model includes reserves in cash, unlike lender TVL.
    const { debt, balance, kinkX64 } = poolInfo.market
    const liquidity = debt + balance
    const capacity = kinkX64 > 0n ? (debt * Q64) / kinkX64 - liquidity : 0n
    const availableToDeposit = toDeposit(capacity > 0n ? capacity : 0n, div, asset)

    ctx.pools.push({
      platform: 'REVERT',
      revert: poolInfo.market,
      borrowable: vault,
      asset,
      suppliedBN: poolInfo.aggregatedDeposit.bn,
      supplied: poolInfo.aggregatedDeposit.amount,
      suppliedUsd: poolInfo.aggregatedDeposit.usd,
      tvl: tvl.amount,
      tvlUsd: tvl.usd,
      stakingDailyEarningsUsd: 0,
      stakingAPR: 0,
      stakingDailyEarnings: 0,
      stakingRewardAsset: '',
      kink: percentX64(kinkX64),
      utilization: quote.utilization,
      aprOld,
      aprNew: quote.apr,
      earningsOld: Number((earnings / div).toFixed(4)),
      earningsNew: Number((quote.daily / div).toFixed(4)),
      earningsOldUsd: Number(((earnings * getAssetPrice(asset)) / div).toFixed(2)),
      earningsNewUsd: Number(((quote.daily * getAssetPrice(asset)) / div).toFixed(2)),
      availableToDeposit: availableToDeposit.amount,
      availableToDepositUsd: availableToDeposit.usd,
      oppositeSymbol: '',
      vaultAPR: '',
      vault,
      stable: false,
      chain,
      underlying: '',
      exchangeRate: 0n,
      cashBN: 0n,
    })
  })

  return cursor
}
