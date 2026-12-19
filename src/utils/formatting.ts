import { isAddress } from 'web3-validator'

export function toUSDCurrency(n: number | string): string {
  return Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export function formatApr(apr: number): string {
  if (apr > 0 && apr < 0.01) return '<0.01%'
  if (apr < 0 && apr > -0.01) return '>-0.01%'
  return `${Number(apr.toFixed(2))}%`
}

export function formatCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1_000_000_000) return (n / 1_000_000_000).toFixed(2) + 'B'
  if (abs >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (abs >= 1_000) return (n / 1_000).toFixed(2) + 'K'
  return n.toFixed(2)
}

export function toUSDCompact(n: number): string {
  return '$' + formatCompact(n)
}

export function extractAddresses(str: string): string[] {
  return str.split(',').map((s) => s.replace(' ', ''))
}

export function invalidAddresses(str: string) {
  const addresses = extractAddresses(str)

  const addr: { [a: string]: true } = {}
  return (
    addresses.find((a) => {
      if (addr[a]) return a
      addr[a] = true
      return !isAddress(a)
    }) !== undefined
  )
}
