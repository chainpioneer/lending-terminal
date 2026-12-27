<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import Button from 'primevue/button'
import { getDiv, type ASSETS } from '../constants/constants'
import type { revertStrategies } from '../logic/processRevert'

const props = defineProps<{ strategies: ReturnType<typeof revertStrategies>; asset: ASSETS; retain: number }>()
const selected = defineModel<'maximum' | 'adjusted' | 'efficient'>({ required: true })
const keys = ['current', 'maximum', 'adjusted', 'efficient'] as const
const symbols = { current: '●', maximum: '◆', adjusted: '■', efficient: '▲' }
const labels = computed(() => ({
  current: 'Current',
  maximum: 'Max income',
  adjusted: 'Risk-adjusted',
  efficient: `Keep ${props.retain}%`,
}))
const div = getDiv(props.asset)
const gradient = useId()
const formatPosition = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format
const zoom = ref<number | 'peak'>(1)
const maxZoom = computed(() => Math.max(1, Math.min(64, Number(props.strategies.span))))
const scale = computed(() => {
  if (zoom.value !== 'peak') return Math.min(zoom.value, maxZoom.value)
  const { span, maximum } = props.strategies
  const radius = Math.max(...keys.map((key) => Math.abs(Number(props.strategies[key].delta - maximum.delta))))
  // Leave room around nearby markers without letting a distant outlier prevent zooming.
  const fit = radius ? Math.floor((0.43 * Number(span)) / radius) : 8
  return Math.min(maxZoom.value, Math.max(4, fit))
})
const left = 54,
  right = 308,
  top = 43,
  bottom = 175

const chart = computed(() => {
  const series = props.strategies.curve(scale.value)
  const tick = new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumSignificantDigits: scale.value > 1 ? 5 : 4,
  }).format
  const start = series[0].inRevert
  const span = series[series.length - 1].inRevert - start
  const income = series.map((p) => p.totalDaily / div)
  const low = Math.min(...income),
    high = Math.max(...income)
  const points = series.map((p, i) => ({
    ...p,
    x: span ? left + ((right - left) * Number(p.inRevert - start)) / Number(span) : (left + right) / 2,
    y: high > low ? bottom - ((bottom - top) * (income[i] - low)) / (high - low) : (top + bottom) / 2,
  }))
  const markers = keys
    .flatMap((key) => {
      const point = points.find((p) => p.inRevert === props.strategies[key].inRevert)
      return point ? [{ key, ...point, labelX: point.x }] : []
    })
    .sort((a, b) => a.x - b.x)
  // Spread coincident labels while keeping their guides anchored to the exact positions.
  const gap = 22
  for (let i = 1; i < markers.length; i++) {
    markers[i].labelX = Math.max(markers[i].x, markers[i - 1].labelX + gap)
  }
  let end = right
  for (let i = markers.length - 1; i >= 0; i--) {
    const m = markers[i]
    const last = right - gap * (markers.length - 1 - i)
    const center = (Math.min(m.x, end) + m.labelX) / 2
    m.labelX = Math.max(left + i * gap, Math.min(last, center))
    end = Math.min(m.x, end) - gap
  }
  const cap = points.findIndex((p) => p.aboveCap)
  const line = (values: typeof points) => values.map((p) => `${p.x},${p.y}`).join(' ')
  const main = cap < 0 ? points : points.slice(0, cap)
  return {
    points,
    markers,
    start,
    end: start + span,
    line: line(main),
    extension: cap < 0 ? '' : line(points.slice(cap - 1)),
    area: `M${main[0].x},${bottom} L${line(main)} L${main[main.length - 1].x},${bottom} Z`,
    yTicks: (low === high ? [0.5] : [0, 0.5, 1]).map((t) => ({
      y: bottom - (bottom - top) * t,
      label: tick(low + (high - low) * t),
    })),
    xTicks: (span ? [0, 0.5, 1] : [0.5]).map((t) => ({
      x: left + (right - left) * t,
      label: tick((Number(start) + Number(span) * t) / div),
    })),
  }
})

