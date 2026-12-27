import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { transform } from 'esbuild'

const source = await readFile('src/provider/provider.ts', 'utf8')
const { code } = await transform(`
const performance = { now: () => clock };
let clock = 0;
export function advance(ms) { clock += ms }
const CHAIN_CONF = { AVAX: { rpcUrls: ['first', 'second'] } };
export const WEB3_PROVIDERS = { AVAX: [{ eth: {} }, { eth: {} }] };
export const ETH_CALL_PROVIDERS = { AVAX: [{}, {}] };
${source.slice(source.indexOf('const lastProviderIndex:'))}
`, { loader: 'ts', format: 'esm' })
const { ETH_CALL_PROVIDERS: providers, WEB3_PROVIDERS: web3, callWithTimeout, tryWithTimeout, web3EthCall, getCurrentEthCallProvider, advance } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
let attempts = 0
const from = '0x' + '1'.repeat(40)
providers.AVAX[0].all = async () => { attempts++; throw new Error('Unavailable') }
providers.AVAX[1].all = async (_, options) => {
  attempts++
  assert.equal(options.from, from)
  assert.equal(options.blockTag, 123)
  return [42]
}
assert.deepEqual(await callWithTimeout('AVAX', [], 123, 5, from), [42])
assert.equal(attempts, 2)
attempts = 0
for (const provider of providers.AVAX) provider.all = () => { attempts++; return new Promise(() => {}) }
await assert.rejects(callWithTimeout('AVAX', [], 123, 5, from), /AVAX eth_call failed after 2 attempts/)
assert.equal(attempts, 2)
let blockAttempts = 0
for (const provider of web3.AVAX) provider.eth.getBlock = () => { blockAttempts++; return new Promise(() => {}) }
await assert.rejects(web3EthCall('AVAX', 'getBlock', ['latest'], 5), /Web3 eth call failed/)
console.log('RPC retry checks: failover, bounded timeouts and preserved block/from: OK')

assert.equal(blockAttempts, 2)
let optionalAttempts = 0
for (const provider of providers.AVAX) provider.tryAll = async (_, options) => {
  optionalAttempts++
  assert.equal(options.from, from)
  assert.equal(options.blockTag, 123)
  return [null, 7]
}
assert.deepEqual(await tryWithTimeout('AVAX', [], 123, 5, from), [null, 7])
assert.equal(optionalAttempts, 1, 'Individual contract failures must not retry the batch')
const firstError = new Error('RPC offline')
for (const provider of providers.AVAX) provider.all = async () => { throw firstError }
await assert.rejects(callWithTimeout('AVAX', [], 123, 5, from), e => e.cause === firstError)
console.log('Single pass per provider, optional call failures and preserved error cause: OK')

const current = providers.AVAX.indexOf(getCurrentEthCallProvider('AVAX'))
const backup = 1 - current
providers.AVAX[current].tryAll = async () => { throw firstError }
providers.AVAX[backup].tryAll = async (_, { blockTag }) => [blockTag]
assert.deepEqual(await Promise.all([
  tryWithTimeout('AVAX', [], 123),
  tryWithTimeout('AVAX', [], 223),
]), [[123], [223]])
assert.equal(getCurrentEthCallProvider('AVAX'), providers.AVAX[backup])
console.log('Concurrent failures switch provider only once: OK')

const mixedCalls = [{ name: 'getReserveData' }, { name: 'getVaultEntireData' }]
let mixedAttempts = 0
for (const provider of providers.AVAX) provider.tryAll = async () => ++mixedAttempts === 1 ? [null, 1] : [42, null]
assert.deepEqual(await tryWithTimeout('AVAX', mixedCalls, 223, 100, from, 1), [42, null])
assert.equal(mixedAttempts, 2)
console.log('Mixed batches retry failed required reads and accept missing vault quotes: OK')

const primary = getCurrentEthCallProvider('AVAX')
const secondary = providers.AVAX.find(provider => provider !== primary)
let blockMs = 100
for (const provider of web3.AVAX) provider.eth.getBlock = async () => {
  advance(blockMs)
  return { number: 223 }
}
const readBlock = (block = 'latest') => web3EthCall('AVAX', 'getBlock', [block, false])
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let backups = 0
secondary.all = async (_, options) => {
  backups++
  assert.deepEqual(options, { blockTag: 223, from })
  return [2]
}
primary.all = async () => { await delay(1700); return [1] }
await readBlock()
blockMs = 800
await readBlock(123)
assert.deepEqual(await callWithTimeout('AVAX', [], 223, 3000, from), [1])
assert.equal(backups, 0)

blockMs = 100
await readBlock()
primary.all = async () => [1]
assert.deepEqual(await callWithTimeout('AVAX', [], 223, 3000, from), [1])
primary.all = async () => { await delay(1700); throw firstError }
assert.deepEqual(await callWithTimeout('AVAX', [], 223, 3000, from), [2])
assert.equal(backups, 1)
assert.equal(getCurrentEthCallProvider('AVAX'), secondary)
await delay(250)
assert.equal(getCurrentEthCallProvider('AVAX'), secondary)
let failedBackups = 0
primary.tryAll = async () => { failedBackups++; throw firstError }
secondary.tryAll = async () => { await delay(1700); return [null, 3] }
assert.deepEqual(await tryWithTimeout('AVAX', [], 223, 3000), [null, 3])
assert.equal(failedBackups, 1)
assert.equal(getCurrentEthCallProvider('AVAX'), secondary)
console.log('Slow block reads wait, fast reads allow one delayed backup, late failures do not switch again: OK')
