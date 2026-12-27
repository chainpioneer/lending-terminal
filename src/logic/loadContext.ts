import { ASSETS } from '../constants/constants'
import { AssetStats, ChainStats, Deposit, Pool, RevertMarket } from '../types'
import type { FluidLendingMarket } from './processFluidLending'

export type CompoundBorrowingEntry = {
  asset: ASSETS
  assetPrice: number
  baseAsset: string
  borrowed: { [user: string]: Deposit }
  rewards: { [user: string]: Deposit }
  spendings: { [user: string]: Deposit }
  supplied: { [asset: string]: Deposit }
  numAssets: number
  borrowRate: bigint
  rewardRate: bigint
  totalBorrow: bigint
  collaterals: { [collateral: string]: { [user: string]: Deposit } }
  collateralToAsset: { [collateral: string]: ASSETS }
  liquidationRatio: { [collateral: string]: bigint }
  positions: {
    [user: string]: {
      healthFactor: number
      liquidationPrice: number
      address: string
      collateralTotalUsd: number
      apr: number
    }
  }
}

export type MorphoPoolEntry = {
  asset: ASSETS
  supplied: { [user: string]: Deposit }
  interestRate: bigint
  rewardRate: bigint
  totalSupply: bigint
  tvl: bigint
  fee: bigint
  apr: number
  aggregatedDeposit: Deposit
  withdrawQueueLength: number
}

export type AavePosition = {
  healthFactor: string | number
  collateralTotalUsd: number
  collateralizationUsd: number
  borrowedTotalUsd: number
  apr: number
  earnings: number
  spendings: number
  collaterals: { [asset: string]: Deposit }
  borrows: { [asset: string]: Deposit }
}

export type SparkPoolEntry = {
  asset: ASSETS
  supplied: { [user: string]: Deposit }
  totalAssets: bigint
  totalSupply: bigint
  apr: number
  aggregatedDeposit: Deposit
}

export type RevertPoolEntry = {
  asset: ASSETS
  assetAddress: string
  supplied: { [user: string]: Deposit }
  market: RevertMarket
  lent: bigint
  lendExchangeRateX96: bigint
  aggregatedDeposit: Deposit
}