const plot = useTemplateRef('plot')
const cursor = ref<number | null>(null)
watch(chart, () => {
  cursor.value = null
})
const active = computed(() => (cursor.value === null ? null : chart.value.points[cursor.value]))
function inspect(clientX: number) {
  const rect = plot.value!.getBoundingClientRect()
  const x = ((clientX - rect.left) * 320) / rect.width
  cursor.value = chart.value.points.reduce(
    (best, point, i, all) => (Math.abs(point.x - x) < Math.abs(all[best].x - x) ? i : best),
    0,
  )
}
function step(direction: number) {
  cursor.value = Math.max(0, Math.min(chart.value.points.length - 1, (cursor.value ?? 0) + direction))
}
function inspectMarker(position: bigint) {
  cursor.value = chart.value.points.findIndex((point) => point.inRevert === position)
}
</script>

<template>
  <figure>
    <figcaption>
      <span v-if="active"
        >{{ formatPosition(Number(active.inRevert) / div) }} {{ asset }} →
        {{ (active.totalDaily / div).toFixed(4) }}/day</span
      >
      <span v-else>Total daily income · {{ asset }}</span>
    </figcaption>
    <div v-if="maxZoom > 1" class="zoom" role="group" aria-label="Chart zoom">
      <Button
        label="Full"
        size="small"
        severity="secondary"
        :aria-pressed="scale === 1"
        :outlined="scale !== 1"
        @click="zoom = 1"
      />
      <Button
        label="Near peak"
        size="small"
        severity="secondary"
        :aria-pressed="zoom === 'peak'"
        :outlined="zoom !== 'peak'"
        @click="zoom = 'peak'"
      />
      <Button
        label="−"
        aria-label="Zoom out"
        size="small"
        severity="secondary"
        :disabled="scale === 1"
        @click="zoom = Math.floor(scale / 2)"
      />
      <span>{{ scale }}×</span>
      <Button
        label="+"
        aria-label="Zoom in"
        size="small"
        severity="secondary"
        :disabled="scale === maxZoom"
        @click="zoom = Math.min(maxZoom, scale * 2)"
      />
    </div>
    <svg
      ref="plot"
      viewBox="0 0 320 205"
      tabindex="0"
      role="slider"
      aria-label="Revert position and total daily income"
      aria-valuemin="0"
      :aria-valuemax="chart.points.length - 1"
      :aria-valuenow="cursor ?? 0"
      :aria-valuetext="
        active
          ? `${Number(active.inRevert) / div} ${asset}, ${(active.totalDaily / div).toFixed(4)} per day`
          : 'Use arrow keys to inspect the curve'
      "
      @pointermove="inspect($event.clientX)"
      @pointerdown="inspect($event.clientX)"
      @pointerleave="$event.pointerType !== 'touch' && (cursor = null)"
      @blur="cursor = null"
      @keydown.left.prevent="step(-1)"
      @keydown.right.prevent="step(1)"
      @keydown.home.prevent="cursor = 0"
      @keydown.end.prevent="cursor = chart.points.length - 1"
      @keydown.esc="cursor = null"
    >
      <defs>
        <linearGradient :id="gradient" x1="0" y1="0" x2="0" y2="1">
          <stop stop-color="var(--p-primary-color)" stop-opacity=".2" />
          <stop offset="100%" stop-color="var(--p-primary-color)" stop-opacity=".015" />
        </linearGradient>
      </defs>
      <g v-for="t in chart.yTicks" :key="t.y">
        <line :x1="left" :x2="right" :y1="t.y" :y2="t.y" stroke="var(--p-content-border-color)" />
        <text :x="left - 8" :y="t.y + 4" text-anchor="end">{{ t.label }}</text>
      </g>
      <text
        v-for="t in chart.xTicks"
        :key="t.x"
        :x="t.x"
        y="196"
        :text-anchor="t.x === right ? 'end' : t.x === left ? 'start' : 'middle'"
      >
        {{ t.label }}
      </text>
      <path :d="chart.area" :fill="`url(#${gradient})`" />
      <polyline :points="chart.line" stroke="var(--p-primary-color)" />
      <polyline v-if="chart.extension" :points="chart.extension" stroke="currentColor" stroke-dasharray="4 4" />
      <g v-for="m in chart.markers" :key="m.key" :class="m.key">
        <path :d="`M${m.labelX} 23 L${m.x} 37 V${m.y}`" fill="none" stroke="currentColor" stroke-width="1.25" />
        <circle :cx="m.x" :cy="m.y" r="4" fill="currentColor" />
        <text
          class="symbol"
          :x="m.labelX"
          y="16"
          text-anchor="middle"
          @pointermove.stop="inspectMarker(m.inRevert)"
          @pointerdown.stop="inspectMarker(m.inRevert)"
        >
          {{ symbols[m.key] }}
        </text>
      </g>
      <g v-if="active">
        <line :x1="active.x" :x2="active.x" :y1="top" :y2="bottom" stroke="currentColor" stroke-dasharray="3 3" />
        <circle
          :cx="active.x"
          :cy="active.y"
          r="5"
          fill="currentColor"
          stroke="var(--p-content-background)"
          stroke-width="2"
        />
      </g>
    </svg>
    <small class="text-secondary">Position in Revert · {{ asset }}</small>
    <small v-if="chart.extension" class="block text-secondary">Dashed line above max exposure</small>
  </figure>
  <div class="strategy heading">
    <span>{{ asset }}</span
    ><span>In Revert</span><span>Total/day</span>
  </div>
  <component
    v-for="key in keys"
    :is="key === 'current' ? 'div' : 'button'"
    :key="key"
    :type="key === 'current' ? undefined : 'button'"
    class="strategy"
    :aria-pressed="key === 'current' ? undefined : key === selected"
    @click="key !== 'current' && (selected = key)"
  >
    <span
      ><b :class="key" aria-hidden="true">{{ symbols[key] }}</b> {{ labels[key] }}</span
    >
    <span>
      <span v-if="strategies[key].inRevert < chart.start" aria-label="Left of chart">←</span>
      {{ formatPosition(Number(strategies[key].inRevert) / div) }}
      <span v-if="strategies[key].inRevert > chart.end" aria-label="Right of chart">→</span>
    </span>
    <span>{{ (strategies[key].totalDaily / div).toFixed(4) }}</span>
  </component>
