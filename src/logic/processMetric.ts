import { Contract } from 'ethcall'
import metricAbi from '../../abi/MetricOmmPoolDataProvider.json' assert { type: 'json' }
import { ASSETS, CHAIN_CONF, Chains, getDiv } from '../constants/constants'
import type { Deposit } from '../types'
import { getAssetPrice } from './assetPrices'

type MetricConfig = NonNullable<(typeof CHAIN_CONF)[Chains]['metric']>
export type MetricPosition = {
  user: string
  pool: string
  salt: string
  supply: (Deposit & { asset: ASSETS; apr: number })[]
  usd: number
}

// The contract exposes shares for a known owner/salt/bin, but cannot enumerate salts.
export async function prepareMetric({ pool, dataProvider }: MetricConfig, users: string[]) {
  const results = await Promise.allSettled(
    users.map(async (user) => {
      const url = `https://api.metric.xyz/public/v1/evm/1/positions/${encodeURIComponent(user)}?contract_version=v1`
      const response = await fetch(url, { signal: AbortSignal.timeout(6000), cache: 'no-store' })
      if (!response.ok) throw new Error(`Metric HTTP ${response.status}`)
      const rows = await response.json()
      if (!Array.isArray(rows)) throw new Error('Invalid Metric response')
      const bySalt = new Map<string, Set<number>>()
      for (const { poolAddress, provider, salt, bins } of rows) {
        if (poolAddress.toLowerCase() !== pool.toLowerCase()) continue
        if (
          provider.toLowerCase() !== user.toLowerCase() ||
          typeof salt !== 'string' ||
          !/^(0|[1-9]\d{0,24})$/.test(salt) ||
          BigInt(salt) >= 2n ** 80n ||
          !Array.isArray(bins) ||
          !bins.length
        )
          throw new Error('Invalid Metric position')
        const indices = bySalt.get(salt) ?? new Set<number>()
        for (const { binIdx } of bins) {
          // Immutable bin bounds of the configured WETH/USDC pool.
          if (typeof binIdx !== 'string' || !/^-?\d+$/.test(binIdx) || Number(binIdx) < -20 || Number(binIdx) > 19)
            throw new Error('Invalid Metric bin')
          indices.add(Number(binIdx))
        }
        bySalt.set(salt, indices)
      }
      return Array.from(bySalt, ([salt, bins]) => ({ user, salt, bins: [...bins] }))
    }),
  )
  const keys = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  const lens = new Contract(dataProvider, metricAbi)
  const allBins = [...new Set(keys.flatMap((key) => key.bins))]
  const calls = [
    ...allBins.flatMap((bin) => [lens.binState(pool, bin), lens.binTotalShares(pool, bin)]),
    ...keys.flatMap(({ user, salt, bins }) => bins.map((bin) => lens.positionBinShares(pool, user, salt, bin))),
  ]

  function parse(data: unknown[]) {
    let unavailable = results.some((result) => result.status === 'rejected')
    let cursor = 2 * allBins.length
    const positions = keys.flatMap(({ user, salt, bins }): MetricPosition[] => {
      const start = cursor
      cursor += bins.length
      let weth = 0n
      let usdcScaled = 0n
      for (const [i, bin] of bins.entries()) {
        const index = 2 * allBins.indexOf(bin)
        const state = data[index] as [bigint, bigint] | null
        const total = data[index + 1] as bigint | null
        const shares = data[start + i] as bigint | null
        if (!state || total == null || shares == null || shares > total) {
          unavailable = true
          return []
        }
        if (!shares) continue
        // Match removeLiquidity: floor each bin, then convert the summed scaled balances to token units.
        weth += (state[0] * shares) / total
        usdcScaled += (state[1] * shares) / total
      }
      const usdc = usdcScaled / 10n ** 12n
      if (!weth && !usdc) return []
      const supply = [ASSETS.ETH, ASSETS.USDC].map((asset, i) => {
        const bn = i === 0 ? weth : usdc
        const amount = Number(bn) / getDiv(asset)
        const usd = amount * getAssetPrice(asset)
        if (!Number.isFinite(usd) || (bn && usd <= 0)) throw new Error('Invalid Metric price')
        return { asset, bn, amount, usd, apr: 0 }
      })
      return [{ pool, user, salt, supply, usd: supply[0].usd + supply[1].usd }]
    })
    return { positions, unavailable }
  }
  return { calls, parse }
}
