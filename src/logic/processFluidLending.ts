import { Contract } from 'ethcall'
import lendingAbi from '../../abi/FluidLendingResolver.json' assert { type: 'json' }
import { ASSETS, CHAIN_CONF, Chains, getDiv } from '../constants/constants'
import type { Deposit } from '../types'
import { getAssetPrice } from './assetPrices'

type LendingConfig = NonNullable<(typeof CHAIN_CONF)[Chains]['fluid']>

interface TokenDetails {
  tokenAddress: string
  symbol: string
  asset: string
  totalAssets: bigint
  supplyRate: bigint
  rewardsRate: bigint
  liquidityUserSupplyData: { withdrawable: bigint }
}

interface LendingToken {
  address: string
  assetAddress: string
  asset: { stakingApr?: string }
  rewards?:
    | {
        type: string
        rate: string
        endTime: number
        token: { address: string }
        metadata: { source: string; restricted: boolean }
      }[]
    | null
}

// Only supplementary rates come from HTTP. No wallet addresses are sent to Fluid.
export async function fetchFluidLendingRates(url: string): Promise<LendingToken[]> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error(`Fluid HTTP ${response.status}`)
    const { data } = await response.json()
    return Array.isArray(data) ? data : []
  } catch (error) {
    console.warn('Using on-chain Fluid lending rates only', error)
    return []
  }
}

function extraApr(token: LendingToken | undefined, asset: ASSETS, timestamp: number) {
  if (asset !== ASSETS.GHO && asset !== ASSETS.wstETH) return 0
  if (!token) return undefined
  if (asset === ASSETS.wstETH) {
    const bps = Number(token.asset?.stakingApr ?? NaN)
    return Number.isFinite(bps) && bps >= 0 ? bps / 100 : undefined
  }
  if (!Array.isArray(token.rewards)) return 0
  return token.rewards.reduce((apr, reward) => {
    const bps = Number(reward?.rate)
    return reward?.type === 'supply' &&
      reward.metadata?.source === 'merkl' &&
      reward.metadata.restricted === false &&
      typeof reward.token?.address === 'string' &&
      reward.token.address.toLowerCase() === token.assetAddress.toLowerCase() &&
      reward.endTime > timestamp * 1000 &&
      Number.isFinite(bps) &&
      bps > 0
      ? apr + bps / 100
      : apr
  }, 0)
}

export function fluidLendingCalls(config: LendingConfig, users: string[]) {
  const resolver = new Contract(config.lendingResolver, lendingAbi)
  return config.fTokens.flatMap((token) => [
    resolver.getFTokenDetails(token),
    ...users.map((user) => resolver.getUserPosition(token, user)),
  ])
}

export function buildFluidLendingMarkets(
  config: LendingConfig,
  users: string[],
  results: unknown[],
  rates: LendingToken[],
  timestamp: number,
) {
  let cursor = 0
  return config.fTokens.map((address) => {
    const details = results[cursor++] as TokenDetails
    const asset = CHAIN_CONF[Chains.MAINNET].assets[details.asset]
    if (!asset || details.tokenAddress !== address) throw new Error(`Unexpected Fluid lending token ${address}`)
    const div = getDiv(asset)
    const price = getAssetPrice(asset)
    if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid Fluid lending price for ${asset}`)
    const deposits: Record<string, Deposit> = {}
    let suppliedBN = 0n
    for (const user of users) {
      // The resolver calls convertToAssets(balanceOf(user)). underlyingBalance is idle, not lent.
      const { underlyingAssets: bn } = results[cursor++] as { underlyingAssets: bigint }
      if (bn === 0n) continue
      const amount = Number(bn) / div
      deposits[user] = { bn, amount, usd: amount * price }
      suppliedBN += bn
    }

    // This resolver returns supply in bps and passes through the model's raw reward rate (1e12 = 1%).
    const lendingApr = Number(details.supplyRate) / 100 + Number(details.rewardsRate) / 1e12
    const token = rates.find(
      (entry) =>
        typeof entry?.address === 'string' &&
        entry.address.toLowerCase() === address.toLowerCase() &&
        typeof entry.assetAddress === 'string' &&
        entry.assetAddress.toLowerCase() === details.asset.toLowerCase(),
    )
    const bonusApr = extraApr(token, asset, timestamp)
    const apr = lendingApr + (bonusApr ?? 0)
    const supplied = Number(suppliedBN) / div
    const suppliedUsd = supplied * price
    const tvl = Number(details.totalAssets) / div
    const withdrawable = Number(details.liquidityUserSupplyData.withdrawable) / div
    return {
      platform: 'Fluid',
      chain: Chains.MAINNET,
      vault: address,
      borrowable: address,
      fToken: details.symbol,
      asset,
      deposits,
      suppliedBN,
      supplied,
      suppliedUsd,
      lendingApr,
      bonusApr: bonusApr ?? 0,
      ratesUnavailable: bonusApr === undefined,
      aprNew: apr,
      earningsOldUsd: (suppliedUsd * apr) / 36500,
      tvlUsd: tvl * price,
      withdrawableUsd: Math.min(tvl, withdrawable) * price,
    }
  })
}

export type FluidLendingMarket = ReturnType<typeof buildFluidLendingMarkets>[number]