export type LoadContext = {
  cumulativeValuesByChains: { [chain: string]: { [asset: string]: AssetStats } }
  chainAggregatedStats: { [chain: string]: ChainStats }
  cumulativeValuesByAsset: { [asset: string]: AssetStats }
  idleBalancesByAsset: { [asset: string]: Deposit }
  aaveABalancesByAsset: { [asset: string]: Deposit }
  compoundCollateralByAsset: { [asset: string]: Deposit }
  compoundDebtByAsset: { [asset: string]: Deposit }
  compoundBorrowingReward: Deposit
  compoundBorrowingRewardByBorrowedAsset: { [asset: string]: Deposit }
  morphoRewardsByAsset: { [asset: string]: Deposit }
  morphoRewardsByChainByAsset: { [chain: string]: { [asset: string]: Deposit } }
  morphoRewardsByChain: { [chain: string]: Deposit }
  morphoRewardToken: ASSETS | ''
  morphoRewardTotalAmount: number
  morphoRewardTotalUsd: number
  sparkRewardsByAsset: { [asset: string]: Deposit }
  sparkRewardsByChainByAsset: { [chain: string]: { [asset: string]: Deposit } }
  sparkRewardsByChain: { [chain: string]: Deposit }
  sparkRewardToken: ASSETS | ''
  sparkRewardTotalAmount: number
  sparkRewardTotalUsd: number
  aaveAEarningsByAsset: { [asset: string]: Deposit }
  compoundSpendingsByAsset: { [asset: string]: Deposit }
  aaveVDSpendingsByAsset: { [asset: string]: Deposit }
  aaveVDBalancesByAsset: { [asset: string]: Deposit }
  idleBalancesByChain: { [chain: string]: { [asset: string]: Deposit } }
  aaveABalancesByChainByAsset: { [chain: string]: { [asset: string]: Deposit } }
  aaveABalancesByChainByAssetAddress: { [chain: string]: { [address: string]: Deposit } }
  aaveVDBalancesByChainByAsset: { [asset: string]: { [asset: string]: Deposit } }

  idleBalancesByUser: { [user: string]: number }
  idleBalancesByAssetByUser: { [asset: string]: { [user: string]: Deposit } }
  idleBalancesByChainByUser: { [chain: string]: { [user: string]: number } }
  idleBalancesByChainByAssetByUser: { [chain: string]: { [asset: string]: { [user: string]: Deposit } } }

  suppliedByUser: { [user: string]: number }
  suppliedAsCollateral: number
  earningsAsCollateral: number
  suppliedByAssetByUser: { [asset: string]: { [user: string]: Deposit } }
  suppliedByChainByUser: { [chain: string]: { [user: string]: number } }
  suppliedByChainByAssetByUser: { [chain: string]: { [asset: string]: { [user: string]: Deposit } } }
  suppliedByChainByBorrowableByUser: { [chain: string]: { [borrowable: string]: { [user: string]: Deposit } } }

  aTokenInfo: {
    [asset: string]: { [aToken: string]: { supply: Deposit; borrow: Deposit; kinkUtilizationRatio: bigint } }
  }
  compoundBorrowingInfo: { [chain: string]: { [borrowing: string]: CompoundBorrowingEntry } }
  morphoPoolInfo: { [chain: string]: { [pool: string]: MorphoPoolEntry } }
  sparkPoolInfo: { [chain: string]: { [pool: string]: SparkPoolEntry } }
  revertPoolInfo: { [chain: string]: { [pool: string]: RevertPoolEntry } }
  aavePositions: { [userChain: string]: AavePosition }
  aaveReserveData: any

  pools: (Pool | FluidLendingMarket)[]
}

export function createLoadContext(): LoadContext {
  return {
    cumulativeValuesByChains: {},
    chainAggregatedStats: {},
    cumulativeValuesByAsset: {},
    idleBalancesByAsset: {},
    aaveABalancesByAsset: {},
    compoundCollateralByAsset: {},
    compoundDebtByAsset: {},
    compoundBorrowingReward: { amount: 0, bn: 0n, usd: 0 },
    compoundBorrowingRewardByBorrowedAsset: {},
    morphoRewardsByAsset: {},
    morphoRewardsByChainByAsset: {},
    morphoRewardsByChain: {},
    morphoRewardToken: '',
    morphoRewardTotalAmount: 0,
    morphoRewardTotalUsd: 0,
    sparkRewardsByAsset: {},
    sparkRewardsByChainByAsset: {},
    sparkRewardsByChain: {},
    sparkRewardToken: '',
    sparkRewardTotalAmount: 0,
    sparkRewardTotalUsd: 0,
    aaveAEarningsByAsset: {},
    compoundSpendingsByAsset: {},
    aaveVDSpendingsByAsset: {},
    aaveVDBalancesByAsset: {},
    idleBalancesByChain: {},
    aaveABalancesByChainByAsset: {},
    aaveABalancesByChainByAssetAddress: {},
    aaveVDBalancesByChainByAsset: {},

    idleBalancesByUser: {},
    idleBalancesByAssetByUser: {},
    idleBalancesByChainByUser: {},
    idleBalancesByChainByAssetByUser: {},

    suppliedByUser: {},
    suppliedAsCollateral: 0,
    earningsAsCollateral: 0,
    suppliedByAssetByUser: {},
    suppliedByChainByUser: {},
    suppliedByChainByAssetByUser: {},
    suppliedByChainByBorrowableByUser: {},

    aTokenInfo: {},
    compoundBorrowingInfo: {},
    morphoPoolInfo: {},
    sparkPoolInfo: {},
    revertPoolInfo: {},
    aavePositions: {},
    aaveReserveData: {},

    pools: [],
  }
}
