<script setup lang="ts">
import { formatUnits, parseUnits } from 'ethers'
import Button from 'primevue/button'
import Checkbox from 'primevue/checkbox'
import InputText from 'primevue/inputtext'
import { computed, ref } from 'vue'
import { getDiv, type ASSETS } from '../constants/constants'
import { revertStrategies, revertQuote } from '../logic/processRevert'
import type { RevertMarket } from '../types'
import { formatApr } from '../utils/formatting'
import StatWithBreakdown from './StatWithBreakdown.vue'
import RevertIncomeChart from './RevertIncomeChart.vue'

const props = defineProps<{ market: RevertMarket; supplied: bigint; asset: ASSETS }>()
const expanded = ref(false)
const withdraw = ref(false)
const input = ref('')
const div = getDiv(props.asset)
const decimals = Math.log10(div)
const current = computed(() => revertQuote(props.market, props.supplied))
const idleOnly = ref(false)
const aprInput = ref('')
const premiumInput = ref('')
const exposureInput = ref('')
const retainInput = ref('99')
const selected = ref<'maximum' | 'adjusted' | 'efficient'>('maximum')
const compare = computed(() => aprInput.value.trim() !== '')
const outsideInput = ref(props.market.idle === null ? '' : formatUnits(props.market.idle, decimals))

function parseAmount(input: string) {
  const value = input.trim().replace(',', '.')
  if (!/^\d*\.?\d+$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals) return null
  return parseUnits(value, decimals)
}

function parsePercent(input: string) {
  const value = input.trim().replace(',', '.')
  return /^\d*\.?\d+$/.test(value) ? Number(value) : null
}

const alternativeApr = computed(() => parsePercent(aprInput.value.trim() || '0'))
const premium = computed(() => parsePercent(premiumInput.value.trim() || '0'))
const retain = computed(() => {
  const value = parsePercent(retainInput.value)
  return value !== null && value <= 100 ? value : null
})
const exposure = computed(() => (exposureInput.value.trim() ? parseAmount(exposureInput.value) : undefined))
const minimum = computed(() => (props.supplied > props.market.balance ? props.supplied - props.market.balance : 0n))
const belowMinimum = computed(() => exposure.value != null && exposure.value < minimum.value)
const budget = computed(() => {
  if (compare.value) return parseAmount(outsideInput.value)
  const { idle, maxDeposit } = props.market
  return idleOnly.value && idle !== null ? idle : maxDeposit
})
const strategies = computed(() => {
  if (
    alternativeApr.value === null ||
    budget.value === null ||
    premium.value === null ||
    retain.value === null ||
    exposure.value === null ||
    belowMinimum.value
  )
    return null
  return revertStrategies(props.market, props.supplied, budget.value, alternativeApr.value, {
    riskPremium: premium.value,
    maxExposure: exposure.value,
    retain: retain.value,
  })
})
const best = computed(() => strategies.value?.[selected.value])
const formatAmount = new Intl.NumberFormat('en-US', { maximumFractionDigits: decimals }).format

function previewBest(delta: bigint) {
  withdraw.value = delta < 0n
  input.value = formatUnits(delta < 0n ? -delta : delta, decimals)
}

const limit = computed(() => {
  if (!withdraw.value)
    return budget.value !== null && budget.value < props.market.maxDeposit ? budget.value : props.market.maxDeposit
  return props.supplied < props.market.balance ? props.supplied : props.market.balance
})
const preview = computed(() => {
  if (!input.value.trim() || budget.value === null || alternativeApr.value === null || !strategies.value) return null
  const amount = parseAmount(input.value)
  if (amount === null) return { error: `Enter an amount with up to ${decimals} decimals.` }
  if (!amount) return { error: 'Enter an amount above zero.' }
  if (amount > limit.value) return { error: `Maximum ${formatUnits(limit.value, decimals)} ${props.asset}` }
  const delta = withdraw.value ? -amount : amount
  if (exposure.value != null && props.supplied + delta > exposure.value)
    return { error: 'The resulting position exceeds max exposure.' }
  const quote = revertQuote(props.market, props.supplied, delta)
  const currentAlternative = (Number(budget.value) * alternativeApr.value) / 36500
  const alternativeDaily = (Number(budget.value - delta) * alternativeApr.value) / 36500
  return { ...quote, currentAlternative, alternativeDaily }
})
</script>

