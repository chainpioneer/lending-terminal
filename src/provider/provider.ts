import { Call, Provider } from 'ethcall'
import { JsonRpcProvider, Network } from 'ethers'
import Web3 from 'web3'

import { CHAIN_CONF, Chains } from '../constants/constants'

export const WEB3_PROVIDERS: { [key: string]: Web3[] } = {}
Object.entries(CHAIN_CONF).forEach(([chain, { rpcUrls }]) => {
  WEB3_PROVIDERS[chain] = rpcUrls.map((x) => new Web3(x))
})

export const ETH_CALL_PROVIDERS: { [key: string]: Provider[] } = {}

Object.entries(CHAIN_CONF).forEach(([chain, { rpcUrls, chainId }]) => {
  ETH_CALL_PROVIDERS[chain] = []
  rpcUrls.forEach((x) => {
    const ethersProvider = new JsonRpcProvider(x, Network.from(chainId), { staticNetwork: true })
    ETH_CALL_PROVIDERS[chain].push(
      new Provider(chainId, ethersProvider, {
        multicall: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', block: 0 },
      }),
    )
  })
})

const lastProviderIndex: { [key: string]: number } = {}
const fastBlockRead: Record<string, boolean> = {}
const backupDelay = 1_500
const maxErrCount: { [key: string]: number } = {}
Object.entries(CHAIN_CONF).forEach(([chain, { rpcUrls }]) => {
  lastProviderIndex[chain] = 0
  maxErrCount[chain] = rpcUrls.length
})

export function getCurrentEthCallProvider(chain: Chains) {
  return ETH_CALL_PROVIDERS[chain][lastProviderIndex[chain]]
}

function switchProvider(chain: Chains, failedIndex: number) {
  const nextIndex = (failedIndex + 1) % maxErrCount[chain]
  // A concurrent request may already have switched the shared provider.
  if (lastProviderIndex[chain] === failedIndex) {
    lastProviderIndex[chain] = nextIndex
    console.log(`${chain} switching provider ${failedIndex} -> ${nextIndex}`)
  }
  return nextIndex
}

async function multicallWithTimeout(
  chain: Chains,
  requests: Call[],
  method: 'all' | 'tryAll',
  blockNumber?: number,
  timeout = 60_000,
  from = `0x${'0'.repeat(40)}`,
  requiredCount = 0,
): Promise<any[]> {
  async function request(index: number) {
    try {
      const data = await withTimeout(
        ETH_CALL_PROVIDERS[chain][index][method](requests, { blockTag: blockNumber, from }),
        timeout,
      )
      for (let i = 0; i < requiredCount; i++) {
        if (data[i] == null) throw new Error(`Required call ${requests[i].name} failed at index ${i}`)
      }
      return { data, index }
    } catch (error) {
      console.warn(
        `${chain} ${method} (${requests.length} calls, block ${blockNumber ?? 'latest'}) failed at ${CHAIN_CONF[chain].rpcUrls[index]}`,
        error,
      )
      throw error
    }
  }

  let lastError: unknown
  let index = lastProviderIndex[chain]
  const allowBackup = fastBlockRead[chain] && blockNumber != null && maxErrCount[chain] > 1 && timeout > backupDelay
  for (let attempt = 0; attempt < maxErrCount[chain]; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let backup: number | undefined
    try {
      const primary = request(index)
      if (attempt > 0 || !allowBackup) return (await primary).data
      const result = await Promise.race([
        primary,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), backupDelay)
        }),
      ])
      if (result !== null) return result.data

      backup = (index + 1) % maxErrCount[chain]
      const winner = await Promise.any([primary, request(backup)])
      if (winner.index === backup) switchProvider(chain, index)
      return winner.data
    } catch (error) {
      lastError = error
      index = switchProvider(chain, index)
      if (backup !== undefined) {
        index = switchProvider(chain, backup)
        attempt++
      }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error(`${chain} eth_call failed after ${maxErrCount[chain]} attempts`, { cause: lastError })
}

async function withTimeout<T>(request: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`RPC timeout after ${timeout}ms`)), timeout)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function callWithTimeout(
  chain: Chains,
  requests: Call[],
  blockNumber?: number,
  timeout?: number,
  from?: string,
): Promise<any[]> {
  return multicallWithTimeout(chain, requests, 'all', blockNumber, timeout, from)
}

export function tryWithTimeout(
  chain: Chains,
  requests: Call[],
  blockNumber?: number,
  timeout?: number,
  from?: string,
  requiredCount = 0,
): Promise<any[]> {
  return multicallWithTimeout(chain, requests, 'tryAll', blockNumber, timeout, from, requiredCount)
}

export async function web3EthCall(chain: Chains, method: string, params: any[], timeout = 60_000) {
  const providerCount = WEB3_PROVIDERS[chain].length
  let index = lastProviderIndex[chain]
  let lastError: unknown
  const started = performance.now()
  const previousReadFast = params[0] === 'latest' || fastBlockRead[chain]
  if (method === 'getBlock') fastBlockRead[chain] = false
  for (let i = 0; i < providerCount; i++) {
    const web3: Web3 = WEB3_PROVIDERS[chain][index]

    try {
      const result = await withTimeout<any>((web3.eth as any)[method](...params), timeout)
      if (result === undefined) throw new Error('Empty provider response')
      if (method === 'getBlock') fastBlockRead[chain] = previousReadFast && performance.now() - started <= 500
      return result
    } catch (e) {
      lastError = e
      console.log(`${chain} ${method} failed at provider ${index}: ${String(e)}`)
      index = switchProvider(chain, index)
    }
  }
  throw new Error(`Web3 eth call failed after ${providerCount} attempts: ${chain} ${method}`, { cause: lastError })
}