</template>

<style scoped>
figure {
  margin: 0.8rem 0 0;
  text-align: center;
}
figcaption {
  font-size: 0.875rem;
  font-weight: 600;
}
.zoom {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin: 0.5rem 0;
  font-size: 0.8125rem;
}
.zoom .p-button {
  padding: 0.375rem 0.5rem;
  font-size: inherit;
}
.zoom .p-button:nth-child(3) {
  margin-left: auto;
}
.zoom span {
  min-width: 2rem;
}
svg {
  display: block;
  width: 100%;
  touch-action: pan-y;
  cursor: crosshair;
}
text {
  font-size: 13px;
  fill: var(--p-text-muted-color);
}
polyline {
  fill: none;
  stroke-width: 2.5;
  stroke-linejoin: round;
}
.symbol {
  font-size: 18px;
  fill: currentColor;
}
.current {
  color: light-dark(#2563eb, #60a5fa);
}
.maximum {
  color: light-dark(#047857, #34d399);
}
.adjusted {
  color: light-dark(#b45309, #fbbf24);
}
.efficient {
  color: light-dark(#7c3aed, #c4b5fd);
}
.strategy {
  display: grid;
  grid-template-columns: 1.25fr 1fr 0.8fr;
  gap: 0.25rem;
  align-items: center;
  width: 100%;
  padding: 0.5rem 0.25rem;
  font: inherit;
  font-size: 0.8125rem;
  color: inherit;
  text-align: right;
  background: none;
  border: 1px solid transparent;
  border-radius: 0.375rem;
}
.strategy span:first-child {
  text-align: left;
}
.heading {
  color: var(--p-text-muted-color);
  margin-top: 0.5rem;
}
button.strategy {
  cursor: pointer;
}
button.strategy:hover,
button.strategy[aria-pressed='true'] {
  background: var(--p-content-hover-background);
}
button.strategy[aria-pressed='true'] {
  border-color: var(--p-primary-color);
  font-weight: 600;
}
</style>