<template>
  <details @toggle="expanded = ($event.target as HTMLDetailsElement).open">
    <summary>Simulate supply APR</summary>
    <section class="optimum">
      <strong>Compare daily earnings</strong>
      <label class="row">
        Alternative APR
        <InputText
          v-model="aprInput"
          inputmode="decimal"
          maxlength="12"
          placeholder="e.g. 7"
          size="small"
          :invalid="alternativeApr === null"
          aria-label="Alternative APR"
        />
        %
      </label>
      <small v-if="alternativeApr === null" role="alert">Enter a nonnegative APR in percent.</small>
      <template v-else-if="compare">
        <label class="row">
          Outside Revert now
          <InputText
            v-model="outsideInput"
            inputmode="decimal"
            maxlength="80"
            size="small"
            :invalid="budget === null"
            :aria-label="'Funds outside Revert in ' + asset"
          />
          {{ asset }}
        </label>
        <small v-if="budget === null" role="alert"
          >Enter available funds or 0, with up to {{ decimals }} decimals.</small
        >
        <small v-else class="text-secondary">Any funds left outside Revert earn {{ alternativeApr }}% APR.</small>
      </template>
      <label v-else-if="market.idle !== null" class="row">
        <Checkbox v-model="idleOnly" binary size="small" />
        <small>Limit deposits to idle funds ({{ formatAmount(Number(market.idle) / div) }} {{ asset }})</small>
      </label>
      <small v-else class="block text-secondary">Idle balance unavailable. Using the vault limit.</small>
      <label class="row">
        Risk premium
        <InputText
          v-model="premiumInput"
          size="small"
          inputmode="decimal"
          maxlength="12"
          placeholder="0"
          aria-label="Risk premium in percentage points"
          :invalid="premium === null"
          @input="selected = 'adjusted'"
        />
        pp
      </label>
      <small v-if="premium === null" role="alert">Enter a nonnegative premium.</small>
      <small v-else class="text-secondary"
        >Extra annual return required for Revert exposure, in percentage points.</small
      >
      <label class="row">
        Max exposure
        <InputText
          v-model="exposureInput"
          size="small"
          inputmode="decimal"
          maxlength="80"
          placeholder="No cap"
          :aria-label="'Max exposure in ' + asset"
          :invalid="exposure === null || belowMinimum"
        />
        {{ asset }}
      </label>
      <small v-if="exposure === null" role="alert">Enter a position limit with up to {{ decimals }} decimals.</small>
      <small v-else-if="belowMinimum" role="alert">
        Too little liquidity to reach this cap. At least {{ formatUnits(minimum, decimals) }} {{ asset }} must remain in
        Revert.
      </small>
      <label class="row">
        Capital efficiency
        <InputText
          v-model="retainInput"
          size="small"
          inputmode="decimal"
          maxlength="12"
          aria-label="Percentage of maximum income to keep"
          :invalid="retain === null"
          @input="selected = 'efficient'"
        />
        %
      </label>
      <small v-if="retain === null" role="alert">Enter a percentage from 0 to 100.</small>
      <small v-else class="text-secondary"
        >Minimum Revert position that keeps {{ retain }}% of maximum daily income within the cap.</small
      >
      <RevertIncomeChart
        v-if="expanded && strategies && retain !== null"
        v-model="selected"
        :strategies="strategies"
        :asset="asset"
        :retain="retain"
      />
      <div v-if="best" aria-live="polite">
        <div v-if="best.delta" class="row">
          <strong
            >{{ best.delta > 0n ? 'Deposit' : 'Withdraw' }} {{ formatAmount(Math.abs(Number(best.delta)) / div) }}
            {{ asset }}</strong
          >
          <Button size="small" severity="secondary" label="Preview" @click="previewBest(best.delta)" />
        </div>
        <div v-else>Keep current position</div>
        <StatWithBreakdown :label="'Revert · ' + formatApr(best.apr)">
          {{ formatAmount(Number(best.inRevert) / div) }} {{ asset }}
        </StatWithBreakdown>
        <StatWithBreakdown v-if="compare" :label="'Alternative · ' + alternativeApr + '%'">
          {{ formatAmount(Number(best.outside) / div) }} {{ asset }}
        </StatWithBreakdown>
        <div>
          <strong>{{ (best.totalDaily / div).toFixed(4) }} {{ asset }}/day</strong>
          <span v-if="best.gain" :class="{ 'text-positive': best.gain > 0 }">
            ({{ best.gain > 0 ? '+' : '−'
            }}{{ Math.abs(best.gain) / div < 0.0001 ? '<0.0001' : (Math.abs(best.gain) / div).toFixed(4) }})
          </span>
        </div>
      </div>
    </section>
    <div v-if="supplied > 0n" class="row actions">
      <Button size="small" label="Deposit" :outlined="withdraw" :aria-pressed="!withdraw" @click="withdraw = false" />
      <Button size="small" label="Withdraw" :outlined="!withdraw" :aria-pressed="withdraw" @click="withdraw = true" />
    </div>
    <div class="row">
      <InputText
        v-model="input"
        size="small"
        inputmode="decimal"
        maxlength="80"
        :aria-label="(withdraw ? 'Withdrawal' : 'Deposit') + ' amount in ' + asset"
        :placeholder="withdraw ? 'Withdrawal amount' : 'Deposit amount'"
        :invalid="!!preview && 'error' in preview"
      />
      <span>{{ asset }}</span>
      <Button
        v-if="withdraw"
        size="small"
        severity="secondary"
        label="Max"
        @click="input = formatUnits(limit, decimals)"
      />
    </div>
    <div aria-live="polite">
      <small v-if="preview && 'error' in preview" role="alert">{{ preview.error }}</small>
      <template v-else-if="preview">
        <StatWithBreakdown label="Supply APR"
          >{{ formatApr(current.apr) }} → {{ formatApr(preview.apr) }}</StatWithBreakdown
        >
        <StatWithBreakdown label="Utilization"
          >{{ current.utilization }}% → {{ preview.utilization }}%</StatWithBreakdown
        >
        <StatWithBreakdown label="Revert per day">
          {{ (current.daily / div).toFixed(4) }} → {{ (preview.daily / div).toFixed(4) }} {{ asset }}
        </StatWithBreakdown>
        <template v-if="compare">
          <StatWithBreakdown label="Alternative per day">
            {{ (preview.currentAlternative / div).toFixed(4) }} → {{ (preview.alternativeDaily / div).toFixed(4) }}
            {{ asset }}
          </StatWithBreakdown>
          <StatWithBreakdown label="Total per day">
            {{ ((current.daily + preview.currentAlternative) / div).toFixed(4) }} →
            {{ ((preview.daily + preview.alternativeDaily) / div).toFixed(4) }} {{ asset }}
          </StatWithBreakdown>
        </template>
      </template>
    </div>
    <small class="text-secondary"
      >Assumes unchanged debt and rate parameters. Excludes gas. No transaction is sent.</small
    >
  </details>
</template>

<style scoped>
details {
  margin-top: 0.5rem;
}
summary {
  color: var(--p-primary-color);
  cursor: pointer;
  font-weight: 500;
}
.row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0.5rem 0;
}
.row input,
.actions button {
  flex: 1;
  min-width: 0;
}
label.row {
  font-size: 0.875rem;
  overflow-wrap: normal;
}
label.row .p-inputtext {
  min-width: 7rem;
}
.optimum {
  margin: 0.75rem 0;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color);
  overflow-wrap: anywhere;
}
.optimum div.row {
  justify-content: space-between;
}
.optimum .p-button {
  flex-shrink: 0;
  white-space: nowrap;
}
</style>
