import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createChart, CandlestickSeries, LineSeries, AreaSeries } from 'lightweight-charts'
import './style.css'
import './arrakis-testnet.css'

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://localhost:3001' : '')
const REQUIRE_BETA_ACCESS = import.meta.env.VITE_REQUIRE_BETA_ACCESS === 'true'
const PAPER_VENUE = import.meta.env.VITE_PAPER_VENUE || 'hyperliquid'
const BETA_CODE_SESSION_KEY = 'arrakis-beta-access-code'
const TESTER_TOKEN_KEY = 'arrakis-tester-token'


function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {})
  try {
    const betaCode = window.sessionStorage.getItem(BETA_CODE_SESSION_KEY)
    const testerToken = window.localStorage.getItem(TESTER_TOKEN_KEY)
    if (betaCode) headers.set('X-ARRAKIS-BETA-CODE', betaCode)
    if (testerToken) headers.set('Authorization', `Bearer ${testerToken}`)
  } catch {
    // Storage can be disabled; the API returns its normal authorization error.
  }
  return fetch(url, { ...options, headers })
}

// Reference market data (spot prices, candles, depth) is served by the ARRAKIS
// backend, which validates upstream responses, caches them and reports source
// and freshness metadata. The browser never calls the upstream provider directly.
async function fetchReference(path) {
  const response = await apiFetch(`${API_BASE}/api/reference${path}`)
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error || `Reference data request failed (HTTP ${response.status}).`)
  return payload
}

// Human-readable source and freshness label. Stale data is always labelled STALE
// and carries the backend's warning text in the tooltip.
// Maps the backend spreadSampleStatus payload to display text. A spread
// percentage is never produced here: unavailable and invalid states carry only a
// reason, so they can never render as 0%.
const SPREAD_STATUS_HEADLINES = {
  valid: 'Spread sampled from confirmed, fresh marks',
  unavailable: 'Spread not recorded: a venue has no confirmed mark this cycle',
  invalid: 'Spread not recorded: a mark failed validation or is stale',
  not_sampled_yet: 'Spread sampling has not run yet',
  sampler_error: 'Spread sampling failed this cycle',
}

function toSpreadSampleStatusView(status) {
  if (!status || typeof status !== 'object' || typeof status.status !== 'string') return null
  const headline = SPREAD_STATUS_HEADLINES[status.status] ?? 'Spread sampling status unknown'
  const legs = Array.isArray(status.legs)
    ? status.legs.map((leg) => ({
        venue: String(leg?.venue ?? 'unknown venue'),
        message: String(status.legMessages?.[leg?.venue] ?? leg?.code ?? 'no detail'),
      }))
    : []
  return { status: status.status, headline, legs }
}

function referenceLabel(metadata) {
  if (!metadata) return 'Reference data unavailable'
  const source = metadata.source === 'binance' ? 'Binance spot' : String(metadata.source || 'reference')
  const seconds = Math.max(0, Math.round((Number(metadata.ageMs) || 0) / 1000))
  const freshness = metadata.status === 'stale' ? 'STALE' : 'live'
  const base = `${source} via ARRAKIS · ${freshness} · ${seconds}s old`
  return metadata.status === 'stale' && metadata.warning ? `${base} · ${metadata.warning}` : base
}

function TokenIcon({ asset, size = 32 }) {
  const token = String(asset || '').toUpperCase()
  const common = { width: size, height: size, viewBox: '0 0 36 36', className: `arrakis-token-icon token-icon-${token.toLowerCase()}`, role: 'img', 'aria-label': `${token} token logo`, focusable: 'false' }
  if (token === 'USDC') return (
    <svg {...common}>
      <circle cx="18" cy="18" r="18" fill="#2775CA" />
      <path d="M23.4 11.1c-1.55-.9-3.35-1.4-5.4-1.4-4.65 0-8.4 3.75-8.4 8.4s3.75 8.4 8.4 8.4c2.05 0 3.85-.5 5.4-1.4" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M18 11.6v12.8m-2.5-9.9h4.2c2.8 0 2.8 3.4 0 3.4h-3.4c-2.8 0-2.8 3.4 0 3.4h4.2" fill="none" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
  if (token === 'ETH') return (
    <svg {...common}>
      <circle cx="18" cy="18" r="18" fill="#222630" />
      <path d="M18 4.7 9.2 18 18 22.1 26.8 18Z" fill="#DDE1E8" />
      <path d="M18 4.7 18 22.1 26.8 18Z" fill="#929BAA" />
      <path d="m9.2 20 8.8 11.2L26.8 20 18 25.1Z" fill="#AAB2C1" />
      <path d="M18 25.1v6.1L26.8 20Z" fill="#70798A" />
    </svg>
  )
  if (token === 'BTC') return (<svg {...common}><circle cx="18" cy="18" r="18" fill="#F7931A" /><text x="18" y="24" textAnchor="middle" fontSize="21" fontWeight="700" fill="#fff">₿</text></svg>)
  if (token === 'SOL') return (
    <svg {...common}>
      <circle cx="18" cy="18" r="18" fill="#101113" />
      <path d="M10 9.2h17l-3.1 4H6.9Z" fill="#A18BFA" />
      <path d="M9.1 16h17l-3.2 4H5.9Z" fill="#66E3C4" />
      <path d="M10 22.8h17l-3.1 4H6.9Z" fill="#A18BFA" />
    </svg>
  )
  if (token === 'BNB') return (
    <svg {...common}>
      <circle cx="18" cy="18" r="18" fill="#F3BA2F" />
      <path d="m18 6.8 4.1 4.1-2.6 2.6-1.5-1.5-1.5 1.5-2.6-2.6Z" fill="#fff" />
      <path d="m10.5 14.3 2.6 2.6-2.6 2.6-2.6-2.6Z" fill="#fff" />
      <path d="m25.5 14.3 2.6 2.6-2.6 2.6-2.6-2.6Z" fill="#fff" />
      <path d="m18 15.4 2.6 2.6-2.6 2.6-2.6-2.6Z" fill="#fff" />
      <path d="m18 22.7 1.5-1.5 2.6 2.6-4.1 4.1-4.1-4.1 2.6-2.6Z" fill="#fff" />
    </svg>
  )
  return <svg {...common}><circle cx="18" cy="18" r="18" fill="#373737" /><text x="18" y="23" textAnchor="middle" fontSize="13" fontWeight="700" fill="#fff">{token.slice(0, 1)}</text></svg>
}

const money = (value, digits = 2) =>
  Number.isFinite(Number(value))
    ? Number(value).toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    : '—'

function useReferenceData(selectedVenue) {
  const [marketPrice, setMarketPrice] = useState(null)
  const [marketChange, setMarketChange] = useState(null)
  const [marketStatus, setMarketStatus] = useState('Connecting to ARRAKIS')

  const [fundingRate, setFundingRate] = useState(null)
  const [fundingStatus, setFundingStatus] = useState('Loading')

  const [openInterest, setOpenInterest] = useState(null)
  const [openInterestStatus, setOpenInterestStatus] = useState('Loading')
  const [openInterestHistory, setOpenInterestHistory] = useState([])
  const [openInterestHistoryStatus] = useState('Not provided by backend')

  
  useEffect(() => {
    let cancelled = false

    async function loadMarketData() {
      try {
        const response = await apiFetch(
          `${API_BASE}/api/markets?venue=${selectedVenue}`,
        )
        if (!response.ok) throw new Error('Market API request failed')

        const result = await response.json()
        const markets = Array.isArray(result.markets) ? result.markets : []

        const sol = markets.find(
          (market) =>
            (market.baseAsset?.toUpperCase() === 'SOL' ||
              market.symbol?.toUpperCase().startsWith('SOL-')) &&
            market.markPrice != null,
        ) ?? markets.find(
          (market) =>
            market.baseAsset?.toUpperCase() === 'SOL' ||
            market.symbol?.toUpperCase().startsWith('SOL-'),
        )

        if (cancelled) return

        // Label the venue that actually supplied the row, not the selected filter.
        const supplyingVenueName = sol?.venue === 'dydx'
          ? 'dYdX reference data'
          : sol?.venue === 'hyperliquid'
            ? 'Hyperliquid reference data'
            : null
        const venueName =
          supplyingVenueName ??
          (selectedVenue === 'all'
            ? 'All venues'
            : selectedVenue === 'dydx'
              ? 'dYdX reference data'
              : 'Hyperliquid reference data')

        if (!sol) {
          setMarketPrice(null)
          setFundingRate(null)
          setOpenInterest(null)
          setMarketStatus(`SOL unavailable · ${venueName}`)
          setFundingStatus('Unavailable')
          setOpenInterestStatus('Unavailable')
          setOpenInterestHistory([])
          return
        }

        const toValidNumber = (value) => {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

const price = toValidNumber(sol.markPrice)
const funding = toValidNumber(sol.fundingRate)
const interest = toValidNumber(sol.openInterest)

        setMarketPrice(price)
setMarketStatus(
  price === null ? 'Price unavailable' : venueName
)

setFundingRate(funding)
setFundingStatus(
  funding === null ? 'Funding unavailable' : venueName
)

setOpenInterest(interest)
setOpenInterestStatus(
  interest === null ? 'Open interest unavailable' : venueName
)
      } catch {
        if (!cancelled) {
          setMarketPrice(null)
          setFundingRate(null)
          setOpenInterest(null)
          setMarketStatus('Market data unavailable')
          setFundingStatus('Market data unavailable')
          setOpenInterestStatus('Market data unavailable')
        }
      }
    }

    loadMarketData()
    const timer = setInterval(loadMarketData, 15000)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [selectedVenue])


  useEffect(() => {
    let cancelled = false

    async function load24HourChange() {
      try {
        const payload = await fetchReference('/prices')
        const solQuote = (Array.isArray(payload.prices) ? payload.prices : []).find((item) => item.asset === 'SOL')
        const change = Number(solQuote?.change24h)

        if (!cancelled && Number.isFinite(change)) {
          setMarketChange(change)
        }
      } catch (error) {
        console.error('Failed to load 24-hour reference change:', error)
      }
    }

    load24HourChange()
    const timer = setInterval(load24HourChange, 15000)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  return {
    marketPrice,
    marketChange,
    marketStatus,
    fundingRate,
    fundingStatus,
    openInterest,
    openInterestStatus,
    openInterestHistory,
    openInterestHistoryStatus,
  }
}


function SolChart({ asset = 'SOL' }) {
  const containerRef = useRef(null)
  const chartRef = useRef(null)
  const candleRef = useRef(null)
  const lineRef = useRef(null)
  const areaRef = useRef(null)
  const emaRef = useRef(null)
  const smaRef = useRef(null)
  const toolRef = useRef('crosshair')
  const [timeframe, setTimeframe] = useState('1h')
  const [range, setRange] = useState('1W')
  const [chartSource, setChartSource] = useState(asset === 'BNB' ? 'binance' : 'phoenix')
  const activeChartSource = chartSource !== 'binance' && asset !== 'BNB' ? chartSource : 'binance'
  const timeframeRef = useRef(timeframe)
  const firstMeasureRef = useRef(null)
  const priceLinesRef = useRef([])
  const [chartType, setChartType] = useState('candles')
  const [tool, setTool] = useState('crosshair')
  const [showEma, setShowEma] = useState(false)
  const [showSma, setShowSma] = useState(false)
  const [chartStatus, setChartStatus] = useState('Loading reference candles')
  const [measurement, setMeasurement] = useState(null)
  const [drawings, setDrawings] = useState(0)

  useEffect(() => { toolRef.current = tool }, [tool])
  useEffect(() => { if (asset === 'BNB' && chartSource !== 'binance') setChartSource('binance') }, [asset, chartSource])
  useEffect(() => { timeframeRef.current = timeframe }, [timeframe])

  useEffect(() => {
    if (!containerRef.current) return
    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: { background: { color: '#111318' }, textColor: '#9296A0', fontFamily: 'Inter, system-ui, sans-serif' },
      grid: { vertLines: { color: '#20232A' }, horzLines: { color: '#20232A' } },
      rightPriceScale: { borderColor: '#282B32' },
      timeScale: { borderColor: '#282B32', timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0, vertLine: { color: '#8A6528', labelBackgroundColor: '#8A6528' }, horzLine: { color: '#8A6528', labelBackgroundColor: '#8A6528' } },
      handleScroll: true,
      handleScale: true,
    })
    const common = { priceLineVisible: true, lastValueVisible: true }
    const candles = chart.addSeries(CandlestickSeries, { ...common, upColor: '#14F195', downColor: '#F06464', borderUpColor: '#14F195', borderDownColor: '#F06464', wickUpColor: '#14F195', wickDownColor: '#F06464' })
    const line = chart.addSeries(LineSeries, { ...common, color: '#14F195', lineWidth: 2, visible: false })
    const area = chart.addSeries(AreaSeries, { ...common, lineColor: '#14F195', topColor: 'rgba(20,241,149,0.22)', bottomColor: 'rgba(20,241,149,0.01)', visible: false })
    const ema = chart.addSeries(LineSeries, { color: '#D7A84B', lineWidth: 2, title: 'EMA 20', visible: false, priceLineVisible: false, lastValueVisible: false })
    const sma = chart.addSeries(LineSeries, { color: '#6FA8FF', lineWidth: 2, title: 'SMA 50', visible: false, priceLineVisible: false, lastValueVisible: false })
    chartRef.current = chart
    candleRef.current = candles
    lineRef.current = line
    areaRef.current = area
    emaRef.current = ema
    smaRef.current = sma

    const onChartClick = (param) => {
      if (!param.point || !param.time) return
      const price = candles.coordinateToPrice(param.point.y)
      if (price == null || !Number.isFinite(Number(price))) return
      if (toolRef.current === 'horizontal') {
        const priceLine = candles.createPriceLine({ price: Number(price), color: '#D7A84B', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '水平线' })
        priceLinesRef.current.push(priceLine)
        setDrawings((count) => count + 1)
      } else if (toolRef.current === 'ruler') {
        if (!firstMeasureRef.current) {
          firstMeasureRef.current = { time: param.time, price: Number(price) }
          setMeasurement({ pending: true, startPrice: Number(price) })
        } else {
          const first = firstMeasureRef.current
          const delta = Number(price) - first.price
          const percent = first.price ? delta / first.price * 100 : 0
          const durationSeconds = Math.abs(Number(param.time) - Number(first.time))
          const intervalSeconds = ({ '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 })[timeframeRef.current] || 3600
          const bars = Number.isFinite(durationSeconds) ? Math.round(durationSeconds / intervalSeconds) : null
          setMeasurement({ pending: false, startPrice: first.price, endPrice: Number(price), delta, percent, bars, from: first.time, to: param.time })
          firstMeasureRef.current = null
        }
      }
    }
    chart.subscribeClick(onChartClick)
    return () => {
      chart.unsubscribeClick(onChartClick)
      chart.remove()
      chartRef.current = null
      candleRef.current = null
      lineRef.current = null
      areaRef.current = null
      emaRef.current = null
      smaRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function loadCandles() {
      setChartStatus(activeChartSource === 'phoenix' ? 'Loading Phoenix perpetual candles' : activeChartSource === 'velocity' ? 'Loading Velocity oracle candles' : activeChartSource === 'pacifica' ? 'Loading Pacifica mark candles' : 'Loading Binance spot reference candles')
      try {
        const endTime = Date.now()
        let candles = []
        let statusText = ''
        const usePhoenix = activeChartSource === 'phoenix'
        const useVelocity = activeChartSource === 'velocity'
        const usePacifica = activeChartSource === 'pacifica'
        if (usePhoenix) {
          const rangeIntervals = { '1W': '1h', '1M': '4h', '3M': '4h', '6M': '1d', '1Y': '1d', '3Y': '1d', '5Y': '1d', '7Y': '1d', 'ALL': '1d' }
          const rangeDurations = { '1W': 7, '1M': 30, '3M': 90, '6M': 180, '1Y': 365, '3Y': 365 * 3, '5Y': 365 * 5, '7Y': 365 * 7 }
          const intervalMs = { '1s': 1000, '5s': 5000, '1m': 60000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000, '1d': 86400000 }
          const selectedInterval = range ? rangeIntervals[range] : timeframe
          const startTime = range === 'ALL' ? Date.UTC(2017, 0, 1) : range ? endTime - rangeDurations[range] * 24 * 60 * 60 * 1000 : endTime - 200 * (intervalMs[selectedInterval] || 3600000)
          const params = new URLSearchParams({ market: asset, timeframe: selectedInterval, from: String(startTime), to: String(endTime), limit: '10000' })
          const payload = await apiFetch(`${API_BASE}/api/solana/phoenix/candles?${params.toString()}`, { cache: 'no-store' }).then((response) => response.json().then((data) => {
            if (!response.ok) throw new Error(data.error || 'Phoenix candle request failed.')
            return data
          }))
          candles = (Array.isArray(payload.candles) ? payload.candles : []).map((row) => ({
            time: Math.floor(Number(row.time) / 1000),
            open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
          })).filter((row) => Number.isFinite(row.time) && Number.isFinite(row.open) && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close))
          statusText = `Phoenix perpetual ${payload.priceBasis} · ${candles.length} candles`
        } else if (useVelocity) {
          const rangeResolutions = { '1W': '60', '1M': '240', '3M': '240', '6M': 'D', '1Y': 'D', '3Y': 'W', '5Y': 'W', '7Y': 'M', 'ALL': 'M' }
          const rangeDurations = { '1W': 7, '1M': 30, '3M': 90, '6M': 180, '1Y': 365, '3Y': 365 * 3, '5Y': 365 * 5, '7Y': 365 * 7 }
          const intervalMs = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000, '1w': 604800000 }
          const intervalResolutions = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D', '1w': 'W' }
          const selectedResolution = range ? rangeResolutions[range] : intervalResolutions[timeframe]
          const minimumStart = 1668470400
          const requestedStart = range === 'ALL' ? minimumStart : range ? Math.floor((endTime - rangeDurations[range] * 24 * 60 * 60 * 1000) / 1000) : Math.floor((endTime - 200 * (intervalMs[timeframe] || 3600000)) / 1000)
          const startTs = Math.max(minimumStart, requestedStart)
          const endTs = Math.floor(endTime / 1000)
          const params = new URLSearchParams({ market: asset, resolution: selectedResolution, startTs: String(startTs), endTs: String(endTs), limit: '1000' })
          const response = await apiFetch(`${API_BASE}/api/solana/velocity/candles?${params.toString()}`, { cache: 'no-store' })
          const payload = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(payload.error || 'Velocity candle request failed.')
          candles = (Array.isArray(payload.candles) ? payload.candles : []).map((row) => ({
            time: Number(row.time), open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
          })).filter((row) => Number.isFinite(row.time) && Number.isFinite(row.open) && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close))
          statusText = `Velocity oracle candles · ${candles.length} · ${candles.length ? new Date(candles[0].time * 1000).toLocaleDateString() : "no coverage"} onward`
        } else if (usePacifica) {
          const rangeIntervals = { '1W': '1h', '1M': '4h', '3M': '4h', '6M': '1d', '1Y': '1d', '3Y': '1d', '5Y': '1d', '7Y': '1d', 'ALL': '1d' }
          const rangeDurations = { '1W': 7, '1M': 30, '3M': 90, '6M': 180, '1Y': 365, '3Y': 365 * 3, '5Y': 365 * 5, '7Y': 365 * 7 }
          const intervalMs = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '8h': 28800000, '12h': 43200000, '1d': 86400000 }
          const selectedInterval = range ? rangeIntervals[range] : timeframe
          const startTime = range === 'ALL' ? Date.UTC(2025, 0, 1) : range ? endTime - rangeDurations[range] * 24 * 60 * 60 * 1000 : endTime - 200 * (intervalMs[timeframe] || 3600000)
          const params = new URLSearchParams({ market: asset, interval: selectedInterval, startTime: String(startTime), endTime: String(endTime), priceBasis: 'mark' })
          const response = await apiFetch(`${API_BASE}/api/solana/pacifica/candles?${params.toString()}`, { cache: 'no-store' })
          const payload = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(payload.error || 'Pacifica candle request failed.')
          candles = (Array.isArray(payload.candles) ? payload.candles : []).map((row) => ({
            time: Number(row.time), open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
          })).filter((row) => Number.isFinite(row.time) && Number.isFinite(row.open) && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close))
          statusText = `Pacifica mark candles · ${candles.length} · ${candles.length ? new Date(candles[0].time * 1000).toLocaleDateString() : "no coverage"} onward`
        } else {
          const rangeIntervals = { '1W': '1h', '1M': '4h', '3M': '1d', '6M': '1d', '1Y': '1d', '3Y': '1w', '5Y': '1w', '7Y': '1w', 'ALL': '1M' }
          const rangeDurations = { '1W': 7, '1M': 30, '3M': 90, '6M': 180, '1Y': 365, '3Y': 365 * 3, '5Y': 365 * 5, '7Y': 365 * 7 }
          const selectedInterval = range ? rangeIntervals[range] : timeframe
          const startTime = range === 'ALL' ? Date.UTC(2017, 0, 1) : range ? endTime - rangeDurations[range] * 24 * 60 * 60 * 1000 : null
          const params = new URLSearchParams({ asset, interval: selectedInterval, ...(range ? { startTime: String(startTime), endTime: String(endTime) } : { limit: '200' }) })
          const payload = await fetchReference(`/klines?${params.toString()}`)
          candles = (Array.isArray(payload.candles) ? payload.candles : []).map((row) => ({ time: Math.floor(Number(row.openTime) / 1000), open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close) })).filter((row) => Number.isFinite(row.time) && Number.isFinite(row.open) && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close))
          statusText = `${referenceLabel(payload.metadata)} · ${candles.length} candles`
        }
        if (cancelled || !candleRef.current) return
        const line = candles.map((row) => ({ time: row.time, value: row.close }))
        candleRef.current.setData(candles)
        lineRef.current?.setData(line)
        areaRef.current?.setData(line)
        const emaPeriod = 20
        let average = null
        const alpha = 2 / (emaPeriod + 1)
        const emaData = candles.map((row, index) => {
          average = index === 0 ? row.close : row.close * alpha + average * (1 - alpha)
          return { time: row.time, value: average }
        }).slice(emaPeriod - 1)
        emaRef.current?.setData(emaData)
        const smaData = candles.map((row, index) => {
          if (index < 49) return null
          const average = candles.slice(index - 49, index + 1).reduce((sum, candle) => sum + candle.close, 0) / 50
          return { time: row.time, value: average }
        }).filter(Boolean)
        smaRef.current?.setData(smaData)
        chartRef.current?.timeScale().fitContent()
        setChartStatus(statusText)
      } catch (error) {
        if (!cancelled) setChartStatus(`Chart data unavailable · ${error instanceof Error ? error.message : 'retrying'}`)
      }
    }
    loadCandles()
    const refreshMs = range === '1W' || range === null ? 15000 : ['1M', '3M', '6M', '1Y'].includes(range) ? 60000 : null
    const timer = refreshMs ? setInterval(loadCandles, refreshMs) : null
    return () => { cancelled = true; if (timer) clearInterval(timer) }
  }, [timeframe, asset, range, chartSource, activeChartSource])

  useEffect(() => {
    candleRef.current?.applyOptions({ visible: chartType === 'candles' })
    lineRef.current?.applyOptions({ visible: chartType === 'line' })
    areaRef.current?.applyOptions({ visible: chartType === 'area' })
    emaRef.current?.applyOptions({ visible: showEma })
    smaRef.current?.applyOptions({ visible: showSma })
  }, [chartType, showEma, showSma])

  function chooseTool(next) {
    firstMeasureRef.current = null
    setMeasurement(null)
    setTool(next)
  }

  return (
    <section className="panel chart-panel">
      <div className="panel-heading chart-heading">
        <div><div className="eyebrow">MARKET CHART</div><h2>{asset} / USDT</h2><p className="muted small">{activeChartSource === 'phoenix' ? 'Phoenix Solana perpetual candles · mark series when supplied' : activeChartSource === 'velocity' ? 'Velocity Solana perpetual oracle candles · not a mark or fill price' : activeChartSource === 'pacifica' ? 'Pacifica Solana perpetual mark-price candles' : 'Binance spot reference (not perpetual mark or execution price)'} · Sandbox execution remains separate</p></div>
        <div style={{ display: 'grid', gap: 7, justifyItems: 'end' }}>
          <div className="timeframes" aria-label="Chart data source">
            <button type="button" className={activeChartSource === 'phoenix' ? 'timeframe active' : 'timeframe'} disabled={asset === 'BNB'} onClick={() => { setChartSource('phoenix'); setRange('1W'); setTimeframe('1h'); }}>Phoenix Perp</button>
            <button type="button" className={activeChartSource === 'velocity' ? 'timeframe active' : 'timeframe'} disabled={asset === 'BNB'} onClick={() => { setChartSource('velocity'); setRange('1W'); setTimeframe('1h'); }}>Velocity Oracle</button>
            <button type="button" className={activeChartSource === 'pacifica' ? 'timeframe active' : 'timeframe'} disabled={asset === 'BNB'} onClick={() => { setChartSource('pacifica'); setRange('1W'); setTimeframe('1h'); }}>Pacifica Mark</button>
            <button type="button" className={activeChartSource === 'binance' ? 'timeframe active' : 'timeframe'} onClick={() => { setChartSource('binance'); setRange('1W'); setTimeframe('1h'); }}>Binance Spot</button>
          </div>
          <div className="timeframes" aria-label="Historical range">{['1W', '1M', '3M', '6M', '1Y', '3Y', '5Y', '7Y', 'ALL'].map((item) => <button key={item} type="button" className={range === item ? 'timeframe active' : 'timeframe'} onClick={() => { setRange(item); setTimeframe(activeChartSource === 'phoenix' ? ({ '1W': '1h', '1M': '4h', '3M': '4h', '6M': '1d', '1Y': '1d', '3Y': '1d', '5Y': '1d', '7Y': '1d', 'ALL': '1d' })[item] : activeChartSource === 'velocity' ? ({ '1W': '1h', '1M': '4h', '3M': '4h', '6M': '1d', '1Y': '1d', '3Y': '1w', '5Y': '1w', '7Y': '1d', 'ALL': '1d' })[item] : activeChartSource === 'pacifica' ? ({ '1W': '1h', '1M': '4h', '3M': '4h', '6M': '1d', '1Y': '1d', '3Y': '1d', '5Y': '1d', '7Y': '1d', 'ALL': '1d' })[item] : ({ '1W': '1h', '1M': '4h', '3M': '1d', '6M': '1d', '1Y': '1d', '3Y': '1w', '5Y': '1w', '7Y': '1w', 'ALL': '1M' })[item]); }}>{item}</button>)}</div>
          <div className="timeframes" aria-label="Candle interval">{(activeChartSource === 'phoenix' ? ['1m', '5m', '15m', '1h', '4h', '1d'] : activeChartSource === 'pacifica' ? ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'] : ['1m', '5m', '15m', '1h', '4h', '1d', '1w']).map((frame) => <button key={frame} type="button" className={!range && timeframe === frame ? 'timeframe active' : 'timeframe'} onClick={() => { setRange(null); setTimeframe(frame); }}>{frame}</button>)}</div>
        </div>
      </div>
      <div className="arrakis-chart-toolbar" role="toolbar" aria-label="Chart tools">
        <div className="arrakis-tool-group"><button type="button" className={tool === 'crosshair' ? 'active' : ''} onClick={() => chooseTool('crosshair')} title="Crosshair">Crosshair</button><button type="button" className={tool === 'ruler' ? 'active' : ''} onClick={() => chooseTool('ruler')} title="Measure price and percentage movement">Ruler</button><button type="button" className={tool === 'horizontal' ? 'active' : ''} onClick={() => chooseTool('horizontal')} title="Add horizontal price level">Horizontal line</button></div>
        <div className="arrakis-tool-group"><select aria-label="Chart type" value={chartType} onChange={(event) => setChartType(event.target.value)}><option value="candles">Candles</option><option value="line">Line</option><option value="area">Area</option></select><label className="arrakis-indicator-toggle"><input type="checkbox" checked={showEma} onChange={(event) => setShowEma(event.target.checked)} /> EMA 20</label><label className="arrakis-indicator-toggle"><input type="checkbox" checked={showSma} onChange={(event) => setShowSma(event.target.checked)} /> SMA 50</label><button type="button" onClick={() => chartRef.current?.timeScale().fitContent()}>Fit</button><button type="button" onClick={() => { chartRef.current?.timeScale().resetTimeScale(); chartRef.current?.priceScale('right').applyOptions({ autoScale: true }); }}>Reset</button><button type="button" onClick={() => { const node = containerRef.current?.parentElement; if (node?.requestFullscreen) node.requestFullscreen(); }}>Fullscreen</button><button type="button" onClick={() => { priceLinesRef.current.forEach((line) => candleRef.current?.removePriceLine(line)); priceLinesRef.current = []; setDrawings(0); setMeasurement(null); firstMeasureRef.current = null; chartRef.current?.timeScale().fitContent(); }}>Clear drawings</button></div>
      </div>
      <div className="chart-canvas" ref={containerRef} />
      {measurement && <div className="arrakis-measure-readout">{measurement.pending ? `Ruler start: ${money(measurement.startPrice, 4)} · select an end point` : `Move ${measurement.delta >= 0 ? '+' : ''}${money(measurement.delta, 4)} (${measurement.percent >= 0 ? '+' : ''}${money(measurement.percent, 2)}%) · ${money(measurement.startPrice, 4)} → ${money(measurement.endPrice, 4)} · approx. ${measurement.bars ?? '—'} bars`} <button type="button" onClick={() => { setMeasurement(null); firstMeasureRef.current = null }}>Dismiss</button></div>}
      <div className="chart-footnote"><span className="live-dot" />{chartStatus}<span className="muted"> · {drawings} horizontal level(s) · {activeChartSource === "phoenix" ? "Phoenix perpetual candles" : "Binance spot candles"} · {activeChartSource === "phoenix" ? "mark series where available" : "not a perpetual mark or execution price"}</span></div>
    </section>
  )
}

function StatCard({ label, value, detail, className = '' }) {
  return (
    <div className={`stat-card ${className}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-detail">{detail}</div>
    </div>
  )
}

function StyledDropdown({ label, value, options, onChange, ariaLabel, variant = 'default' }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const selectedOption = options.find((option) => option.value === value)

  useEffect(() => {
    if (!open) return

    function handlePointerDown(event) {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <div
      className={`custom-select custom-select--${variant}${open ? ' is-open' : ''}`}
      ref={rootRef}
    >
      <button
        ref={triggerRef}
        type="button"
        className="custom-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{selectedOption?.label ?? label}</span>
      </button>

      {open && (
        <div className="custom-select-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((option) => {
            const selected = option.value === value

            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                className={
                  selected
                    ? 'custom-select-option selected'
                    : 'custom-select-option'
                }
                onClick={() => {
                  onChange(option.value)
                  setOpen(false)
                  triggerRef.current?.focus()
                }}
              >
                <span>{option.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function RouteComparison() {
  const [payload, setPayload] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [spreadHistory, setSpreadHistory] = useState([])
  const [spreadSampleStatusView, setSpreadSampleStatusView] = useState(null)
  const [fillVenue, setFillVenue] = useState('hyperliquid')
  const [fillSide, setFillSide] = useState('buy')
  const [fillSize, setFillSize] = useState('10')
  const [fillFeeBps, setFillFeeBps] = useState('5')
  const [fillEstimate, setFillEstimate] = useState(null)
  const [fillEstimateLoading, setFillEstimateLoading] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function loadRouteComparison() {
      try {
        const response = await apiFetch(`${API_BASE}/api/routes?symbol=SOL`, {
          cache: 'no-store',
        })
        const result = await response.json().catch(() => null)

        if (!response.ok) {
          throw new Error(
            result?.detail || result?.error || `Route API returned ${response.status}`,
          )
        }

        if (cancelled) return
        setPayload(result)
        setSpreadSampleStatusView(toSpreadSampleStatusView(result?.spreadSampleStatus))
        setSpreadHistory(
          Array.isArray(result?.spreadHistory)
            ? result.spreadHistory
                .filter((point) =>
                  Number.isFinite(Number(point?.time)) &&
                  Number.isFinite(Number(point?.spreadPct)) &&
                  Number(point.spreadPct) >= 0,
                )
                .slice(-96)
            : [],
        )
        setError('')
        setLastUpdated(new Date())
      } catch (requestError) {
        if (cancelled) return
        setSpreadSampleStatusView(null)
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Unable to load route comparison.',
        )
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadRouteComparison()
    const timer = setInterval(loadRouteComparison, 15000)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let controller = null

    const requestedSize = fillSize.trim() === '' ? NaN : Number(fillSize)
    const assumedFeeBps = fillFeeBps.trim() === '' ? NaN : Number(fillFeeBps)

    if (
      !Number.isFinite(requestedSize) ||
      requestedSize <= 0 ||
      !Number.isFinite(assumedFeeBps) ||
      assumedFeeBps < 0
    ) {
      setFillEstimate(null)
      setFillEstimateLoading(false)
      return () => {
        cancelled = true
      }
    }

    setFillEstimate(null)
    setFillEstimateLoading(true)

    const timer = setTimeout(async () => {
      controller = new AbortController()

      try {
        const response = await apiFetch(`${API_BASE}/api/estimate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          signal: controller.signal,
          body: JSON.stringify({
            symbol: 'SOL',
            venue: fillVenue,
            side: fillSide,
            size: requestedSize,
            assumedFeeBps,
          }),
        })

        const result = await response.json().catch(() => null)
        if (!response.ok) {
          throw new Error(
            result?.detail || result?.error || `Estimate API returned ${response.status}`,
          )
        }

        if (!cancelled) {
          setFillEstimate(result?.estimate ?? { error: 'The API returned no estimate.' })
        }
      } catch (requestError) {
        if (cancelled || requestError?.name === 'AbortError') return
        setFillEstimate({
          error: requestError instanceof Error
            ? requestError.message
            : 'Unable to calculate the estimate on the backend.',
        })
      } finally {
        if (!cancelled) setFillEstimateLoading(false)
      }
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
      controller?.abort()
    }
  }, [fillVenue, fillSide, fillSize, fillFeeBps, lastUpdated])

  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : []
  const sources = Array.isArray(payload?.sources) ? payload.sources : []
  const warnings = Array.isArray(payload?.warnings) ? payload.warnings : []
const latestSpreadPoint = spreadHistory[spreadHistory.length - 1]
const previousSpreadPoint = spreadHistory[spreadHistory.length - 2]

const spreadTrend =
  !previousSpreadPoint
    ? 'Collecting history'
    : latestSpreadPoint.spreadPct > previousSpreadPoint.spreadPct
      ? 'Widening'
      : latestSpreadPoint.spreadPct < previousSpreadPoint.spreadPct
        ? 'Narrowing'
        : 'Stable'

const spreadValues = spreadHistory.map((point) => point.spreadPct)
const spreadMin = spreadValues.length ? Math.min(...spreadValues) : 0
const spreadMax = spreadValues.length ? Math.max(...spreadValues) : 0
const spreadRange = spreadMax - spreadMin || 1

const spreadPolyline = spreadHistory
  .map((point, index) => {
    const x = spreadHistory.length < 2
      ? 50
      : (index / (spreadHistory.length - 1)) * 100

    const y = 28 - ((point.spreadPct - spreadMin) / spreadRange) * 24

    return `${x},${y}`
  })
  .join(' ')

  const venueLabel = (venue) =>
    venue === 'hyperliquid' ? 'Hyperliquid' : venue === 'dydx' ? 'dYdX' : venue

  const formatNullable = (value, digits = 2) =>
    value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
      ? 'Unavailable'
      : money(Number(value), digits)

        const hyperliquidCandidate = candidates.find(
    (candidate) => candidate.venue === 'hyperliquid',
  )

  const dydxCandidate = candidates.find(
    (candidate) => candidate.venue === 'dydx',
  )

  const getValidPrice = (candidate) => {
    if (
      !candidate ||
      candidate.markPrice === null ||
      candidate.markPrice === undefined ||
      candidate.markPrice === ''
    ) {
      return null
    }

    const price = Number(candidate.markPrice)
    return Number.isFinite(price) && price > 0 ? price : null
  }

  const hyperliquidPrice = getValidPrice(hyperliquidCandidate)
  const dydxPrice = getValidPrice(dydxCandidate)

  const hasComparablePrices =
    hyperliquidPrice !== null && dydxPrice !== null

  const spreadAbs = hasComparablePrices
    ? Math.abs(hyperliquidPrice - dydxPrice)
    : null

  const averageMarkPrice = hasComparablePrices
    ? (hyperliquidPrice + dydxPrice) / 2
    : null

  const spreadPct =
    spreadAbs !== null && averageMarkPrice > 0
      ? (spreadAbs / averageMarkPrice) * 100
      : null

  const higherVenue =
    hasComparablePrices && hyperliquidPrice !== dydxPrice
      ? hyperliquidPrice > dydxPrice
        ? 'Hyperliquid'
        : 'dYdX'
      : null

  const lowerVenue =
    higherVenue === 'Hyperliquid'
      ? 'dYdX'
      : higherVenue === 'dYdX'
        ? 'Hyperliquid'
        : null

  const requestedFillSize = fillSize.trim() === '' ? NaN : Number(fillSize)
  const assumedFeeBps = fillFeeBps.trim() === '' ? NaN : Number(fillFeeBps)
  const fillSizeIsValid =
    fillSize.trim() !== '' &&
    Number.isFinite(requestedFillSize) &&
    requestedFillSize > 0
  const fillFeeIsValid =
    fillFeeBps.trim() !== '' &&
    Number.isFinite(assumedFeeBps) &&
    assumedFeeBps >= 0

  return (
    <section className="panel" style={{ padding: 20, marginTop: 18 }}>
      <div className="panel-heading" style={{ marginBottom: 16 }}>
        <div>
          <div className="eyebrow">ROUTE INTELLIGENCE</div>
          <h2>SOL venue comparison</h2>
          <p className="muted small">Reference market data · Refreshes every 15 seconds</p>
        </div>
        <span className="tag">
          {loading ? 'UPDATING' : error ? 'API ISSUE' : 'REFERENCE ONLY'}
        </span>
      </div>

      {loading && !payload && <p className="muted">Loading markets...</p>}

      {error && (
        <p className="muted small" style={{ marginBottom: 14 }}>
          Couldn't refresh market data: {error}
        </p>
      )}

      {hasComparablePrices && spreadAbs !== null && spreadPct !== null && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 16,
            padding: '14px 16px',
            marginBottom: 14,
            background: '#15171D',
            border: '1px solid #282B32',
            borderRadius: 10,
          }}
        >
          <div>
            <div className="eyebrow">MARK PRICE SPREAD</div>
            <div style={{ fontSize: 24, fontWeight: 650, marginTop: 5 }}>
              ${money(spreadAbs, 2)}
            </div>
            <div className="muted tiny">
              {money(spreadPct, 3)}% difference
            </div>
          </div>

          <div style={{ textAlign: 'right' }}>
            <div style={{ fontWeight: 600 }}>
              {higherVenue ? `${higherVenue} mark higher` : 'Marks aligned'}
            </div>
            <div className="muted tiny" style={{ marginTop: 5 }}>
              {lowerVenue ? `${lowerVenue} mark lower` : 'Same reference price'}
            </div>
          </div>
        </div>
      )}

{spreadSampleStatusView && (
  <div
    role="status"
    data-spread-status={spreadSampleStatusView.status}
    style={{
      padding: '10px 16px',
      marginBottom: 14,
      background: '#111318',
      border: '1px solid #282B32',
      borderRadius: 10,
      fontSize: 13,
    }}
  >
    <div className="eyebrow">SPREAD SAMPLING</div>
    <div style={{ fontWeight: 600, marginTop: 4 }}>{spreadSampleStatusView.headline}</div>
    {spreadSampleStatusView.legs.map((leg) => (
      <div key={leg.venue} style={{ color: '#9AA0AA', marginTop: 2 }}>
        {leg.venue}: {leg.message}
      </div>
    ))}
  </div>
)}

{spreadHistory.length > 0 && (
  <div
    style={{
      padding: '12px 16px',
      marginBottom: 14,
      background: '#111318',
      border: '1px solid #282B32',
      borderRadius: 10,
    }}
  >
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div>
        <div className="eyebrow">SPREAD HISTORY</div>
        <div style={{ fontWeight: 600, marginTop: 5 }}>
          {spreadTrend}
        </div>
      </div>

      <div style={{ textAlign: 'right' }}>
        <div style={{ fontSize: 18, fontWeight: 650 }}>
          {money(latestSpreadPoint.spreadPct, 3)}%
        </div>
        <div className="muted tiny">Reference spread</div>
      </div>
    </div>

    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      width="100%"
      height="44"
      role="img"
      aria-label="Recent reference spread history"
      style={{ display: 'block', marginTop: 8, overflow: 'visible' }}
    >
      <polyline
        points={spreadPolyline}
        fill="none"
        stroke="#14F195"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>

    <div className="muted tiny">
      Last {spreadHistory.length} updates · Approximately {Math.max(1, Math.round((spreadHistory.length * 15) / 60))} min · Loaded from backend history
    </div>
  </div>
)}
      {candidates.length > 0 ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          {candidates.map((candidate) => (
            <article
              key={`${candidate.venue}-${candidate.network}`}
              style={{
                background: '#111318',
                border: '1px solid #282B32',
                borderRadius: 10,
                padding: 16,
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  marginBottom: 18,
                }}
              >
                <div>
                  <div className="eyebrow">{venueLabel(candidate.venue)}</div>
                  <div className="muted tiny">{candidate.network || 'Unknown network'}</div>
                </div>
                <span className="tag">
                  {candidate.executable ? 'EXECUTABLE' : 'REFERENCE'}
                </span>
              </div>

              <div style={{ fontSize: 28, fontWeight: 650, lineHeight: 1.2 }}>
                {candidate.markPrice == null
                  ? '—'
                  : `$${money(
                      candidate.markPrice,
                      Number(candidate.markPrice) < 1 ? 5 : 2,
                    )}`}
              </div>
              <div className="muted tiny" style={{ marginTop: 5, marginBottom: 16 }}>
                {candidate.markPrice == null
                  ? `Mark unavailable: ${candidate.venue === 'dydx' ? 'dYdX exposes no confirmed mark price (oracle is shown separately, not as mark)' : 'venue returned no mark'}`
                  : 'Mark price (venue mark)'}
                {candidate.oraclePrice != null && (
                  <div style={{ marginTop: 3 }}>Oracle ${money(candidate.oraclePrice, Number(candidate.oraclePrice) < 1 ? 5 : 2)} · distinct from mark</div>
                )}
              </div>

              <div className="data-row">
                <span>Funding rate</span>
                <strong>
                  {candidate.fundingRate == null
                    ? '—'
                    : `${money(Number(candidate.fundingRate) * 100, 4)}%`}
                </strong>
              </div>
              <div className="data-row">
                <span>Open interest</span>
                <strong>{formatNullable(candidate.openInterest)}</strong>
              </div>
              <div className="data-row">
                <span>24h volume</span>
                <strong>{formatNullable(candidate.volume24h)}</strong>
              </div>
                            <div className="data-row">
                <span>Best bid / ask</span>
                <strong>
                  {candidate.bestBid == null || candidate.bestAsk == null
                    ? '—'
                    : `$${money(Number(candidate.bestBid), 2)} / $${money(Number(candidate.bestAsk), 2)}`}
                </strong>
              </div>

              <div className="data-row">
                <span>Bid–ask spread</span>
                <strong>
                  {candidate.orderbookSpreadBps == null
                    ? '—'
                    : `${money(Number(candidate.orderbookSpreadBps), 2)} bps`}
                </strong>
              </div>

              <div className="data-row">
                <span>Top-five bid depth</span>
                <strong>
                  {candidate.bidDepthUsdTop5 == null
                    ? '—'
                    : `$${money(Number(candidate.bidDepthUsdTop5), 0)}`}
                </strong>
              </div>

              <div className="data-row">
                <span>Top-five ask depth</span>
                <strong>
                  {candidate.askDepthUsdTop5 == null
                    ? '—'
                    : `$${money(Number(candidate.askDepthUsdTop5), 0)}`}
                </strong>
              </div>

              <div className="data-row">
                <span>Order book</span>
                <strong>
                  {candidate.orderbookStatus === 'available'
                    ? 'Available'
                    : 'Unavailable'}
                </strong>
              </div>
            </article>
          ))}
        </div>
      ) : (
        !loading && (
          <p className="muted small">
            {error ? 'Market data is currently unavailable.' : 'No SOL markets found.'}
          </p>
        )
      )}

      {candidates.length > 0 && (
        <section
          className="panel"
          style={{
            marginTop: 16,
            padding: 16,
            background: '#111318',
            border: '1px solid #282B32',
          }}
        >
          <div
            className="panel-heading"
            style={{ marginBottom: 14 }}
          >
            <div>
              <div className="eyebrow">PAPER FILL ESTIMATE</div>
              <h3 style={{ margin: '5px 0 0' }}>Estimate a market order</h3>
            </div>
            <span className="tag">NO ORDERS SENT</span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 12,
            }}
          >
            <div className="field-label">
              Venue
              <StyledDropdown
                label="Choose venue"
                value={fillVenue}
                onChange={setFillVenue}
                ariaLabel="Venue for fill estimate"
                options={[
                  { value: 'hyperliquid', label: 'Hyperliquid · Reference only' },
                  { value: 'dydx', label: 'dYdX · Mainnet' },
                ]}
              />
            </div>

            <div className="field-label">
              Side
              <StyledDropdown
                label="Choose side"
                value={fillSide}
                onChange={setFillSide}
                ariaLabel="Order side for fill estimate"
                options={[
                  { value: 'buy', label: 'Buy · consume asks' },
                  { value: 'sell', label: 'Sell · consume bids' },
                ]}
              />
            </div>

            <label className="field-label">
              Order size (SOL)
              <input
                type="number"
                min="0"
                step="any"
                value={fillSize}
                onChange={(event) => setFillSize(event.target.value)}
                aria-label="Order size in SOL"
                className="fill-number-input"
              />
            </label>

            <label className="field-label">
              Assumed taker fee (bps)
              <input
                type="number"
                min="0"
                step="0.1"
                value={fillFeeBps}
                onChange={(event) => setFillFeeBps(event.target.value)}
                aria-label="Assumed taker fee in basis points"
                className="fill-number-input"
              />
            </label>
          </div>

          {!fillSizeIsValid ? (
            <p className="muted small" style={{ marginTop: 14 }}>
              Enter a positive order size to estimate the visible fill.
            </p>
          ) : !fillFeeIsValid ? (
            <p className="muted small" style={{ marginTop: 14 }}>
              Enter a non-negative assumed taker fee in basis points.
            </p>
          ) : fillEstimateLoading || !fillEstimate ? (
            <p className="muted small" style={{ marginTop: 14 }}>
              Fetching a fresh order-book snapshot and calculating on the backend…
            </p>
          ) : fillEstimate?.error ? (
            <p className="muted small" style={{ marginTop: 14 }}>
              {fillEstimate.error}
            </p>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
                  gap: 10,
                  marginTop: 16,
                }}
              >
                <div className="stat-card">
                  <div className="stat-label">Average fill price</div>
                  <div className="stat-value">
                    {fillEstimate.averageFillPrice == null
                      ? '—'
                      : `$${money(fillEstimate.averageFillPrice, 4)}`}
                  </div>
                  <div className="stat-detail">
                    {fillEstimate.priceBasis === 'executable_book'
                      ? 'Executable order-book price (not mark or spot)'
                      : 'Filled amount only'}
                  </div>
                </div>

                <div className="stat-card">
                  <div className="stat-label">Filled notional</div>
                  <div className="stat-value">
                    ${money(fillEstimate.filledNotional, 2)}
                  </div>
                  <div className="stat-detail">
                    Before fees
                  </div>
                </div>

                <div className="stat-card">
                  <div className="stat-label">Estimated taker fee</div>
                  <div className="stat-value">
                    ${money(fillEstimate.estimatedFee, 2)}
                  </div>
                  <div className="stat-detail">
                    {money(fillEstimate.assumedFeeBps, 2)} bps assumed
                  </div>
                </div>

                <div className="stat-card">
                  <div className="stat-label">
                    {fillSide === 'buy' ? 'Total estimated outlay' : 'Net estimated proceeds'}
                  </div>
                  <div className="stat-value">
                    ${money(fillEstimate.totalCashflow, 2)}
                  </div>
                  <div className="stat-detail">
                    Filled amount, including assumed fee
                  </div>
                </div>

                <div className="stat-card">
                  <div className="stat-label">Slippage vs best price</div>
                  <div className="stat-value">
                    {fillEstimate.slippageBps == null
                      ? '—'
                      : `${money(fillEstimate.slippageBps, 2)} bps`}
                  </div>
                  <div className="stat-detail">
                    Visible levels only
                  </div>
                </div>

                <div className="stat-card">
                  <div className="stat-label">Visible depth</div>
                  <div className="stat-value">
                    {money(fillEstimate.visibleSize, 4)} SOL
                  </div>
                  <div className="stat-detail">
                    Top five levels
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: 10,
                  marginTop: 14,
                  padding: '10px 12px',
                  background: '#15171D',
                  borderRadius: 8,
                }}
              >
                <span className="muted small">
                  Requested {money(fillEstimate.requestedSize, 4)} SOL ·
                  Filled {money(fillEstimate.filledSize, 4)} SOL
                </span>
                <strong
                  style={{
                    fontSize: 12,
                    color: fillEstimate.fullyFilled ? '#14F195' : '#D4A54A',
                  }}
                >
                  {fillEstimate.fullyFilled
                    ? `FULLY COVERED · ${fillEstimate.levelsUsed} level${fillEstimate.levelsUsed === 1 ? '' : 's'}`
                    : `PARTIAL DEPTH · ${money(fillEstimate.unfilledSize, 4)} SOL unfilled`}
                </strong>
              </div>
            </>
          )}

          <p className="muted tiny" style={{ margin: '12px 0 0', lineHeight: 1.6 }}>
            Indicative simulation using the current top-five order-book levels. The fee rate is an editable assumption,
            not a verified venue/account rate. Latency, changing liquidity and depth beyond those levels are excluded.
            Venue values are reference-only; no order is submitted.
          </p>
        </section>
      )}

      {payload && (
        <>
          <div
            className="muted tiny"
            style={{
              marginTop: 16,
              paddingTop: 12,
              borderTop: '1px solid #282B32',
              lineHeight: 1.7,
            }}
          >
            Reference prices only. Bid/ask, depth, fees and slippage are unverified. No orders are submitted.
          </div>

          <div className="muted tiny" style={{ marginTop: 8 }}>
            {sources.map((source) => `${venueLabel(source.venue)}: ${source.status}`).join(' · ')}
            {lastUpdated ? ` · Updated ${lastUpdated.toLocaleTimeString()}` : ''}
          </div>

          {warnings.length > 0 && (
            <div style={{ marginTop: 8 }}>
              {warnings.map((warning, index) => (
                <p className="muted tiny" key={`${warning}-${index}`}>
                  {warning}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function Overview({ account, prices, onNavigate, valuation = null }) {
  const solChange = prices.SOL?.change24h
  const positions = account.positions || []
  const unrealized = valuation?.status === 'complete' ? valuation.unrealizedPnl : null
  const margin = availableMargin(account)

  return (
    <div className="page-stack sandbox-page">
      <section className="welcome-row">
        <div><div className="eyebrow">ARRAKIS SIMULATION ENVIRONMENT</div><h1>Overview<span className="accent-period">.</span></h1><p className="muted">The same workspace. Test assets. Risk-free sandbox settlement.</p></div>
        <button type="button" className="button button-primary trade-cta" onClick={() => onNavigate('trade')}>Open Trade <span aria-hidden="true">↗</span></button>
      </section>

      <section className="stats-grid">
        <StatCard label="TEST ACCOUNT EQUITY" value={valuation?.status === 'complete' ? usd(valuation.equity) : 'Incomplete valuation'} detail={valuation?.status === 'complete' ? 'Server valuation · venue marks · spot reference for non-USDC balances' : (valuation?.incompleteReasons?.[0] ?? 'Server valuation unavailable')} />
        <StatCard label="AVAILABLE MARGIN" value={usd(Math.max(0, margin))} detail={`${usd(usedMargin(account))} used across open positions`} />
        <StatCard label="OPEN POSITIONS" value={String(positions.length)} detail={`${account.orders.filter((order) => order.status === 'OPEN').length} pending limit orders`} />
        <StatCard label="SOL 24H CHANGE" value={solChange == null ? '—' : `${Number(solChange) >= 0 ? '+' : ''}${money(solChange, 2)}%`} detail="Public spot reference" className={solChange == null ? '' : Number(solChange) >= 0 ? 'stat-positive' : 'stat-negative'} />
      </section>

      <section className="panel sandbox-orders-panel">
        <div className="sandbox-section-heading"><div><div className="eyebrow">AVAILABLE MARKETS</div><h2>Choose your market</h2></div><span className="sandbox-muted-pill">Live price references</span></div>
        <div className="sandbox-home-markets">
          {Object.keys(MARKET_ASSETS).map((asset) => <button type="button" className="sandbox-home-market" key={asset} onClick={() => onNavigate('trade')}><TokenIcon asset={asset} size={36} /><span className="sandbox-market-tab-copy"><strong>{asset}-PERP</strong><span>{MARKET_ASSETS[asset].name} perpetual</span></span><span className="sandbox-market-tab-price">{prices[asset]?.price ? usd(prices[asset].price) : '—'}<small className={Number(prices[asset]?.change24h) >= 0 ? 'positive' : 'negative'}>{prices[asset] ? `${Number(prices[asset].change24h) >= 0 ? '+' : ''}${money(prices[asset].change24h, 2)}%` : 'Loading'}</small></span><span className="quick-arrow" aria-hidden="true">↗</span></button>)}
        </div>
      </section>

      <section className="panel sandbox-orders-panel">
        <div className="sandbox-section-heading"><div><div className="eyebrow">ACCOUNT SNAPSHOT</div><h2>Test balances</h2></div><button type="button" className="button button-secondary" onClick={() => onNavigate('portfolio')}>Open Portfolio</button></div>
        <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Asset</th><th>Available test balance</th><th>Reference price</th><th>Approx. value</th></tr></thead><tbody>{['USDC', 'BTC', 'ETH', 'SOL', 'BNB'].map((asset) => <tr key={asset}><td><span className="sandbox-asset-cell"><TokenIcon asset={asset} size={24} /><strong>{asset}</strong></span></td><td>{tokenAmount(account.balances[asset] || 0)}</td><td>{usd(prices[asset]?.price ?? (asset === 'USDC' ? 1 : 0))}</td><td>{usd(Number(account.balances[asset] || 0) * Number(prices[asset]?.price ?? (asset === 'USDC' ? 1 : 0)))}</td></tr>)}</tbody></table></div>
        {positions.length > 0 && <p className="sandbox-footnote">Unrealized position PnL: {unrealized == null ? <strong>Incomplete valuation</strong> : <strong className={unrealized >= 0 ? 'positive' : 'negative'}>{unrealized >= 0 ? '+' : ''}{usd(unrealized)}</strong>}. Open positions are managed under Portfolio or Trade.</p>}
      </section>

      <section className="panel quick-actions">
        <div><div className="eyebrow">EXPLORE ARRAKIS</div><h2>One workspace, all the way through.</h2></div>
        <div className="quick-action-list">
          {[
            ['trade', 'Trade', 'Open and manage test perpetual positions'],
            ['swap', 'Swap', 'Convert test tokens into USDC collateral'],
            ['portfolio', 'Portfolio', 'Balances, margin, positions and history'],
            ['intelligence', 'Intelligence', 'Market reference and risk context'],
          ].map(([page, title, description]) => <button key={page} className="quick-action" type="button" onClick={() => onNavigate(page)}><span className="quick-action-copy"><strong>{title}</strong><span className="muted tiny">{description}</span></span><span className="quick-arrow" aria-hidden="true">↗</span></button>)}
        </div>
      </section>
    </div>
  )
}

const MARKET_ASSETS = {
  BTC: { symbol: 'BTC', name: 'Bitcoin', pair: 'BTC/USDC', binanceSymbol: 'BTCUSDT' },
  ETH: { symbol: 'ETH', name: 'Ethereum', pair: 'ETH/USDC', binanceSymbol: 'ETHUSDT' },
  SOL: { symbol: 'SOL', name: 'Solana', pair: 'SOL/USDC', binanceSymbol: 'SOLUSDT' },
  BNB: { symbol: 'BNB', name: 'BNB', pair: 'BNB/USDC', binanceSymbol: 'BNBUSDT' },
}

const SANDBOX_STORAGE_KEY = 'arrakis-integrated-testnet-v2' // Keep the storage key stable so existing local sandbox history is preserved.
const SANDBOX_FEE_RATE = 0.0005
const INITIAL_TEST_BALANCES = { USDC: 10000, BTC: 0, ETH: 0.25, SOL: 5, BNB: 0.5 }
const EMPTY_ACCOUNT = () => ({
  balances: { ...INITIAL_TEST_BALANCES },
  positions: [],
  orders: [],
  fills: [],
})

function useReferencePrices() {
  const [prices, setPrices] = useState({
    USDC: { price: 1, change24h: 0, bid: 1, ask: 1 },
  })
  const [status, setStatus] = useState('Connecting to reference markets…')
  const [lastUpdated, setLastUpdated] = useState(null)

  useEffect(() => {
    let cancelled = false
    async function loadPrices() {
      try {
        const payload = await fetchReference('/prices')
        if (cancelled) return
        const entries = (Array.isArray(payload.prices) ? payload.prices : [])
          .filter((item) => MARKET_ASSETS[item.asset] && Number.isFinite(Number(item.price)) && Number(item.price) > 0)
          .map((item) => [item.asset, {
            price: Number(item.price),
            change24h: Number.isFinite(Number(item.change24h)) ? Number(item.change24h) : 0,
            bid: Number.isFinite(Number(item.bid)) ? Number(item.bid) : Number(item.price),
            ask: Number.isFinite(Number(item.ask)) ? Number(item.ask) : Number(item.price),
          }])
        if (!entries.length) throw new Error('No reference markets returned a valid price')
        setPrices((previous) => ({ ...previous, USDC: { price: 1, change24h: 0, bid: 1, ask: 1 }, ...Object.fromEntries(entries) }))
        const label = referenceLabel(payload.metadata)
        setStatus(entries.length === Object.keys(MARKET_ASSETS).length ? label : `Partial reference data · ${label}`)
        setLastUpdated(payload.metadata?.receivedAt || new Date().toISOString())
      } catch (error) {
        if (!cancelled) setStatus('Reference prices unavailable · retrying')
        console.warn('ARRAKIS sandbox price refresh failed:', error)
      }
    }
    loadPrices()
    const timer = setInterval(loadPrices, 15000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [])

  return { prices, status, lastUpdated }
}

// Server-owned account state. The browser keeps this in memory only and never
// writes it to localStorage. Status is 'loading' until a server snapshot arrives,
// then 'confirmed'; a failed refresh after that moves it to 'stale', and a failed
// first load is 'unavailable'. Local fallback balances are never shown as confirmed.
function useSandboxAccount() {
const [state, setState] = useState({ account: EMPTY_ACCOUNT(), valuation: null, status: 'loading', fetchedAt: null, error: '' })
  const requestSequenceRef = useRef(0)
  const appliedSequenceRef = useRef(0)

  // setAccount(object): a server snapshot returned by a mutation (confirmed).
  // setAccount(fn): in-memory account update; status is unchanged.
  const setAccount = useCallback((next) => {
    if (typeof next === 'function') {
      setState((previous) => {
        const account = next(previous.account)
       return account === previous.account ? previous : { ...previous, account, valuation: null }
      })
      return
    }
    if (!next || typeof next !== 'object') return
    const sequence = ++requestSequenceRef.current
    if (sequence < appliedSequenceRef.current) return
    appliedSequenceRef.current = sequence
   setState({ account: next, valuation: null, status: 'confirmed', fetchedAt: new Date().toISOString(), error: '' })
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!localStorage.getItem(TESTER_TOKEN_KEY)) return undefined
    const refreshAccount = async () => {
      // Sequence assigned at issue time: a slower, older response cannot overwrite a newer snapshot.
      const issued = ++requestSequenceRef.current
      try {
        const response = await apiFetch(`${API_BASE}/api/tester/account`)
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(payload.error || 'Could not load the server sandbox account.')
        if (cancelled || !payload.account) return
        if (issued < appliedSequenceRef.current) return
        appliedSequenceRef.current = issued
        setState({ account: payload.account, valuation: payload.valuation ?? null, status: 'confirmed', fetchedAt: new Date().toISOString(), error: '' })
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : 'Server account unavailable.'
        setState((previous) => ({ ...previous, status: previous.fetchedAt ? 'stale' : 'unavailable', error: message }))
      }
    }
    refreshAccount()
    const timer = window.setInterval(refreshAccount, 15000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  return [state.account, setAccount, { status: state.status, fetchedAt: state.fetchedAt, error: state.error, valuation: state.valuation ?? null }]
}

const usd = (value) => `$${money(value, 2)}`
const tokenAmount = (value) => money(value, Math.abs(Number(value)) < 1 ? 6 : 4)
const nowIso = () => new Date().toISOString()
const shortTime = (value) => value ? new Date(value).toLocaleString() : '—'
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

function usedMargin(account) {
  return account.positions.reduce((total, position) => total + Number(position.margin || 0), 0)
}

function orderReservedMargin(account) {
  return account.orders.reduce((total, order) => {
    if (order.status !== 'OPEN') return total
    return total + Number(order.reservedMargin || 0) + Number(order.reservedFee || 0)
  }, 0)
}

// This sandbox uses isolated margin: position margin and limit-order reservations
// are removed from free USDC and displayed separately as locked funds.
function availableMargin(account) {
  return Number(account.balances.USDC || 0)
}

function makePosition({ id, asset, side, quantity, entryPrice, leverage, takeProfit, stopLoss, margin, createdAt }) {
  return { id, asset, pair: `${asset}-PERP`, side, quantity, entryPrice, leverage, takeProfit: Number(takeProfit) || null, stopLoss: Number(stopLoss) || null, margin, createdAt }
}

function AccountBalanceStrip({ account, prices, onClaimFunds, confirmed = true, valuation = null }) {
  const hide = (value) => (confirmed ? value : '—')
  // Authoritative equity is the server valuation only. The browser never
  // substitutes its spot-derived estimate; an incomplete valuation is said so.
  const equityText = !confirmed
    ? '—'
    : valuation?.status === 'complete'
      ? usd(valuation.equity)
      : 'Incomplete valuation'
  const equityDetail = valuation?.status === 'complete'
    ? 'Server valuation · marks from venue data · spot reference for non-USDC balances'
    : valuation?.incompleteReasons?.length
      ? valuation.incompleteReasons[0]
      : 'Server valuation unavailable'
  return (
    <>
      <div className="sandbox-account-strip">
        <div className="sandbox-equity">
          <span className="sandbox-label">SANDBOX EQUITY · SERVER ACCOUNT</span>
          <strong>{equityText}</strong>
          <span className="muted tiny" title={equityDetail}>{equityDetail}</span>
        </div>
        <div className="sandbox-balance-items">
          {['USDC', 'BTC', 'ETH', 'SOL', 'BNB'].map((asset) => (
            <div className="sandbox-balance-item" key={asset}>
              <span className="sandbox-balance-asset"><TokenIcon asset={asset} size={22} />{asset}</span>
              <strong>{hide(tokenAmount(account.balances[asset] || 0))}</strong>
            </div>
          ))}
        </div>
        <button type="button" className="sandbox-faucet-button" onClick={onClaimFunds}>
          + Get test funds
        </button>
      </div>
    </>
  )
}

function OrderBookPanel({ asset }) {
  const [book, setBook] = useState({ bids: [], asks: [] })
  const [status, setStatus] = useState('Loading order book…')

  useEffect(() => {
    let cancelled = false
    async function loadBook() {
      try {
        const payload = await fetchReference(`/orderbook?asset=${encodeURIComponent(asset)}&limit=5`)
        if (cancelled) return
        const result = payload.orderbook || {}
        setBook({ bids: result.bids || [], asks: result.asks || [] })
        setStatus(referenceLabel(payload.metadata))
      } catch {
        if (!cancelled) setStatus('Order book unavailable')
      }
    }
    loadBook()
    const timer = setInterval(loadBook, 10000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [asset])

  const asks = [...book.asks].reverse()
  const bids = book.bids
  const bestAsk = book.asks?.[0] ? Number(book.asks[0][0]) : null
  const bestBid = book.bids?.[0] ? Number(book.bids[0][0]) : null
  const spread = bestAsk && bestBid ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10000 : null

  return (
    <section className="panel sandbox-orderbook">
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">MARKET DEPTH</div><h3>Order book</h3></div>
        <span className="sandbox-muted-pill">{status}</span>
      </div>
      <div className="sandbox-book-header"><span>Price (USDC)</span><span>Size</span><span>Total</span></div>
      <div className="sandbox-book-levels sandbox-asks">
        {asks.map((row, index) => <div className="sandbox-book-row" key={`a-${index}`}><span>{money(Number(row[0]), 2)}</span><span>{tokenAmount(Number(row[1]))}</span><span>{usd(Number(row[0]) * Number(row[1]))}</span></div>)}
        {!asks.length && <div className="sandbox-empty-line">No ask levels available</div>}
      </div>
      <div className="sandbox-book-mid">
        <strong>{bestAsk != null ? money(bestAsk, 2) : '—'}</strong>
        <span>Spread {spread != null ? `${money(spread, 2)} bps` : '—'}</span>
      </div>
      <div className="sandbox-book-levels sandbox-bids">
        {bids.map((row, index) => <div className="sandbox-book-row" key={`b-${index}`}><span>{money(Number(row[0]), 2)}</span><span>{tokenAmount(Number(row[1]))}</span><span>{usd(Number(row[0]) * Number(row[1]))}</span></div>)}
        {!bids.length && <div className="sandbox-empty-line">No bid levels available</div>}
      </div>
      <p className="sandbox-footnote">Real market reference only. Orders submitted here fill inside the ARRAKIS sandbox, not on Binance.</p>
    </section>
  )
}

function SolanaMarketExplorer() {
  const [markets, setMarkets] = useState([]);
  const [venues, setVenues] = useState({});
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("Loading Solana perpetual markets…");
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await apiFetch(`${API_BASE}/api/solana/markets`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Solana market discovery failed.");
        if (cancelled) return;
        setMarkets(Array.isArray(payload.markets) ? payload.markets : []);
        setVenues(payload.venues || {});
        setStatus(payload.partial ? "Partial venue availability · data is not substituted" : `${Object.values(payload.venues || {}).filter((value) => value === "available").length} Solana venues responding`);
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : "Solana market discovery unavailable.");
      }
    }
    load();
    const timer = setInterval(load, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  const visible = markets.filter((market) => `${market.asset} ${market.symbol} ${market.venue}`.toLowerCase().includes(search.trim().toLowerCase()));
  const venueNames = { "jupiter-perps": "Jupiter", phoenix: "Phoenix", velocity: "Velocity", pacifica: "Pacifica" };
  const priceNames = { reference: "Reference", mark: "Mark", oracle: "Oracle" };
  return (
    <section className="panel sandbox-orders-panel" style={{ marginBottom: 18 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">CROSS-VENUE DISCOVERY · SOLANA MAINNET</div><h2>Perpetual markets</h2></div>
        <span className="sandbox-muted-pill">{status}</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "10px 0 14px" }}>
        {Object.entries(venues).map(([venue, state]) => <span key={venue} className="sandbox-muted-pill">{venueNames[venue] || venue} · {state}</span>)}
      </div>
      <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search BTC, ETH, SOL or venue…" aria-label="Search Solana perpetual markets" style={{ width: "100%", maxWidth: 420, marginBottom: 12 }} />
      {visible.length ? (
        <div className="sandbox-table-wrap">
          <table className="sandbox-table"><thead><tr><th>Market</th><th>Venue</th><th>Price</th><th>Funding</th><th>Max leverage</th><th>Borrow</th><th>Spread</th><th>Fee</th><th>Open interest</th><th>24h volume</th><th>Execution</th></tr></thead>
            <tbody>{visible.map((market) => <tr key={`${market.venue}-${market.symbol}`}>
              <td><strong>{market.asset}-PERP</strong></td>
              <td>{venueNames[market.venue] || market.venue}</td>
              <td>{market.referencePrice == null ? "—" : usd(market.referencePrice)} <span className="muted tiny">{priceNames[market.priceBasis] || market.priceBasis}</span></td>
              <td>{market.fundingRate == null ? "—" : `${money(Number(market.fundingRate) * 100, 4)}%`}</td>
              <td>{market.maxLeverage == null ? "—" : `${market.maxLeverage}x`}</td>
              <td>{market.longBorrowRatePercent == null && market.shortBorrowRatePercent == null ? "—" : `L ${market.longBorrowRatePercent == null ? "—" : Number(market.longBorrowRatePercent).toFixed(4) + "%"} / S ${market.shortBorrowRatePercent == null ? "—" : Number(market.shortBorrowRatePercent).toFixed(4) + "%"}`}</td>
              <td>{market.spreadBps == null ? "—" : `${money(market.spreadBps, 2)} bps`}</td>
              <td>{market.takerFeePercent != null ? `Taker ${money(market.takerFeePercent, 4)}%` : market.openFeePercent != null ? `Open ${money(market.openFeePercent, 4)}%` : "—"}</td>
              <td>{market.openInterest == null ? "—" : money(market.openInterest, 2)}</td>
              <td>{market.volume24h == null ? "—" : usd(market.volume24h)}</td>
              <td><span className="sandbox-muted-pill">{market.venue === "jupiter-perps" ? "Market · wallet sign" : market.venue === "phoenix" ? "Limit · wallet sign" : market.venue === "pacifica" ? "Market · Limit · Stop" : "Read-only"}</span></td>
            </tr>)}</tbody>
          </table>
        </div>
      ) : <p className="muted small">{markets.length ? "No markets match that search." : status}</p>}
      <div className="sandbox-stats-grid" style={{ marginTop: 14 }}>
        <div><span className="muted tiny">Jupiter Perps</span><strong>Market orders · TP/SL · close</strong></div>
        <div><span className="muted tiny">Phoenix</span><strong>Limit · post-only · TP/SL</strong></div>
        <div><span className="muted tiny">Velocity</span><strong>Live DLOB · trades · candles</strong></div>
        <div><span className="muted tiny">Pacifica</span><strong>Market · Limit · Stop · cancel · TP/SL</strong></div>
      </div>
      <p className="sandbox-footnote">Venue price bases stay distinct: Jupiter reference, Phoenix mark, Velocity oracle, Pacifica mark. Trailing-stop and TWAP order entry are not exposed as executable controls yet. Pacifica order actions require an explicit wallet message signature.</p>
    </section>
  );
}

function PhoenixRegisterControl({ solanaWallet, onSubmitted = () => {} }) {
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const walletAddress = solanaWallet?.address || "";
  const signingFeature = solanaWallet?.wallet?.features?.["solana:signAndSendTransaction"];
  const canSign = Boolean(walletAddress && solanaWallet?.account && signingFeature?.signAndSendTransaction);

  async function buildRegistration() {
    if (!walletAddress) return;
    setBusy(true);
    setStatus("Preparing Phoenix trader registration…");
    try {
      const response = await apiFetch(`${API_BASE}/api/solana/phoenix/register-trader`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Phoenix registration could not be prepared.");
      setPreview(payload);
      setStatus("Registration transaction ready · no funds moved.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not prepare Phoenix registration.");
    } finally {
      setBusy(false);
    }
  }

  async function signAndRegister() {
    if (!preview?.serializedTxBase64 || !canSign) return;
    setBusy(true);
    setStatus("Waiting for wallet approval…");
    try {
      const binary = atob(preview.serializedTxBase64);
      const transaction = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const outputs = await signingFeature.signAndSendTransaction({
        account: solanaWallet.account,
        chain: "solana:mainnet",
        transaction,
        options: { commitment: "confirmed" },
      });
      const result = Array.isArray(outputs) ? outputs[0] : outputs;
      const rawSignature = result?.signature;
      const signature = typeof rawSignature === "string" ? rawSignature : rawSignature ? encodeSolanaBase58(rawSignature) : "";
      if (!signature) throw new Error("The wallet did not return a registration signature.");
      setPreview(null);
      setStatus(`Phoenix registration submitted · ${signature}`);
      onSubmitted(signature);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The wallet did not submit registration.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ padding: 14, marginTop: 12 }}>
      <strong>Phoenix trader account required</strong>
      <p className="muted small">Phoenix registration is separate from wallet connection. It creates the trader account and may require SOL for rent and network fees.</p>
      {!preview ? <button type="button" className="button button-secondary" disabled={!canSign || busy} onClick={buildRegistration}>{busy ? "Preparing…" : "Prepare Phoenix registration"}</button> : (
        <>
          <p className="muted small">Trader account: {preview.traderPda || "—"} · {preview.instructionCount} instructions · {preview.transactionSizeBytes} bytes</p>
          <button type="button" className="button button-primary" disabled={!canSign || busy} onClick={signAndRegister}>{busy ? "Waiting…" : "Sign & register in wallet"}</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
        </>
      )}
      <p className="sandbox-footnote" role="status" aria-live="polite">{status}</p>
    </div>
  );
}

function PhoenixTraderPanel({ solanaWallet, refreshNonce = 0, onRefresh = () => {} }) {
  const walletAddress = solanaWallet?.address || "";
  const [state, setState] = useState(null);
  const [trades, setTrades] = useState([]);
  const [tradesStatus, setTradesStatus] = useState("Connect a wallet to load Phoenix fills.");
  const [status, setStatus] = useState("Connect a Solana wallet to load Phoenix account state.");
  useEffect(() => {
    let cancelled = false;
    let loading = false;
    if (!walletAddress) {
      setState(null);
      setStatus("Connect a Solana wallet to load Phoenix account state.");
      return undefined;
    }
    async function load() {
      try {
        const query = new URLSearchParams({ walletAddress, traderPdaIndex: "0" });
        const response = await apiFetch(`${API_BASE}/api/solana/phoenix/trader-state?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Phoenix account request failed.");
        if (cancelled) return;
        setState(payload);
        setStatus(payload.hasTraderAccount ? "Phoenix trader account found" : "No Phoenix trader account at PDA index 0");
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : "Phoenix account state unavailable.");
      }
    }
    load();
    const timer = setInterval(load, 10000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [walletAddress, refreshNonce]);

  useEffect(() => {
    let cancelled = false;
    if (!walletAddress) {
      setTrades([]);
      setTradesStatus("Connect a wallet to load Phoenix fills.");
      return undefined;
    }
    async function loadTrades() {
      try {
        const query = new URLSearchParams({ walletAddress, traderPdaIndex: "0", limit: "50" });
        const response = await apiFetch(`${API_BASE}/api/solana/phoenix/trades?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Phoenix trade history request failed.");
        if (cancelled) return;
        setTrades(Array.isArray(payload.data) ? payload.data : []);
        setTradesStatus(`${payload.count ?? 0} recent fills`);
      } catch (error) {
        if (!cancelled) setTradesStatus(error instanceof Error ? error.message : "Phoenix fills unavailable.");
      }
    }
    loadTrades();
    const timer = setInterval(loadTrades, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [walletAddress]);

  const subaccounts = Array.isArray(state?.subaccounts) ? state.subaccounts : [];
  const positions = subaccounts.flatMap((account) => (account.positions || []).map((position) => ({ ...position, subaccountIndex: account.subaccountIndex })))
    .filter((position) => Number(position.basePositionLots) !== 0);
  const orders = subaccounts.flatMap((account) => (account.orders || []).map((order) => ({ ...order, subaccountIndex: account.subaccountIndex })))
    .filter((order) => !["filled", "cancelled", "canceled", "closed", "expired", "rejected"].includes(String(order.status).toLowerCase()) && Number(order.sizeRemainingLots) > 0);
  const margin = subaccounts.find((account) => account.subaccountIndex === 0)?.margin || subaccounts[0]?.margin || null;
  const collaterals = subaccounts.flatMap((account) => (account.spotCollaterals || []).map((collateral) => ({ ...collateral, subaccountIndex: account.subaccountIndex })));

  return (
    <section style={{ marginTop: 18 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">CONNECTED WALLET · PHOENIX</div><h3>Account, positions & open orders</h3></div>
        <span className="sandbox-muted-pill">{status}</span>
      </div>
      {state?.hasTraderAccount ? (
        <>
          {collaterals.length > 0 && <div style={{ margin: "12px 0" }}>
            <div className="sandbox-section-heading"><div><div className="eyebrow">SPOT COLLATERAL</div><h4>Available collateral balances</h4></div></div>
            <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Asset</th><th>Balance</th><th>Maximum counted</th><th>Subaccount</th></tr></thead>
              <tbody>{collaterals.map((collateral, index) => <tr key={`${collateral.subaccountIndex}-${collateral.symbol}-${index}`}>
                <td>{collateral.symbol}</td><td>{money(Number(collateral.balance) / (10 ** (collateral.decimals || 0)), collateral.decimals || 4)}</td>
                <td>{collateral.maxBalance == null ? "—" : money(Number(collateral.maxBalance) / (10 ** (collateral.decimals || 0)), collateral.decimals || 4)}</td><td>{collateral.subaccountIndex ?? 0}</td>
              </tr>)}</tbody></table></div>
          </div>}
          {margin ? <div className="sandbox-stats-grid" style={{ margin: "12px 0" }}>
            <div><span className="muted tiny">Effective collateral</span><strong>{margin.effectiveCollateral == null ? "—" : usd(Number(margin.effectiveCollateral))}</strong></div>
            <div><span className="muted tiny">Portfolio value</span><strong>{margin.portfolioValue == null ? "—" : usd(Number(margin.portfolioValue))}</strong></div>
            <div><span className="muted tiny">Unrealized PnL</span><strong className={Number(margin.unrealizedPnl) >= 0 ? "positive" : "negative"}>{margin.unrealizedPnl == null ? "—" : usd(Number(margin.unrealizedPnl))}</strong></div>
            <div><span className="muted tiny">Maintenance margin</span><strong>{margin.maintenanceMargin == null ? "—" : usd(Number(margin.maintenanceMargin))}</strong></div>
            <div><span className="muted tiny">Risk state</span><strong>{margin.riskState || "—"}</strong></div>
            <div><span className="muted tiny">Risk tier</span><strong>{margin.riskTier || "—"}</strong></div>
            <div><span className="muted tiny">Trader state</span><strong>{state.capabilities?.state || "—"}</strong></div>
            <div><span className="muted tiny">Limit-order capability</span><strong>{state.capabilities?.placeLimitOrder?.immediate ? "Ready" : state.capabilities?.placeLimitOrder?.viaColdActivation ? "Cold activation" : "Unavailable"}</strong></div>
          </div> : <p className="muted small">Phoenix account exists, but margin calculations are currently unavailable.</p>}
          <div className="sandbox-section-heading"><div><div className="eyebrow">LIVE POSITIONS</div><h4>{positions.length} open position(s)</h4></div></div>
          {positions.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Base lots</th><th>Entry</th><th>Funding</th><th>TP / SL</th><th>Liquidation</th><th>Subaccount</th></tr></thead>
            <tbody>{positions.map((position) => <tr key={`${position.subaccountIndex}-${position.symbol}`}>
              <td>{position.symbol}</td><td className={Number(position.basePositionLots) > 0 ? "positive" : "negative"}>{Number(position.basePositionLots) > 0 ? "LONG" : "SHORT"}</td>
              <td>{position.basePositionLots}</td><td>{position.entryPriceUsd == null ? "—" : usd(Number(position.entryPriceUsd))}</td>
              <td>{position.unsettledFundingQuoteLots ?? "—"}</td><td>{(position.takeProfitTriggers?.length || 0) + (position.stopLossTriggers?.length || 0) + (position.conditionalTakeProfitTriggers?.length || 0) + (position.conditionalStopLossTriggers?.length || 0)}</td><td>{position.risk?.liquidationPrice == null || Number(position.risk.liquidationPrice) <= 0 ? "—" : usd(Number(position.risk.liquidationPrice))}</td><td>{position.subaccountIndex ?? 0}</td>
            </tr>)}</tbody></table></div> : <p className="muted small">No open Phoenix positions.</p>}
          <div className="sandbox-section-heading" style={{ marginTop: 14 }}><div><div className="eyebrow">ACTIVE ORDERS</div><h4>{orders.length} open order(s)</h4></div></div>
          {orders.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Type</th><th>Limit price</th><th>Remaining lots</th><th>Reduce only</th></tr></thead>
            <tbody>{orders.map((order) => <tr key={`${order.subaccountIndex}-${order.symbol}-${order.orderSequenceNumber}`}>
              <td>{order.symbol}</td><td>{order.side === "bid" ? "BUY" : "SELL"}</td><td>{order.orderType}</td><td>{order.priceUsd == null ? "—" : usd(Number(order.priceUsd))}</td><td>{order.sizeRemainingLots}</td><td>{order.reduceOnly ? "Yes" : "No"}</td>
            </tr>)}</tbody></table></div> : <p className="muted small">No active Phoenix orders.</p>}
          <div className="sandbox-section-heading" style={{ marginTop: 14 }}><div><div className="eyebrow">FILLS & TRADE HISTORY</div><h4>{tradesStatus}</h4></div></div>
          {trades.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Market</th><th>Side</th><th>Size</th><th>Price</th><th>Realized PnL</th><th>Fees</th><th>Liquidity</th><th>Transaction</th></tr></thead>
            <tbody>{trades.map((trade) => <tr key={trade.fillId || `${trade.slot}-${trade.slotIndex}-${trade.eventIndex}`}>
              <td>{trade.timestamp ? new Date(trade.timestamp).toLocaleString() : "—"}</td><td>{trade.marketSymbol}</td><td>{trade.side.toUpperCase()}</td><td>{trade.baseLotsDelta}</td><td>{trade.price == null ? "—" : usd(Number(trade.price))}</td><td className={Number(trade.realizedPnl) >= 0 ? "positive" : "negative"}>{trade.realizedPnl == null ? "—" : usd(Number(trade.realizedPnl))}</td><td>{trade.fees == null ? "—" : usd(Number(trade.fees))}</td><td>{trade.liquidity || "—"}</td><td>{trade.signature ? <a href={`https://solscan.io/tx/${trade.signature}`} target="_blank" rel="noreferrer">View tx</a> : "—"}</td>
            </tr>)}</tbody></table></div> : <p className="muted small">{tradesStatus}</p>}
        </>
      ) : (
        <>
          <p className="muted small">{walletAddress ? status : "Connect a wallet to inspect Phoenix trader state. No signature is requested for this read."}</p>
          {walletAddress && state && !state.hasTraderAccount && <PhoenixRegisterControl solanaWallet={solanaWallet} onSubmitted={onRefresh} />}
        </>
      )}
      <p className="sandbox-footnote">Phoenix account reads include collateral, risk state, positions, open orders and configured triggers. Limit-order placement is available above through explicit wallet signing; order cancellation is not wired yet.</p>
    </section>
  );
}

function PhoenixLimitOrderTicket({ solanaWallet, selectedMarket, onSubmitted = () => {} }) {
  const [asset, setAsset] = useState(selectedMarket?.asset || "SOL");
  const [side, setSide] = useState("long");
  const [collateral, setCollateral] = useState("25");
  const [leverage, setLeverage] = useState("2");
  const [limitPrice, setLimitPrice] = useState(selectedMarket?.markPrice ? String(selectedMarket.markPrice) : "");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [postOnly, setPostOnly] = useState(true);
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState("Connect a Wallet Standard Solana wallet to place Phoenix limit orders.");
  const [busy, setBusy] = useState(false);
  const walletAddress = solanaWallet?.address || "";
  const signingFeature = solanaWallet?.wallet?.features?.["solana:signAndSendTransaction"];
  const canSign = Boolean(walletAddress && solanaWallet?.account && signingFeature?.signAndSendTransaction);

  useEffect(() => {
    if (selectedMarket?.asset) {
      setAsset(selectedMarket.asset);
      setLimitPrice((current) => current || (selectedMarket.markPrice ? String(selectedMarket.markPrice) : ""));
    }
  }, [selectedMarket?.asset]);

  async function buildPreview() {
    if (!walletAddress) {
      setStatus("Connect a Solana mainnet wallet first.");
      return;
    }
    setBusy(true);
    setPreview(null);
    setStatus("Building Phoenix limit-order transaction…");
    try {
      const response = await apiFetch(`${API_BASE}/api/solana/phoenix/limit-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress, asset, side, collateralUsdc: collateral, leverage: Number(leverage), limitPrice: Number(limitPrice), postOnly, takeProfitUsd: takeProfit, stopLossUsd: stopLoss }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Phoenix could not prepare this order.");
      setPreview(payload);
      setStatus("Limit-order transaction prepared · no funds moved.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not prepare Phoenix limit order.");
    } finally {
      setBusy(false);
    }
  }

  async function signAndSubmit() {
    if (!preview?.serializedTxBase64 || !canSign) return;
    setBusy(true);
    setStatus("Waiting for wallet approval…");
    try {
      const binary = atob(preview.serializedTxBase64);
      const transaction = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const outputs = await signingFeature.signAndSendTransaction({
        account: solanaWallet.account,
        chain: "solana:mainnet",
        transaction,
        options: { commitment: "confirmed" },
      });
      const result = Array.isArray(outputs) ? outputs[0] : outputs;
      const rawSignature = result?.signature;
      const signature = typeof rawSignature === "string" ? rawSignature : rawSignature ? encodeSolanaBase58(rawSignature) : "";
      if (!signature) throw new Error("The wallet did not return a transaction signature.");
      setPreview(null);
      setStatus(`Phoenix limit order submitted · ${signature}`);
      onSubmitted(signature);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The wallet did not submit the Phoenix order.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: 16, padding: 16 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">PHOENIX · LIVE MAINNET</div><h3>Place limit order</h3></div>
        <span className="sandbox-muted-pill">{postOnly ? "Post-only · maker" : "May take liquidity"}</span>
      </div>
      <div className="trade-ticket-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10 }}>
        <label className="field-label">Market
          <select value={asset} onChange={(event) => { setAsset(event.target.value); setPreview(null); }}>
            <option value="SOL">SOL-PERP</option><option value="BTC">BTC-PERP</option><option value="ETH">ETH-PERP</option>
          </select>
        </label>
        <label className="field-label">Side
          <select value={side} onChange={(event) => { setSide(event.target.value); setPreview(null); }}>
            <option value="long">Buy / Long</option><option value="short">Sell / Short</option>
          </select>
        </label>
        <label className="field-label">Limit price · USD
          <input type="number" min="0.000001" step="0.01" value={limitPrice} onChange={(event) => { setLimitPrice(event.target.value); setPreview(null); }} placeholder="Limit price" />
        </label>
        <label className="field-label">Collateral · USDC
          <input type="number" min="1" max="10000" step="0.01" value={collateral} onChange={(event) => { setCollateral(event.target.value); setPreview(null); }} />
        </label>
        <label className="field-label">Leverage
          <select value={leverage} onChange={(event) => { setLeverage(event.target.value); setPreview(null); }}>
            {["1.5", "2", "3", "5", "10", "20"].map((value) => <option key={value} value={value}>{value}x</option>)}
          </select>
        </label>
        <label className="field-label">Take profit · USD (optional)
          <input type="number" min="0" step="0.01" value={takeProfit} onChange={(event) => { setTakeProfit(event.target.value); setPreview(null); }} placeholder="Trigger price" />
        </label>
        <label className="field-label">Stop loss · USD (optional)
          <input type="number" min="0" step="0.01" value={stopLoss} onChange={(event) => { setStopLoss(event.target.value); setPreview(null); }} placeholder="Trigger price" />
        </label>
        <label className="field-label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={postOnly} onChange={(event) => { setPostOnly(event.target.checked); setPreview(null); }} /> Post-only
        </label>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        <button type="button" className="button button-secondary" disabled={!walletAddress || busy || !limitPrice} onClick={buildPreview}>{busy ? "Working…" : "Preview limit order"}</button>
        <button type="button" className="button button-primary" disabled={!canSign || !preview || busy} onClick={signAndSubmit}>{busy ? "Waiting…" : "Sign & submit in wallet"}</button>
      </div>
      {preview && (
        <div style={{ marginTop: 14, padding: 12, border: "1px solid var(--sandbox-line)", borderRadius: 10 }}>
          <strong>{preview.side.toUpperCase()} {preview.symbol} · limit {usd(preview.limitPrice)}</strong>
          <div className="sandbox-stats-grid" style={{ marginTop: 10 }}>
            <div><span className="muted tiny">Quantity</span><strong>{tokenAmount(preview.quantity)}</strong></div>
            <div><span className="muted tiny">Notional</span><strong>{usd(preview.notionalUsd)}</strong></div>
            <div><span className="muted tiny">Collateral</span><strong>{usd(Number(preview.collateralUsdc))}</strong></div>
            <div><span className="muted tiny">Leverage</span><strong>{money(preview.leverage, 2)}x</strong></div>
            <div><span className="muted tiny">Transaction size</span><strong>{preview.transactionSizeBytes} bytes</strong></div>
            <div><span className="muted tiny">Post-only</span><strong>{preview.postOnly ? "Yes" : "No"}</strong></div>
          </div>
          {(takeProfit || stopLoss) && <p className="sandbox-footnote">Attached exits: {takeProfit ? `TP ${usd(Number(takeProfit))}` : ""}{takeProfit && stopLoss ? " · " : ""}{stopLoss ? `SL ${usd(Number(stopLoss))}` : ""}. Triggers must be on the correct side of the limit price.</p>}
        </div>
      )}
      <p className="sandbox-footnote" role="status" aria-live="polite">{status}</p>
      <p className="sandbox-footnote">This creates a real Phoenix Solana mainnet limit order. It transfers the requested USDC collateral from the Phoenix cross-margin account to the isolated position. Nothing is submitted until you approve the transaction in your wallet. Confirm price, quantity, collateral and leverage before signing.</p>
      {!canSign && walletAddress && <p className="sandbox-footnote">Your connected wallet is read-only here. Reconnect using a Wallet Standard-compatible Solana wallet to sign Phoenix orders.</p>}
    </section>
  );
}

function PhoenixPerpsWorkspace({ solanaWallet }) {
  const [markets, setMarkets] = useState([]);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [selectedSymbol, setSelectedSymbol] = useState("");
  const [marketSearch, setMarketSearch] = useState("");
  const [book, setBook] = useState(null);
  const [marketStatus, setMarketStatus] = useState("Loading Phoenix markets…");
  const [bookStatus, setBookStatus] = useState("Select a market to load its book.");

  useEffect(() => {
    let cancelled = false;
    async function loadMarkets() {
      try {
        const response = await apiFetch(`${API_BASE}/api/solana/phoenix/markets`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Phoenix market request failed.");
        if (cancelled) return;
        const rows = Array.isArray(payload.markets) ? payload.markets : [];
        setMarkets(rows);
        setSelectedSymbol((current) => current || rows.find((row) => row.asset === "SOL")?.symbol || rows[0]?.symbol || "");
        setMarketStatus(payload.errors?.length ? `Partial data · ${payload.errors.join(" · ")}` : "Phoenix · Solana mainnet");
      } catch (error) {
        if (!cancelled) setMarketStatus(error instanceof Error ? error.message : "Phoenix market data unavailable.");
      }
    }
    loadMarkets();
    const timer = setInterval(loadMarkets, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!selectedSymbol) {
      setBook(null);
      setBookStatus("No Phoenix market selected.");
      return undefined;
    }
    async function loadBook() {
      try {
        const marketAsset = selectedSymbol.toUpperCase().split(/[-/_]/)[0];
        const liveQuery = new URLSearchParams({ market: marketAsset });
        const liveResponse = await apiFetch(`${API_BASE}/api/solana/phoenix/live?${liveQuery}`, { cache: "no-store" });
        const livePayload = await liveResponse.json().catch(() => ({}));
        const bookFeed = livePayload.feeds?.book;
        if (liveResponse.ok && bookFeed?.health === "live" && bookFeed.value) {
          if (cancelled) return;
          setBook(bookFeed.value);
          setBookStatus(`Live WebSocket · slot ${bookFeed.meta?.slot ?? "—"}`);
          return;
        }
        const query = new URLSearchParams({ market: marketAsset });
        const response = await apiFetch(`${API_BASE}/api/solana/phoenix/orderbook?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || livePayload.error || "Phoenix order book request failed.");
        if (cancelled) return;
        setBook(payload);
        setBookStatus(`REST fallback · WebSocket ${bookFeed?.health || "connecting"} · ${new Date(payload.updatedAt).toLocaleTimeString()}`);
      } catch (error) {
        if (!cancelled) {
          setBook(null);
          setBookStatus(error instanceof Error ? error.message : "Phoenix order book unavailable.");
        }
      }
    }
    loadBook();
    const timer = setInterval(loadBook, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [selectedSymbol]);

  const selectedMarket = markets.find((market) => market.symbol === selectedSymbol);
  const visibleMarkets = markets.filter((market) => `${market.asset} ${market.symbol}`.toLowerCase().includes(marketSearch.trim().toLowerCase()));
  return (
    <section className="panel sandbox-orders-panel" style={{ marginBottom: 18 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">SOLANA-NATIVE ORDER BOOK PERPS</div><h2>Phoenix</h2></div>
        <span className="sandbox-muted-pill">{marketStatus}</span>
      </div>
      <input type="search" value={marketSearch} onChange={(event) => setMarketSearch(event.target.value)} placeholder="Search Phoenix markets…" aria-label="Search Phoenix markets" style={{ width: "100%", maxWidth: 360, marginBottom: 12 }} />
      <div className="sandbox-home-markets">
        {visibleMarkets.map((market) => (
          <button type="button" className="sandbox-home-market" key={market.symbol} onClick={() => setSelectedSymbol(market.symbol)} style={{ borderColor: selectedSymbol === market.symbol ? "#14F195" : undefined }}>
            <TokenIcon asset={market.asset} size={32} />
            <span className="sandbox-market-tab-copy"><strong>{market.asset}-PERP</strong><span>Phoenix · Solana mainnet</span></span>
            <span className="sandbox-market-tab-price">{market.markPrice == null ? "Mark unavailable" : usd(market.markPrice)}<small>{market.volume24h == null ? "24h volume unavailable" : `Vol ${usd(market.volume24h)}`}</small></span>
          </button>
        ))}
        {!markets.length && <p className="muted small">{marketStatus}</p>}
      </div>
      {selectedMarket && (
        <div style={{ marginTop: 16 }}>
          <div className="sandbox-section-heading">
            <div><div className="eyebrow">LIVE ORDER BOOK SNAPSHOT</div><h3>{selectedMarket.symbol}</h3></div>
            <span className="sandbox-muted-pill">{bookStatus}</span>
          </div>
          {book ? (
            <div className="sandbox-table-wrap">
              <table className="sandbox-table"><thead><tr><th>Side</th><th>Price</th><th>Size</th><th>Notional</th></tr></thead>
                <tbody>
                  {(book.asks || []).slice(0, 5).reverse().map((level, index) => <tr key={`a-${index}`}><td className="negative">ASK</td><td>{usd(level[0])}</td><td>{tokenAmount(level[1])}</td><td>{usd(level[0] * level[1])}</td></tr>)}
                  <tr><td colSpan="4"><strong>Spread {money(book.spreadBps, 2)} bps</strong> · Best bid {usd(book.bestBid)} · Best ask {usd(book.bestAsk)}</td></tr>
                  {(book.bids || []).slice(0, 5).map((level, index) => <tr key={`b-${index}`}><td className="positive">BID</td><td>{usd(level[0])}</td><td>{tokenAmount(level[1])}</td><td>{usd(level[0] * level[1])}</td></tr>)}
                </tbody>
              </table>
            </div>
          ) : <p className="muted small">{bookStatus}</p>}
        </div>
      )}
      <PhoenixLimitOrderTicket solanaWallet={solanaWallet} selectedMarket={selectedMarket} onSubmitted={() => setRefreshNonce((value) => value + 1)} />
      <PhoenixTraderPanel solanaWallet={solanaWallet} refreshNonce={refreshNonce} onRefresh={() => setRefreshNonce((value) => value + 1)} />
      <p className="sandbox-footnote">Phoenix market metadata, order-book snapshots and account reads are live. Isolated limit-order placement is available through wallet signing; order cancellation is not wired yet.</p>
    </section>
  );
}

function PacificaOrderTicket({ solanaWallet, selectedMarket, accountSettings, accountInfo, onSelectMarket = () => {}, onSubmitted = () => {} }) {
  const [orderType, setOrderType] = useState("market");
  const [side, setSide] = useState("long");
  const [notionalUsd, setNotionalUsd] = useState("100");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [slippage, setSlippage] = useState("0.5");
  const [leverage, setLeverage] = useState("");
  const [leverageStatus, setLeverageStatus] = useState("");
  const [marginMode, setMarginMode] = useState("cross");
  const [marginModeStatus, setMarginModeStatus] = useState("");
  const [tif, setTif] = useState("GTC");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [triggerType, setTriggerType] = useState("mark_price");
  const [status, setStatus] = useState("Connect a wallet that supports Solana message signing.");
  const [busy, setBusy] = useState(false);
  const walletAddress = solanaWallet?.address || "";
  const signMessageFeature = solanaWallet?.wallet?.features?.["solana:signMessage"];
  const canSign = Boolean(walletAddress && solanaWallet?.account && signMessageFeature?.signMessage);
  const markPrice = Number(selectedMarket?.markPrice || selectedMarket?.midPrice || 0);
  const referencePrice = orderType === "limit" ? Number(limitPrice) : orderType.startsWith("stop") ? Number(stopPrice) : markPrice;
  const sizeReferencePrice = orderType === "limit" || orderType === "stop-limit" ? Number(limitPrice) : markPrice;
  const rawAmount = sizeReferencePrice > 0 ? Number(notionalUsd) / sizeReferencePrice : 0;
  const lotSize = Number(selectedMarket?.lotSize || 0);
  const amount = lotSize > 0 ? Math.floor((rawAmount + 1e-12) / lotSize) * lotSize : rawAmount;
  const amountText = Number.isFinite(amount) && amount > 0 ? amount.toFixed(10).replace(/0+$/, "").replace(/\.$/, "") : "";
  const estimatedFeeRate = orderType === "limit" && tif === "ALO" ? Number(accountInfo?.maker_fee) : Number(accountInfo?.taker_fee);
  const estimatedFee = Number.isFinite(estimatedFeeRate) ? Number(notionalUsd || 0) * estimatedFeeRate : null;

  const currentMarginSetting = accountSettings?.margin_settings?.find((setting) => setting.symbol === selectedMarket?.symbol);
  const currentLeverage = currentMarginSetting?.leverage ?? selectedMarket?.maxLeverage ?? null;
  const currentMarginMode = selectedMarket?.isolatedOnly || currentMarginSetting?.isolated ? "isolated" : "cross";
  const leverageReady = currentLeverage != null && Number(leverage) === Number(currentLeverage);

  useEffect(() => {
    setLimitPrice(selectedMarket?.markPrice ? String(selectedMarket.markPrice) : "");
    setStopPrice(selectedMarket?.markPrice ? String(selectedMarket.markPrice) : "");
    setTakeProfit("");
    setStopLoss("");
    setLeverage(String(currentMarginSetting?.leverage ?? Math.min(5, Number(selectedMarket?.maxLeverage) || 5)));
    setMarginMode(selectedMarket?.isolatedOnly || currentMarginSetting?.isolated ? "isolated" : "cross");
  }, [selectedMarket?.symbol, Boolean(accountSettings)]);

  function buildAction() {
    const notional = Number(notionalUsd);
    if (!amountText || !Number.isFinite(notional) || notional <= 0) throw new Error("Enter a valid USD notional and wait for a live Pacifica mark price.");
    if (selectedMarket?.minOrderSizeUsd != null && notional < Number(selectedMarket.minOrderSizeUsd)) throw new Error(`Pacifica minimum order size is ${usd(Number(selectedMarket.minOrderSizeUsd))}.`);
    if (selectedMarket?.maxOrderSizeUsd != null && notional > Number(selectedMarket.maxOrderSizeUsd)) throw new Error(`Pacifica maximum order size is ${usd(Number(selectedMarket.maxOrderSizeUsd))}.`);
    const tickSize = Number(selectedMarket?.tickSize || 0);
    const assertTick = (value, label) => {
      if (tickSize > 0 && Math.abs(Number(value) / tickSize - Math.round(Number(value) / tickSize)) > 1e-7) {
        throw new Error(`${label} must align with the ${tickSize} tick size.`);
      }
    };
    const base = { symbol: selectedMarket?.symbol || "SOL", side: side === "long" ? "bid" : "ask", reduce_only: reduceOnly };
    const takeProfitData = takeProfit ? { stop_price: takeProfit, trigger_price_type: triggerType } : undefined;
    const stopLossData = stopLoss ? { stop_price: stopLoss, trigger_price_type: triggerType } : undefined;
    if (orderType === "market") {
      return {
        type: "create_market_order",
        data: { ...base, amount: amountText, slippage_percent: slippage, ...(takeProfitData ? { take_profit: takeProfitData } : {}), ...(stopLossData ? { stop_loss: stopLossData } : {}) },
      };
    }
    if (orderType === "limit") {
      if (!limitPrice || Number(limitPrice) <= 0) throw new Error("Enter a valid limit price.");
      assertTick(limitPrice, "Limit price");
      return {
        type: "create_order",
        data: { ...base, amount: amountText, price: limitPrice, tif, ...(takeProfitData ? { take_profit: takeProfitData } : {}), ...(stopLossData ? { stop_loss: stopLossData } : {}) },
      };
    }
    if (!stopPrice || Number(stopPrice) <= 0) throw new Error("Enter a valid stop trigger price.");
    assertTick(stopPrice, "Stop price");
    if (orderType === "stop-limit" && limitPrice) assertTick(limitPrice, "Limit price");
    const stopOrder = {
      stop_price: stopPrice,
      amount: amountText,
      trigger_price_type: triggerType,
      ...(orderType === "stop-limit" && limitPrice ? { limit_price: limitPrice } : {}),
    };
    return { type: "create_stop_order", data: { ...base, stop_order: stopOrder } };
  }

  async function applyLeverage() {
    if (!canSign || !leverage) return;
    setBusy(true);
    setLeverageStatus("Waiting for wallet signature…");
    try {
      await signPacificaAction(solanaWallet, "update_leverage", { symbol: selectedMarket?.symbol || "SOL", leverage: Number(leverage) });
      setLeverageStatus(`Leverage set to ${leverage}x`);
      onSubmitted();
    } catch (error) {
      setLeverageStatus(error instanceof Error ? error.message : "Could not update leverage.");
    } finally {
      setBusy(false);
    }
  }

  async function applyMarginMode() {
    if (!canSign || !marginMode) return;
    setBusy(true);
    setMarginModeStatus("Waiting for wallet signature…");
    try {
      await signPacificaAction(solanaWallet, "update_margin_mode", { symbol: selectedMarket?.symbol || "SOL", is_isolated: marginMode === "isolated" });
      setMarginModeStatus(`Margin mode set to ${marginMode}`);
      onSubmitted();
    } catch (error) {
      setMarginModeStatus(error instanceof Error ? error.message : "Could not update margin mode.");
    } finally {
      setBusy(false);
    }
  }

  async function submitOrder() {
    if (!canSign) {
      setStatus("Reconnect with a Wallet Standard wallet that supports signMessage.");
      return;
    }
    setBusy(true);
    setStatus("Preparing signed Pacifica order…");
    try {
      const action = buildAction();
      const result = await signPacificaAction(solanaWallet, action.type, action.data);
      const payload = result.data || {};
      const orderId = payload.order_id || payload.orderId || payload.client_order_id || "accepted";
      setStatus(`Pacifica accepted ${action.type.replaceAll("_", " ")} · ${orderId}`);
      onSubmitted(result);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Pacifica order was not submitted.");
    } finally {
      setBusy(false);
    }
  }

  const selectedReference = Number(referencePrice);
  const triggerError = selectedReference > 0 && (
    (takeProfit && (side === "long" ? Number(takeProfit) <= selectedReference : Number(takeProfit) >= selectedReference)) ||
    (stopLoss && (side === "long" ? Number(stopLoss) >= selectedReference : Number(stopLoss) <= selectedReference))
  );

  return (
    <section className="panel" style={{ marginTop: 16, padding: 16 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">PACIFICA · SOLANA MAINNET</div><h3>Order ticket</h3></div>
        <span className="sandbox-muted-pill">Wallet message signature</span>
      </div>
      <div className="trade-ticket-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(135px,1fr))", gap: 10 }}>
        <label className="field-label">Market
          <select value={selectedMarket?.symbol || "SOL"} onChange={(event) => onSelectMarket(event.target.value)}>
            <option value="BTC">BTC-PERP</option><option value="ETH">ETH-PERP</option><option value="SOL">SOL-PERP</option>
          </select>
        </label>
        <label className="field-label">Order type
          <select value={orderType} onChange={(event) => setOrderType(event.target.value)}>
            <option value="market">Market</option><option value="limit">Limit</option><option value="stop-market">Stop market</option><option value="stop-limit">Stop limit</option>
          </select>
        </label>
        <label className="field-label">Side
          <select value={side} onChange={(event) => setSide(event.target.value)}>
            <option value="long">Buy / Long</option><option value="short">Sell / Short</option>
          </select>
        </label>
        <label className="field-label">Notional · USD
          <input type="number" min="1" step="1" value={notionalUsd} onChange={(event) => setNotionalUsd(event.target.value)} />
        </label>
        <label className="field-label">Leverage
          <select value={leverage} onChange={(event) => setLeverage(event.target.value)}>
            {[1, 2, 3, 5, 10, 20, 50, 100].filter((value) => !selectedMarket?.maxLeverage || value <= selectedMarket.maxLeverage).map((value) => <option key={value} value={String(value)}>{value}x</option>)}
          </select>
        </label>
        <label className="field-label">Margin mode
          <select value={marginMode} onChange={(event) => setMarginMode(event.target.value)}>
            <option value="cross" disabled={selectedMarket?.isolatedOnly}>Cross</option><option value="isolated">Isolated</option>
          </select>
        </label>
        {orderType === "limit" || orderType === "stop-limit" ? <label className="field-label">Limit price
          <input type="number" min="0.000001" step="0.01" value={limitPrice} onChange={(event) => setLimitPrice(event.target.value)} />
        </label> : null}
        {orderType.startsWith("stop") ? <label className="field-label">Stop trigger price
          <input type="number" min="0.000001" step="0.01" value={stopPrice} onChange={(event) => setStopPrice(event.target.value)} />
        </label> : null}
        {orderType === "market" ? <label className="field-label">Max slippage · %
          <input type="number" min="0.1" max="5" step="0.1" value={slippage} onChange={(event) => setSlippage(event.target.value)} />
        </label> : null}
        {orderType === "limit" ? <label className="field-label">Time in force
          <select value={tif} onChange={(event) => setTif(event.target.value)}>
            <option value="GTC">GTC</option><option value="IOC">IOC</option><option value="ALO">ALO · post only</option><option value="TOB">Top of book</option>
          </select>
        </label> : null}
        <label className="field-label">Trigger reference
          <select value={triggerType} onChange={(event) => setTriggerType(event.target.value)}>
            <option value="mark_price">Mark price</option><option value="last_trade_price">Last trade</option><option value="mid_price">Mid price</option>
          </select>
        </label>
        {(orderType === "market" || orderType === "limit") && <>
          <label className="field-label">Take profit · USD
            <input type="number" min="0" step="0.01" value={takeProfit} onChange={(event) => setTakeProfit(event.target.value)} placeholder="Optional" />
          </label>
          <label className="field-label">Stop loss · USD
            <input type="number" min="0" step="0.01" value={stopLoss} onChange={(event) => setStopLoss(event.target.value)} placeholder="Optional" />
          </label>
        </>}
        <label className="field-label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} /> Reduce only
        </label>
      </div>
      <div className="sandbox-stats-grid" style={{ marginTop: 12 }}>
        <div><span className="muted tiny">Mark price</span><strong>{markPrice > 0 ? usd(markPrice) : "—"}</strong></div>
        <div><span className="muted tiny">Estimated base amount</span><strong>{amountText || "—"}</strong></div>
        <div><span className="muted tiny">Estimated notional</span><strong>{usd(Number(notionalUsd) || 0)}</strong></div>
        <div><span className="muted tiny">Estimated fee</span><strong>{estimatedFee == null ? "—" : usd(estimatedFee)}</strong></div>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        <button type="button" className="button button-secondary" disabled={!canSign || busy || !leverage || Number(leverage) === currentLeverage} onClick={applyLeverage}>{busy ? "Signing…" : `Set leverage to ${leverage || "—"}x`}</button>
        <button type="button" className="button button-secondary" disabled={!canSign || busy || marginMode === currentMarginMode} onClick={applyMarginMode}>{busy ? "Signing…" : `Set ${marginMode} margin`}</button>
        <button type="button" className="button button-primary" disabled={!canSign || busy || !amountText || Boolean(triggerError) || !leverageReady} onClick={submitOrder}>{busy ? "Waiting for wallet…" : "Review & sign Pacifica order"}</button>
      </div>
      <p className="sandbox-footnote">Fee estimate uses your current Pacifica fee tier; actual fees depend on maker/taker execution and final filled amount.</p>
      <p className="sandbox-footnote">Current account leverage: {currentLeverage == null ? "default" : `${currentLeverage}x`} · new setting: {leverage || "—"}x. Margin mode: {currentMarginMode}. New positions use the account's current market settings.</p>
      {!leverageReady && <p className="sandbox-footnote">Apply the selected leverage and wait for Pacifica to confirm the account setting before placing an order. New accounts default to the market's maximum leverage.</p>}
      {leverageStatus && <p className="sandbox-footnote" role="status" aria-live="polite">{leverageStatus}</p>}
      {marginModeStatus && <p className="sandbox-footnote" role="status" aria-live="polite">{marginModeStatus}</p>}
      <p className="sandbox-footnote" role="status" aria-live="polite">{status}</p>
      <p className="sandbox-footnote">Pacifica uses an Ed25519 wallet message signature for order actions, not a Solana transaction signature. Your wallet signs the exact order payload; the backend verifies that signature and forwards the request. No private key leaves the wallet. Review the order type, amount, trigger prices and slippage before approving.</p>
      {!canSign && walletAddress && <p className="sandbox-footnote">This wallet can connect but does not expose the Wallet Standard signMessage feature required by Pacifica.</p>}
    </section>
  );
}

function PacificaPositionCloseControl({ position, solanaWallet, onSubmitted = () => {} }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function closePosition() {
    setBusy(true);
    setStatus("Waiting for wallet signature…");
    try {
      await signPacificaAction(solanaWallet, "create_market_order", {
        symbol: position.symbol,
        amount: String(position.amount),
        side: position.side === "bid" ? "ask" : "bid",
        slippage_percent: "0.5",
        reduce_only: true,
      });
      setStatus("Reduce-only close submitted.");
      onSubmitted();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Position close failed.");
    } finally {
      setBusy(false);
    }
  }
  return <div><button type="button" className="button button-secondary" disabled={busy || !solanaWallet?.wallet?.features?.["solana:signMessage"]?.signMessage} onClick={closePosition}>{busy ? "Signing…" : "Close"}</button>{status && <span className="muted tiny">{status}</span>}</div>;
}

function PacificaPositionProtection({ position, solanaWallet, onSubmitted = () => {} }) {
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function submitProtection() {
    if (!takeProfit && !stopLoss) {
      setStatus("Enter a take-profit or stop-loss trigger.");
      return;
    }
    setBusy(true);
    try {
      const data = {
        symbol: position.symbol,
        side: position.side,
        ...(takeProfit ? { take_profit: { stop_price: takeProfit, trigger_price_type: "mark_price" } } : {}),
        ...(stopLoss ? { stop_loss: { stop_price: stopLoss, trigger_price_type: "mark_price" } } : {}),
      };
      const result = await signPacificaAction(solanaWallet, "set_position_tpsl", data);
      setStatus("Position protection updated.");
      onSubmitted(result);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not update position protection.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", minWidth: 230 }}>
      <input aria-label="Take profit price" type="number" min="0" step="0.01" placeholder="TP price" value={takeProfit} onChange={(event) => setTakeProfit(event.target.value)} style={{ width: 92 }} />
      <input aria-label="Stop loss price" type="number" min="0" step="0.01" placeholder="SL price" value={stopLoss} onChange={(event) => setStopLoss(event.target.value)} style={{ width: 92 }} />
      <button type="button" className="button button-secondary" disabled={busy || !solanaWallet?.wallet?.features?.["solana:signMessage"]?.signMessage} onClick={submitProtection}>{busy ? "Signing…" : "Set TP/SL"}</button>
      {status && <span className="muted tiny">{status}</span>}
    </div>
  );
}

function PacificaAccountPanel({ solanaWallet, accountData, status, selectedAsset, onRefresh = () => {} }) {
  const [busyOrder, setBusyOrder] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const walletAddress = solanaWallet?.address || "";
  const canSign = Boolean(walletAddress && solanaWallet?.wallet?.features?.["solana:signMessage"]?.signMessage);
  const info = accountData?.accountInfo || {};
  const positions = Array.isArray(accountData?.positions) ? accountData.positions : [];
  const orders = Array.isArray(accountData?.openOrders) ? accountData.openOrders : [];
  const trades = Array.isArray(accountData?.trades) ? accountData.trades : [];
  const funding = Array.isArray(accountData?.fundingHistory) ? accountData.fundingHistory : [];
  const balanceHistory = Array.isArray(accountData?.balanceHistory) ? accountData.balanceHistory : [];
  const balances = Array.isArray(info.spot_balances) ? info.spot_balances : [];

  async function cancelOrder(order) {
    const orderKey = String(order.order_id);
    setBusyOrder(orderKey);
    setActionStatus("Waiting for wallet signature…");
    try {
      const orderType = String(order.order_type || "").toLowerCase();
      const isStop = orderType.includes("stop") || orderType.includes("take_profit");
      const type = isStop ? "cancel_stop_order" : "cancel_order";
      await signPacificaAction(solanaWallet, type, { symbol: order.symbol, order_id: Number(order.order_id) });
      setActionStatus(`Order ${order.order_id} cancellation submitted.`);
      onRefresh();
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : "Order cancellation failed.");
    } finally {
      setBusyOrder("");
    }
  }

  async function cancelAll() {
    setBusyOrder("all");
    setActionStatus("Waiting for wallet signature…");
    try {
      await signPacificaAction(solanaWallet, "cancel_all_orders", { symbol: selectedAsset });
      setActionStatus(`All ${selectedAsset} open orders cancellation submitted.`);
      onRefresh();
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : "Cancel-all request failed.");
    } finally {
      setBusyOrder("");
    }
  }

  return (
    <section className="panel" style={{ marginTop: 16, padding: 16 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">PACIFICA · ACCOUNT</div><h3>Portfolio, orders & history</h3></div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="sandbox-muted-pill">{walletAddress ? status : "Wallet not connected"}</span>
          <button type="button" className="button button-secondary" disabled={!walletAddress} onClick={onRefresh}>Refresh account</button>
        </div>
      </div>
      {accountData?.accountInfo ? (
        <>
          <div className="sandbox-stats-grid" style={{ margin: "12px 0" }}>
            <div><span className="muted tiny">Account equity</span><strong>{usd(Number(info.account_equity))}</strong></div>
            <div><span className="muted tiny">Available to spend</span><strong>{usd(Number(info.available_to_spend))}</strong></div>
            <div><span className="muted tiny">Available to withdraw</span><strong>{usd(Number(info.available_to_withdraw))}</strong></div>
            <div><span className="muted tiny">Margin used</span><strong>{usd(Number(info.total_margin_used))}</strong></div>
            <div><span className="muted tiny">Maker / taker fee</span><strong>{money(Number(info.maker_fee) * 100, 4)}% / {money(Number(info.taker_fee) * 100, 4)}%</strong></div>
            <div><span className="muted tiny">Open positions / orders</span><strong>{info.positions_count ?? positions.length} / {info.orders_count ?? orders.length}</strong></div>
          </div>
          {balances.length > 0 && <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Spot balance</th><th>Total</th><th>Available to withdraw</th><th>Pending</th></tr></thead>
            <tbody>{balances.map((balance) => <tr key={balance.symbol}><td>{balance.symbol}</td><td>{money(Number(balance.amount), 6)}</td><td>{money(Number(balance.available_to_withdraw), 6)}</td><td>{money(Number(balance.pending_balance), 6)}</td></tr>)}</tbody></table></div>}
          <div className="sandbox-section-heading" style={{ marginTop: 16 }}><div><div className="eyebrow">OPEN POSITIONS</div><h4>{positions.length} positions</h4></div></div>
          {positions.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Margin</th><th>Funding</th><th>Liquidation</th><th>Protect</th><th>Close</th></tr></thead>
            <tbody>{positions.map((position) => <tr key={position.symbol}>
              <td>{position.symbol}</td><td>{position.side === "bid" ? "LONG" : "SHORT"}</td><td>{money(Number(position.amount), 6)}</td><td>{usd(Number(position.entry_price))}</td><td>{position.margin == null ? "Cross" : usd(Number(position.margin))}</td><td>{usd(Number(position.funding))}</td><td>{position.liquidation_price == null ? "—" : usd(Number(position.liquidation_price))}</td>
              <td><PacificaPositionProtection position={position} solanaWallet={solanaWallet} onSubmitted={onRefresh} /></td><td><PacificaPositionCloseControl position={position} solanaWallet={solanaWallet} onSubmitted={onRefresh} /></td>
            </tr>)}</tbody></table></div> : <p className="muted small">No open Pacifica positions.</p>}
          <div className="sandbox-section-heading" style={{ marginTop: 16 }}>
            <div><div className="eyebrow">OPEN ORDERS</div><h4>{orders.length} orders</h4></div>
            <button type="button" className="button button-secondary" disabled={!canSign || busyOrder !== "" || orders.length === 0} onClick={cancelAll}>{busyOrder === "all" ? "Signing…" : `Cancel ${selectedAsset} orders`}</button>
          </div>
          {orders.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Type</th><th>Side</th><th>Price / Stop</th><th>Size</th><th>Filled</th><th>Reduce only</th><th>Action</th></tr></thead>
            <tbody>{orders.map((order) => <tr key={order.order_id}>
              <td>{order.symbol}</td><td>{order.order_type}</td><td>{order.side}</td><td>{order.price || order.stop_price || "Market"}</td><td>{order.initial_amount}</td><td>{order.filled_amount}</td><td>{order.reduce_only ? "Yes" : "No"}</td>
              <td><button type="button" className="button button-secondary" disabled={!canSign || busyOrder !== ""} onClick={() => cancelOrder(order)}>{busyOrder === String(order.order_id) ? "Signing…" : "Cancel"}</button></td>
            </tr>)}</tbody></table></div> : <p className="muted small">No open Pacifica orders.</p>}
          <div className="sandbox-section-heading" style={{ marginTop: 16 }}><div><div className="eyebrow">TRADE HISTORY</div><h4>{trades.length} fills</h4></div></div>
          {trades.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Market</th><th>Event</th><th>Side</th><th>Size</th><th>Price</th><th>Fee</th><th>PnL</th><th>Cause</th></tr></thead>
            <tbody>{trades.map((trade) => <tr key={trade.history_id}>
              <td>{trade.created_at ? new Date(trade.created_at).toLocaleString() : "—"}</td><td>{trade.symbol}</td><td>{trade.event_type}</td><td>{trade.side}</td><td>{trade.amount}</td><td>{usd(Number(trade.price))}</td><td>{usd(Number(trade.fee))}</td><td className={Number(trade.pnl) >= 0 ? "positive" : "negative"}>{usd(Number(trade.pnl))}</td><td>{trade.cause}</td>
            </tr>)}</tbody></table></div> : <p className="muted small">No Pacifica trade history available.</p>}
          {funding.length > 0 && <div className="sandbox-section-heading" style={{ marginTop: 16 }}><div><div className="eyebrow">FUNDING HISTORY</div><h4>{funding.length} events</h4></div></div>}
          {funding.length > 0 && <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Market</th><th>Funding</th><th>Rate</th></tr></thead>
            <tbody>{funding.map((item, index) => <tr key={item.id || `${item.symbol}-${item.created_at}-${index}`}>
              <td>{item.created_at ? new Date(item.created_at).toLocaleString() : "—"}</td><td>{item.symbol || "—"}</td><td>{usd(Number(item.amount ?? item.funding ?? 0))}</td><td>{item.rate == null ? "—" : `${money(Number(item.rate) * 100, 4)}%`}</td>
            </tr>)}</tbody></table></div>}
          {balanceHistory.length > 0 && <>
            <div className="sandbox-section-heading" style={{ marginTop: 16 }}><div><div className="eyebrow">BALANCE HISTORY</div><h4>{balanceHistory.length} account events</h4></div></div>
            <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Type</th><th>Amount</th><th>Balance</th><th>Status</th></tr></thead>
              <tbody>{balanceHistory.map((item, index) => <tr key={item.id || `${item.created_at}-${index}`}>
                <td>{item.created_at ? new Date(item.created_at).toLocaleString() : "—"}</td><td>{item.type || item.event_type || "—"}</td><td>{item.amount == null ? "—" : usd(Number(item.amount))}</td><td>{item.balance == null ? "—" : usd(Number(item.balance))}</td><td>{item.status || "—"}</td>
              </tr>)}</tbody></table></div>
          </>}
        </>
      ) : <p className="muted small">{status}</p>}
      {actionStatus && <p className="sandbox-footnote" role="status" aria-live="polite">{actionStatus}</p>}
      {accountData?.partial && <p className="sandbox-footnote">Some Pacifica account history endpoints were unavailable: {accountData.errors?.map((error) => error.section).join(", ")}</p>}
      {!canSign && walletAddress && <p className="sandbox-footnote">This wallet cannot sign Pacifica actions with Wallet Standard signMessage. Read-only account data remains available.</p>}
    </section>
  );
}

function PacificaPerpsWorkspace({ solanaWallet }) {
  const [markets, setMarkets] = useState([]);
  const [selectedAsset, setSelectedAsset] = useState("SOL");
  const [livePrice, setLivePrice] = useState(null);
  const [book, setBook] = useState(null);
  const [bookStatus, setBookStatus] = useState("Connecting to Pacifica WebSocket…");
  const [trades, setTrades] = useState([]);
  const [tradesStatus, setTradesStatus] = useState("Loading recent trades…");
  const [accountData, setAccountData] = useState(null);
  const [accountStatus, setAccountStatus] = useState("Connect a wallet to load your Pacifica account.");
  const [marketStatus, setMarketStatus] = useState("Loading Pacifica markets…");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const lastBookRestRef = useRef(0);
  const lastTradesRestRef = useRef(0);
  const walletAddress = solanaWallet?.address || "";
  const selectedMarket = markets.find((market) => market.symbol === selectedAsset) || { symbol: selectedAsset, asset: selectedAsset, markPrice: null, midPrice: null };

  useEffect(() => {
    let cancelled = false;
    async function loadMarkets() {
      try {
        const response = await apiFetch(`${API_BASE}/api/solana/pacifica/markets`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Pacifica market data unavailable.");
        if (cancelled) return;
        setMarkets(Array.isArray(payload.markets) ? payload.markets : []);
        setMarketStatus(`${payload.markets?.length || 0} Pacifica perpetual markets`);
      } catch (error) {
        if (!cancelled) setMarketStatus(error instanceof Error ? error.message : "Pacifica markets unavailable.");
      }
    }
    loadMarkets();
    const timer = setInterval(loadMarkets, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loading = false;
    setLivePrice(null);
    setBook(null);
    setTrades([]);
    setBookStatus("Connecting to Pacifica WebSocket…");
    setTradesStatus("Loading recent trades…");
    lastBookRestRef.current = 0;
    lastTradesRestRef.current = 0;
    async function loadLive() {
      if (loading) return;
      loading = true;
      try {
        const query = new URLSearchParams({ market: selectedAsset });
        const response = await apiFetch(`${API_BASE}/api/solana/pacifica/live?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Pacifica live market data unavailable.");
        if (cancelled) return;
        const readValue = (entry) => entry?.health === "live" ? entry.value : null;
        const mark = readValue(payload.price?.mark);
        const oracle = readValue(payload.price?.oracle);
        const fundingRate = readValue(payload.price?.funding);
        const openInterest = readValue(payload.price?.openInterest);
        const volume24h = readValue(payload.price?.volume24h);
        setLivePrice({ mark, oracle, fundingRate, openInterest, volume24h });
        if (payload.book?.health === "live" && payload.book.value) {
          setBook(payload.book.value);
          setBookStatus("Live WebSocket");
        } else if (Date.now() - lastBookRestRef.current > 5000) {
          lastBookRestRef.current = Date.now();
          const fallback = await apiFetch(`${API_BASE}/api/solana/pacifica/orderbook?${new URLSearchParams({ market: selectedAsset, aggLevel: "10" })}`, { cache: "no-store" });
          const fallbackPayload = await fallback.json().catch(() => ({}));
          if (!fallback.ok) throw new Error(fallbackPayload.error || "Pacifica order book unavailable.");
          if (cancelled) return;
          setBook(fallbackPayload);
          setBookStatus("REST snapshot · WebSocket reconnecting");
        }
        if (payload.trades?.health === "live" && payload.trades.value?.trades) {
          const incomingTrades = payload.trades.value.trades;
          setTrades((current) => {
            const merged = new Map();
            for (const trade of [...current, ...incomingTrades]) {
              const key = trade.id ?? `${trade.timestamp || trade.createdAt}-${trade.price}-${trade.amount}`;
              merged.set(String(key), trade);
            }
            return [...merged.values()].sort((a, b) => Number(b.timestamp || b.createdAt || 0) - Number(a.timestamp || a.createdAt || 0)).slice(0, 20);
          });
          setTradesStatus("Live WebSocket trades");
        } else if (Date.now() - lastTradesRestRef.current > 10000) {
          lastTradesRestRef.current = Date.now();
          const tradeResponse = await apiFetch(`${API_BASE}/api/solana/pacifica/trades?${new URLSearchParams({ market: selectedAsset })}`, { cache: "no-store" });
          const tradePayload = await tradeResponse.json().catch(() => ({}));
          if (tradeResponse.ok && !cancelled) {
            setTrades(Array.isArray(tradePayload.trades) ? tradePayload.trades : []);
            setTradesStatus(`${tradePayload.count || 0} recent trades · REST`);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setBookStatus(error instanceof Error ? error.message : "Pacifica WebSocket unavailable.");
        }
      } finally {
        loading = false;
      }
    }
    loadLive();
    const timer = setInterval(loadLive, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [selectedAsset]);

  useEffect(() => {
    let cancelled = false;
    if (!walletAddress) {
      setAccountData(null);
      setAccountStatus("Connect a wallet to load your Pacifica account.");
      return undefined;
    }
    async function loadAccount() {
      if (loading) return;
      loading = true;
      try {
        const query = new URLSearchParams({ walletAddress });
        const response = await apiFetch(`${API_BASE}/api/solana/pacifica/account?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Pacifica account data unavailable.");
        if (cancelled) return;
        setAccountData(payload);
        setAccountStatus(payload.partial ? "Account loaded · partial history" : "Account synced");
      } catch (error) {
        if (!cancelled) setAccountStatus(error instanceof Error ? error.message : "Pacifica account data unavailable.");
      } finally {
        loading = false;
      }
    }
    loadAccount();
    const timer = setInterval(loadAccount, 15000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [walletAddress, refreshNonce]);

  const displayMarket = { ...selectedMarket, markPrice: livePrice?.mark ?? selectedMarket.markPrice, oraclePrice: livePrice?.oracle ?? selectedMarket.oraclePrice, fundingRate: livePrice?.fundingRate ?? selectedMarket.fundingRate, openInterestUsd: livePrice?.openInterest ?? selectedMarket.openInterestUsd, volume24hUsd: livePrice?.volume24h ?? selectedMarket.volume24hUsd };
  const bids = book?.bids || [];
  const asks = book?.asks || [];

  return (
    <section className="panel sandbox-orders-panel" style={{ marginBottom: 18, padding: 16 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">SOLANA PERPETUAL VENUE</div><h3>Pacifica</h3></div>
        <span className="sandbox-muted-pill">{marketStatus}</span>
      </div>
      <label className="field-label" style={{ maxWidth: 180 }}>Market
        <select value={selectedAsset} onChange={(event) => setSelectedAsset(event.target.value)}>
          {["BTC", "ETH", "SOL"].map((asset) => <option key={asset} value={asset}>{asset}-PERP</option>)}
        </select>
      </label>
      <div className="sandbox-stats-grid" style={{ margin: "12px 0" }}>
        <div><span className="muted tiny">Mark price</span><strong>{displayMarket.markPrice == null ? "—" : usd(displayMarket.markPrice)}</strong></div>
        <div><span className="muted tiny">Oracle price</span><strong>{displayMarket.oraclePrice == null ? "—" : usd(displayMarket.oraclePrice)}</strong></div>
        <div><span className="muted tiny">Funding</span><strong>{displayMarket.fundingRate == null ? "—" : `${money(displayMarket.fundingRate * 100, 4)}%`}</strong></div>
        <div><span className="muted tiny">Open interest</span><strong>{displayMarket.openInterestUsd == null ? "—" : usd(displayMarket.openInterestUsd)}</strong></div>
        <div><span className="muted tiny">24h volume</span><strong>{displayMarket.volume24hUsd == null ? "—" : usd(displayMarket.volume24hUsd)}</strong></div>
        <div><span className="muted tiny">Max leverage</span><strong>{displayMarket.maxLeverage == null ? "—" : `${displayMarket.maxLeverage}x`}</strong></div>
      </div>
      <div className="sandbox-section-heading" style={{ marginTop: 12 }}>
        <div><div className="eyebrow">LIVE ORDER BOOK</div><h4>{selectedAsset}-PERP</h4></div>
        <span className="sandbox-muted-pill">{bookStatus}</span>
      </div>
      {book ? <>
        <div className="sandbox-stats-grid" style={{ margin: "8px 0" }}>
          <div><span className="muted tiny">Best bid</span><strong>{book.bestBid == null ? "—" : usd(book.bestBid)}</strong></div>
          <div><span className="muted tiny">Best ask</span><strong>{book.bestAsk == null ? "—" : usd(book.bestAsk)}</strong></div>
          <div><span className="muted tiny">Spread</span><strong>{book.spreadBps == null ? "—" : `${money(book.spreadBps, 2)} bps`}</strong></div>
        </div>
        <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Bid</th><th>Bid size</th><th>Ask</th><th>Ask size</th></tr></thead>
          <tbody>{Array.from({ length: 8 }, (_, index) => <tr key={index}>
            <td className="positive">{bids[index] ? usd(bids[index].price) : "—"}</td><td>{bids[index] ? money(bids[index].size, 5) : "—"}</td>
            <td className="negative">{asks[index] ? usd(asks[index].price) : "—"}</td><td>{asks[index] ? money(asks[index].size, 5) : "—"}</td>
          </tr>)}</tbody></table></div>
      </> : <p className="muted small">{bookStatus}</p>}
      <div className="sandbox-section-heading" style={{ marginTop: 16 }}><div><div className="eyebrow">RECENT MARKET TRADES</div><h4>{tradesStatus}</h4></div></div>
      {trades.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Side</th><th>Price</th><th>Amount</th><th>Cause</th></tr></thead>
        <tbody>{trades.slice(0, 20).map((trade, index) => <tr key={trade.id || `${trade.timestamp || trade.createdAt}-${index}`}>
          <td>{trade.timestamp || trade.createdAt ? new Date(trade.timestamp || trade.createdAt).toLocaleTimeString() : "—"}</td><td className={String(trade.side).toLowerCase().includes("bid") || String(trade.side).toLowerCase().includes("buy") ? "positive" : "negative"}>{trade.side}</td><td>{usd(Number(trade.price))}</td><td>{money(Number(trade.amount), 5)}</td><td>{trade.cause || "normal"}</td>
        </tr>)}</tbody></table></div> : <p className="muted small">{tradesStatus}</p>}
      <PacificaOrderTicket solanaWallet={solanaWallet} selectedMarket={displayMarket} accountSettings={accountData?.settings} accountInfo={accountData?.accountInfo} onSelectMarket={setSelectedAsset} onSubmitted={() => setRefreshNonce((value) => value + 1)} />
      <PacificaAccountPanel solanaWallet={solanaWallet} accountData={accountData} status={accountStatus} selectedAsset={selectedAsset} onRefresh={() => setRefreshNonce((value) => value + 1)} />
    </section>
  );
}

function VelocityPerpsWorkspace() {
  const [markets, setMarkets] = useState([]);
  const [selectedAsset, setSelectedAsset] = useState("SOL");
  const [book, setBook] = useState(null);
  const [bookStatus, setBookStatus] = useState("Connecting to Velocity DLOB…");
  const [trades, setTrades] = useState([]);
  const [tradesStatus, setTradesStatus] = useState("Loading recent trades…");
  const [status, setStatus] = useState("Loading Velocity markets…");
  const lastRestFetchRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await apiFetch(`${API_BASE}/api/solana/velocity/markets`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Velocity market request failed.");
        if (cancelled) return;
        setMarkets(Array.isArray(payload.markets) ? payload.markets : []);
        setStatus("Velocity · Solana mainnet · read-only");
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : "Velocity market data unavailable.");
      }
    }
    load();
    const timer = setInterval(load, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    async function loadBook() {
      try {
        const query = new URLSearchParams({ market: selectedAsset });
        const response = await apiFetch(`${API_BASE}/api/solana/velocity/live?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Velocity order book unavailable.");
        if (cancelled) return;
        const feed = payload.book;
        if (feed?.health === "live" && feed.value) {
          setBook(feed.value);
          setBookStatus(`Live DLOB · slot ${feed.meta?.slot ?? feed.value.slot ?? "—"}`);
        } else if (Date.now() - lastRestFetchRef.current > 5000) {
          lastRestFetchRef.current = Date.now();
          const fallbackQuery = new URLSearchParams({ market: selectedAsset, depth: "20" });
          const fallbackResponse = await apiFetch(`${API_BASE}/api/solana/velocity/orderbook?${fallbackQuery}`, { cache: "no-store" });
          const fallbackPayload = await fallbackResponse.json().catch(() => ({}));
          if (!fallbackResponse.ok) throw new Error(fallbackPayload.error || `DLOB ${feed?.health || "connecting"}; REST snapshot unavailable.`);
          if (cancelled) return;
          setBook(fallbackPayload);
          setBookStatus(`REST snapshot · WebSocket ${feed?.health || "connecting"} · slot ${fallbackPayload.slot ?? "—"}`);
        } else {
          setBookStatus(`DLOB ${feed?.health || "connecting"} · showing last REST snapshot`);
        }
      } catch (error) {
        if (!cancelled) setBookStatus(error instanceof Error ? error.message : "Velocity DLOB unavailable.");
      }
    }
    loadBook();
    const timer = setInterval(loadBook, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [selectedAsset]);

  useEffect(() => {
    let cancelled = false;
    async function loadTrades() {
      try {
        const query = new URLSearchParams({ market: selectedAsset, limit: "20" });
        const response = await apiFetch(`${API_BASE}/api/solana/velocity/trades?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Velocity trade history unavailable.");
        if (cancelled) return;
        setTrades(Array.isArray(payload.trades) ? payload.trades : []);
        setTradesStatus(`${payload.count ?? 0} recent trades`);
      } catch (error) {
        if (!cancelled) setTradesStatus(error instanceof Error ? error.message : "Velocity trades unavailable.");
      }
    }
    loadTrades();
    const timer = setInterval(loadTrades, 10000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [selectedAsset]);

  return (
    <section className="panel sandbox-orders-panel" style={{ marginBottom: 18 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">SOLANA-NATIVE PERPETUALS</div><h2>Velocity</h2></div>
        <span className="sandbox-muted-pill">{status}</span>
      </div>
      {markets.length ? (
        <div className="sandbox-table-wrap">
          <table className="sandbox-table"><thead><tr><th>Market</th><th>Oracle price</th><th>Funding</th><th>Open interest</th><th>24h volume</th><th>Status</th></tr></thead>
            <tbody>{markets.map((market) => <tr key={market.symbol}>
              <td><strong>{market.symbol}</strong></td>
              <td>{market.oraclePrice == null ? "—" : usd(market.oraclePrice)} <span className="muted tiny">oracle</span></td>
              <td>{market.fundingRate == null ? "—" : `${money(market.fundingRate * 100, 4)}%`}</td>
              <td>{market.openInterest == null ? "—" : usd(market.openInterest)}</td>
              <td>{market.volume24h == null ? "—" : usd(market.volume24h)}</td>
              <td>{market.status}</td>
            </tr>)}</tbody>
          </table>
        </div>
      ) : <p className="muted small">{status}</p>}
      <div className="sandbox-section-heading" style={{ marginTop: 16 }}>
        <div><div className="eyebrow">LIVE DLOB ORDER BOOK</div><h3>{selectedAsset}-PERP</h3></div>
        <span className="sandbox-muted-pill">{bookStatus}</span>
      </div>
      <label className="field-label" style={{ maxWidth: 180 }}>Market
        <select value={selectedAsset} onChange={(event) => setSelectedAsset(event.target.value)}>
          {["BTC", "ETH", "SOL"].map((asset) => <option key={asset} value={asset}>{asset}-PERP</option>)}
        </select>
      </label>
      {book ? (
        <>
          <div className="sandbox-stats-grid" style={{ margin: "10px 0" }}>
            <div><span className="muted tiny">Best bid</span><strong>{book.bestBid == null ? "—" : usd(book.bestBid)}</strong></div>
            <div><span className="muted tiny">Best ask</span><strong>{book.bestAsk == null ? "—" : usd(book.bestAsk)}</strong></div>
            <div><span className="muted tiny">Spread</span><strong>{book.spreadBps == null ? "—" : `${money(book.spreadBps, 2)} bps`}</strong></div>
            <div><span className="muted tiny">Oracle</span><strong>{book.oraclePrice == null ? "—" : usd(book.oraclePrice)}</strong></div>
          </div>
          <div className="sandbox-table-wrap">
            <table className="sandbox-table"><thead><tr><th>Bid price</th><th>Bid size</th><th>Bid source</th><th>Ask price</th><th>Ask size</th><th>Ask source</th></tr></thead>
              <tbody>{Array.from({ length: 8 }, (_, index) => {
                const bid = book.bids?.[index];
                const ask = book.asks?.[index];
                const sources = (level) => level?.sources ? Object.entries(level.sources).map(([name, size]) => `${name} ${money(size, 4)}`).join(" · ") : "—";
                return <tr key={index}>
                  <td className="positive">{bid ? usd(bid.price) : "—"}</td><td>{bid ? money(bid.size, 4) : "—"}</td><td className="muted tiny">{sources(bid)}</td>
                  <td className="negative">{ask ? usd(ask.price) : "—"}</td><td>{ask ? money(ask.size, 4) : "—"}</td><td className="muted tiny">{sources(ask)}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </>
      ) : <p className="muted small">{bookStatus}</p>}
      <div className="sandbox-section-heading" style={{ marginTop: 16 }}>
        <div><div className="eyebrow">RECENT TRADES</div><h3>{selectedAsset}-PERP · {tradesStatus}</h3></div>
      </div>
      {trades.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Side</th><th>Price</th><th>Size</th><th>Quote value</th><th>Taker fee</th><th>Transaction</th></tr></thead>
        <tbody>{trades.map((trade) => <tr key={trade.txSig || `${trade.slot}-${trade.timestamp}`}>
          <td>{new Date(trade.timestamp * 1000).toLocaleTimeString()}</td><td className={trade.side === "long" ? "positive" : "negative"}>{trade.side.toUpperCase()}</td><td>{usd(trade.price)}</td><td>{money(trade.size, 4)}</td><td>{usd(trade.quoteVolume)}</td><td>{trade.takerFee == null ? "—" : usd(trade.takerFee)}</td><td>{trade.txSig ? <a href={`https://solscan.io/tx/${trade.txSig}`} target="_blank" rel="noreferrer">View tx</a> : "—"}</td>
        </tr>)}</tbody></table></div> : <p className="muted small">{tradesStatus}</p>}
      <p className="sandbox-footnote">Velocity's DLOB distinguishes committed limit-order liquidity from vAMM and indicative quotes. Source breakdown is preserved at each level; indicative liquidity is not a firm order. Recent fills come from the Velocity Data API. This adapter is read-only.</p>
    </section>
  );
}

function JupiterPerpsOrderTicket({ solanaWallet, onSubmitted = () => {} }) {
  const [asset, setAsset] = useState("SOL");
  const [side, setSide] = useState("long");
  const [collateral, setCollateral] = useState("25");
  const [leverage, setLeverage] = useState("2");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState("Connect a Solana mainnet wallet to prepare a live order.");
  const [txSignature, setTxSignature] = useState(null);
  const [busy, setBusy] = useState(false);
  const walletAddress = solanaWallet?.address || "";
  const signingFeature = solanaWallet?.wallet?.features?.["solana:signAndSendTransaction"];
  const canSign = Boolean(walletAddress && solanaWallet?.account && signingFeature?.signAndSendTransaction);

  async function buildQuote() {
    if (!walletAddress) {
      setStatus("Connect your Solana wallet first.");
      return;
    }
    setBusy(true);
    setPreview(null);
    setTxSignature(null);
    setStatus("Requesting a live Jupiter quote…");
    try {
      const response = await apiFetch(`${API_BASE}/api/solana/jupiter/open-position`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress, asset, side, collateralUsdc: collateral, leverage, takeProfitUsd: takeProfit, stopLossUsd: stopLoss }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Jupiter could not quote this order.");
      setPreview(payload);
      setStatus("Quote ready · no funds have moved.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not build a Jupiter quote.");
    } finally {
      setBusy(false);
    }
  }

  async function signAndSubmit() {
    if (!preview?.serializedTxBase64 || !canSign) {
      setStatus("A Wallet Standard Solana mainnet signing wallet is required.");
      return;
    }
    setBusy(true);
    setStatus("Waiting for wallet approval…");
    try {
      const binary = atob(preview.serializedTxBase64);
      const transaction = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const outputs = await signingFeature.signAndSendTransaction({
        account: solanaWallet.account,
        chain: "solana:mainnet",
        transaction,
        options: { commitment: "confirmed" },
      });
      const result = Array.isArray(outputs) ? outputs[0] : outputs;
      const rawSignature = result?.signature;
      const signature = typeof rawSignature === "string"
        ? rawSignature
        : rawSignature ? encodeSolanaBase58(rawSignature) : "";
      if (!signature) throw new Error("The wallet did not return a transaction signature.");
      setPreview(null);
      setTxSignature(signature);
      setStatus(`Submitted to Solana mainnet · ${signature}`);
      onSubmitted(signature);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The wallet did not submit the transaction.");
    } finally {
      setBusy(false);
    }
  }

  const quote = preview?.quote;
  return (
    <section className="panel" style={{ marginTop: 16, padding: 16 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">LIVE MAINNET · WALLET-SIGNED</div><h3>Open Jupiter position</h3></div>
        <span className="sandbox-muted-pill">1% max slippage</span>
      </div>
      <div className="trade-ticket-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10 }}>
        <label className="field-label">Market
          <select value={asset} onChange={(event) => { setAsset(event.target.value); setPreview(null); }}>
            <option value="SOL">SOL-PERP</option><option value="BTC">BTC-PERP</option><option value="ETH">ETH-PERP</option>
          </select>
        </label>
        <label className="field-label">Side
          <select value={side} onChange={(event) => { setSide(event.target.value); setPreview(null); }}>
            <option value="long">Long</option><option value="short">Short</option>
          </select>
        </label>
        <label className="field-label">Collateral · USDC
          <input type="number" min="1" max="10000" step="0.01" value={collateral} onChange={(event) => { setCollateral(event.target.value); setPreview(null); }} />
        </label>
        <label className="field-label">Leverage
          <select value={leverage} onChange={(event) => { setLeverage(event.target.value); setPreview(null); }}>
            {["1.5", "2", "3", "5", "10", "20"].map((value) => <option key={value} value={value}>{value}x</option>)}
          </select>
        </label>
        <label className="field-label">Take profit · USD (optional)
          <input type="number" min="0" step="0.01" placeholder="Trigger price" value={takeProfit} onChange={(event) => { setTakeProfit(event.target.value); setPreview(null); }} />
        </label>
        <label className="field-label">Stop loss · USD (optional)
          <input type="number" min="0" step="0.01" placeholder="Trigger price" value={stopLoss} onChange={(event) => { setStopLoss(event.target.value); setPreview(null); }} />
        </label>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        <button type="button" className="button button-secondary" disabled={!walletAddress || busy} onClick={buildQuote}>{busy ? "Working…" : "Get live quote"}</button>
        <button type="button" className="button button-primary" disabled={!canSign || !preview || busy} onClick={signAndSubmit}>{busy ? "Waiting…" : "Sign & submit in wallet"}</button>
      </div>
      {quote && (
        <div style={{ marginTop: 14, padding: 12, border: "1px solid var(--sandbox-line)", borderRadius: 10 }}>
          <strong>Order preview · {quote.side} {asset}</strong>
          <div className="sandbox-stats-grid" style={{ marginTop: 10 }}>
            <div><span className="muted tiny">Position size</span><strong>{quote.positionSizeUsd == null ? "—" : usd(quote.positionSizeUsd)}</strong></div>
            <div><span className="muted tiny">Collateral</span><strong>{quote.collateralUsdDelta == null ? "—" : usd(quote.collateralUsdDelta)}</strong></div>
            <div><span className="muted tiny">Average price</span><strong>{quote.averagePriceUsd == null ? "—" : usd(quote.averagePriceUsd)}</strong></div>
            <div><span className="muted tiny">Liquidation price</span><strong>{quote.liquidationPriceUsd == null ? "—" : usd(quote.liquidationPriceUsd)}</strong></div>
            <div><span className="muted tiny">Open fee</span><strong>{quote.openFeeUsd == null ? "—" : usd(quote.openFeeUsd)}</strong></div>
            <div><span className="muted tiny">Price impact fee</span><strong>{quote.priceImpactFeeUsd == null ? "—" : usd(quote.priceImpactFeeUsd)} {quote.priceImpactFeeBps == null ? "" : `· ${money(quote.priceImpactFeeBps, 2)} bps`}</strong></div>
            <div><span className="muted tiny">Network fee estimate</span><strong>{preview.txMetadata?.transactionFeeLamports == null ? "—" : `${money(Number(preview.txMetadata.transactionFeeLamports) / 1_000_000_000, 6)} SOL`}</strong></div>
            <div><span className="muted tiny">Account rent estimate</span><strong>{preview.txMetadata?.accountRentLamports == null ? "—" : `${money(Number(preview.txMetadata.accountRentLamports) / 1_000_000_000, 6)} SOL`}</strong></div>
          </div>
          {(takeProfit || stopLoss) && <p className="sandbox-footnote">Protective exits requested: {takeProfit ? `TP ${usd(Number(takeProfit))}` : ""}{takeProfit && stopLoss ? " · " : ""}{stopLoss ? `SL ${usd(Number(stopLoss))}` : ""}. Confirm they are on the correct side of the current market price.</p>}
        </div>
      )}
      <p className="sandbox-footnote" role="status" aria-live="polite">{status}</p>
      {txSignature && <p className="sandbox-footnote"><a href={`https://solscan.io/tx/${txSignature}`} target="_blank" rel="noreferrer">View confirmed transaction on Solscan</a></p>}
      <p className="sandbox-footnote">This is a real Solana mainnet transaction, not a paper order. The quote is unsigned; nothing is sent until you press “Sign & submit in wallet” and approve it in your wallet. You need sufficient USDC collateral and SOL for network fees. Verify the market, side, leverage, liquidation price and fees before signing.</p>
      {!canSign && walletAddress && <p className="sandbox-footnote">Your connected wallet is read-only here. Reconnect using a Wallet Standard-compatible Solana wallet with mainnet transaction signing to enable this order flow.</p>}
    </section>
  );
}

function JupiterPositionCloseControl({ solanaWallet, position, onSubmitted = () => {} }) {
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const walletAddress = solanaWallet?.address || "";
  const signingFeature = solanaWallet?.wallet?.features?.["solana:signAndSendTransaction"];
  const canSign = Boolean(walletAddress && solanaWallet?.account && signingFeature?.signAndSendTransaction);

  async function buildClose() {
    if (!walletAddress || !position.positionPubkey) return;
    setBusy(true);
    setPreview(null);
    setStatus("Preparing a full-position close quote…");
    try {
      const response = await apiFetch(`${API_BASE}/api/solana/jupiter/close-position`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress, positionPubkey: position.positionPubkey }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Jupiter could not quote this close.");
      setPreview(payload);
      setStatus("Close quote ready · no transaction submitted.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not prepare close.");
    } finally {
      setBusy(false);
    }
  }

  async function signClose() {
    if (!preview?.serializedTxBase64 || !canSign) return;
    setBusy(true);
    setStatus("Waiting for wallet approval to close the entire position…");
    try {
      const binary = atob(preview.serializedTxBase64);
      const transaction = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const outputs = await signingFeature.signAndSendTransaction({
        account: solanaWallet.account,
        chain: "solana:mainnet",
        transaction,
        options: { commitment: "confirmed" },
      });
      const result = Array.isArray(outputs) ? outputs[0] : outputs;
      const rawSignature = result?.signature;
      const signature = typeof rawSignature === "string" ? rawSignature : rawSignature ? encodeSolanaBase58(rawSignature) : "";
      if (!signature) throw new Error("The wallet did not return a transaction signature.");
      setPreview(null);
      setStatus(`Close submitted · ${signature}`);
      onSubmitted(signature);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The wallet did not submit the close transaction.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 6, minWidth: 150 }}>
      {!preview ? (
        <button type="button" className="button button-secondary" disabled={!canSign || busy || !position.positionPubkey} onClick={buildClose}>{busy ? "Preparing…" : "Close position"}</button>
      ) : (
        <>
          <span className="muted tiny">Full close · receive USDC</span>
          <strong className="tiny">Est. transfer {preview.quote?.transferAmountUsd == null ? "—" : usd(preview.quote.transferAmountUsd)}</strong>
          <span className="muted tiny">Close fee {preview.quote?.closeFeeUsd == null ? "—" : usd(preview.quote.closeFeeUsd)} · impact {preview.quote?.priceImpactFeeUsd == null ? "—" : usd(preview.quote.priceImpactFeeUsd)}</span>
          <button type="button" className="button button-primary" disabled={!canSign || busy} onClick={signClose}>{busy ? "Waiting…" : "Confirm close in wallet"}</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
        </>
      )}
      {status && <span className="muted tiny" role="status">{status}</span>}
    </div>
  );
}

function JupiterPerpsWorkspace({ solanaWallet }) {
  const walletAddress = solanaWallet?.address || "";
  const [markets, setMarkets] = useState([]);
  const [marketStatus, setMarketStatus] = useState("Loading Jupiter Perps markets…");
  const [positions, setPositions] = useState([]);
  const [positionsStatus, setPositionsStatus] = useState("Connect a Solana wallet to load its Jupiter positions.");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function loadMarkets() {
      try {
        const response = await apiFetch(`${API_BASE}/api/solana/jupiter/markets`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Jupiter Perps market request failed.");
        if (cancelled) return;
        setMarkets(Array.isArray(payload.markets) ? payload.markets : []);
        setMarketStatus(payload.errors?.length ? `Partial data · ${payload.errors.join(" · ")}` : "Jupiter Perps · Solana mainnet");
        setUpdatedAt(new Date());
      } catch (error) {
        if (!cancelled) setMarketStatus(error instanceof Error ? error.message : "Jupiter Perps data unavailable.");
      }
    }
    loadMarkets();
    const timer = setInterval(loadMarkets, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!walletAddress) {
      setPositions([]);
      setPositionsStatus("Connect a Solana wallet to load its Jupiter positions.");
      return undefined;
    }
    async function loadPositions() {
      try {
        const query = new URLSearchParams({ walletAddress });
        const response = await apiFetch(`${API_BASE}/api/solana/jupiter/positions?${query}`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Could not load Jupiter positions.");
        if (cancelled) return;
        setPositions(Array.isArray(payload.positions) ? payload.positions : []);
        setPositionsStatus(`Wallet positions · ${payload.count ?? 0} open`);
      } catch (error) {
        if (!cancelled) setPositionsStatus(error instanceof Error ? error.message : "Wallet positions unavailable.");
      }
    }
    loadPositions();
    const timer = setInterval(loadPositions, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [walletAddress, refreshNonce]);

  return (
    <section className="panel sandbox-orders-panel" style={{ marginBottom: 18 }}>
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">SOLANA-NATIVE PERPETUALS</div><h2>Jupiter Perps</h2></div>
        <span className="sandbox-muted-pill">{marketStatus}</span>
      </div>
      <div className="sandbox-home-markets">
        {markets.map((market) => (
          <article className="sandbox-home-market" key={market.mint} style={{ cursor: "default" }}>
            <TokenIcon asset={market.asset} size={32} />
            <span className="sandbox-market-tab-copy"><strong>{market.asset}-PERP</strong><span>Jupiter · Solana mainnet</span></span>
            <span className="sandbox-market-tab-price">{market.price == null ? "—" : usd(market.price)}<small className={Number(market.priceChange24h) >= 0 ? "positive" : "negative"}>{market.priceChange24h == null ? "24h unavailable" : `${Number(market.priceChange24h) >= 0 ? "+" : ""}${money(market.priceChange24h, 2)}% · 24h`}</small></span>
            <span className="muted tiny">Vol {market.volume24h == null ? "—" : usd(market.volume24h)}</span>
          </article>
        ))}
        {!markets.length && <p className="muted small">{marketStatus}</p>}
      </div>
      <JupiterPerpsOrderTicket solanaWallet={solanaWallet} onSubmitted={() => setRefreshNonce((value) => value + 1)} />
      <div className="sandbox-section-heading" style={{ marginTop: 18 }}>
        <div><div className="eyebrow">CONNECTED WALLET</div><h3>Jupiter positions</h3></div>
        <span className="sandbox-muted-pill">{positionsStatus}</span>
      </div>
      {walletAddress && positions.length > 0 ? (
        <div className="sandbox-table-wrap">
          <table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Liquidation</th><th>Leverage</th><th>Net PnL</th><th>TP / SL</th><th>Action</th></tr></thead>
            <tbody>{positions.map((position) => <tr key={position.positionPubkey || `${position.asset}-${position.side}`}>
              <td>{position.asset}-PERP</td><td className={position.side === "long" ? "positive" : "negative"}>{position.side}</td>
              <td>{position.sizeUsd == null ? "—" : usd(position.sizeUsd)}</td><td>{position.entryPriceUsd == null ? "—" : usd(position.entryPriceUsd)}</td>
              <td>{position.markPriceUsd == null ? "—" : usd(position.markPriceUsd)}</td><td>{position.liquidationPriceUsd == null ? "—" : usd(position.liquidationPriceUsd)}</td>
              <td>{position.leverage == null ? "—" : `${money(position.leverage, 2)}x`}</td><td className={Number(position.pnlAfterFeesUsd) >= 0 ? "positive" : "negative"}>{position.pnlAfterFeesUsd == null ? "—" : usd(position.pnlAfterFeesUsd)}</td><td>{position.tpslRequests?.length ? position.tpslRequests.map((request, index) => <span key={index}>{request.requestType.toUpperCase()} {request.triggerPriceUsd == null ? "—" : usd(request.triggerPriceUsd)}{index < position.tpslRequests.length - 1 ? " · " : ""}</span>) : "—"}</td><td><JupiterPositionCloseControl solanaWallet={solanaWallet} position={position} onSubmitted={() => setRefreshNonce((value) => value + 1)} /></td>
            </tr>)}</tbody>
          </table>
        </div>
      ) : <p className="muted small">{walletAddress ? positionsStatus : "Connect your Solana wallet above to inspect Jupiter Perps positions. This is read-only; it does not request a signature."}</p>}
      <p className="sandbox-footnote">Market statistics and wallet positions are sourced from Jupiter Perps. Position reads are public; live order signing is handled only by the explicit wallet-confirmation flow above. {updatedAt ? `Updated ${updatedAt.toLocaleTimeString()}.` : ""}</p>
    </section>
  );
}

function TradePage({ account, setAccount, prices, priceStatus, valuation = null, solanaWallet = null }) {
  const [asset, setAsset] = useState('SOL')
  const [marketSearch, setMarketSearch] = useState('')
  const [side, setSide] = useState('LONG')
  const [orderType, setOrderType] = useState('MARKET')
  const [size, setSize] = useState('1')
  const [leverage, setLeverage] = useState('3')
  const [limitPrice, setLimitPrice] = useState('')
  const [takeProfit, setTakeProfit] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [notice, setNotice] = useState(null)
  const market = prices[asset]
  const price = Number(market?.price)
  const quantity = Number(size)
  const selectedLeverage = Number(leverage)
  const plannedEntry = orderType === 'LIMIT' ? Number(limitPrice) : price
  const validationEntry = orderType === 'LIMIT' && ((side === 'LONG' && plannedEntry >= price) || (side === 'SHORT' && plannedEntry <= price)) ? price : plannedEntry
  const notional = quantity * validationEntry
  const margin = selectedLeverage > 0 ? notional / selectedLeverage : Infinity
  const fee = notional * SANDBOX_FEE_RATE
  const marginAvailable = availableMargin(account)

  useEffect(() => {
    if (market?.price && (!limitPrice || Number(limitPrice) <= 0)) setLimitPrice(String(market.price))
  }, [asset, market?.price, limitPrice])

  useEffect(() => {
    if (!market?.price) return
    const mark = Number(market.price)
    setTakeProfit((current) => current || String(side === 'LONG' ? mark * 1.03 : mark * 0.97))
    setStopLoss((current) => current || String(side === 'LONG' ? mark * 0.98 : mark * 1.02))
  }, [asset, market?.price, side])

  const numericTP = Number(takeProfit)
  const numericSL = Number(stopLoss)
  const levelsValid = side === 'LONG'
    ? numericTP > validationEntry && numericSL < validationEntry
    : numericTP < validationEntry && numericSL > validationEntry
  const validationMessage = !Number.isFinite(quantity) || quantity <= 0
    ? 'Enter a position size greater than zero.'
    : !Number.isFinite(price) || price <= 0
      ? 'Wait for a reference price before trading.'
      : !Number.isFinite(selectedLeverage) || selectedLeverage < 1 || selectedLeverage > 10
        ? 'Choose leverage from 1x to 10x.'
        : orderType === 'LIMIT' && (!Number.isFinite(Number(limitPrice)) || Number(limitPrice) <= 0)
          ? 'Enter a valid limit price.'
          : !levelsValid || !Number.isFinite(numericTP) || !Number.isFinite(numericSL) || numericTP <= 0 || numericSL <= 0
            ? side === 'LONG' ? 'For a long, take-profit must be above entry and stop-loss below entry.' : 'For a short, take-profit must be below entry and stop-loss above entry.'
            : margin + fee > marginAvailable
              ? `Not enough available test USDC margin. Available: ${usd(Math.max(0, marginAvailable))}.`
              : ''

  function recordOpenPosition({ entryPrice, isLimit = false, orderId = null }) {
    const positionId = newId()
    const notionalValue = quantity * entryPrice
    const requiredMargin = notionalValue / selectedLeverage
    const openFee = notionalValue * SANDBOX_FEE_RATE
    const createdAt = nowIso()
    const position = makePosition({ id: positionId, asset, side, quantity, entryPrice, leverage: selectedLeverage, takeProfit: numericTP, stopLoss: numericSL, margin: requiredMargin, createdAt })
    setAccount((previous) => ({
      ...previous,
      balances: { ...previous.balances, USDC: Number(previous.balances.USDC || 0) - requiredMargin - openFee },
      positions: [position, ...previous.positions],
      orders: orderId ? previous.orders.map((order) => order.id === orderId ? { ...order, status: 'FILLED', filledAt: createdAt, filledPrice: entryPrice } : order) : previous.orders,
      fills: [{ id: newId(), asset, pair: `${asset}-PERP`, side: `OPEN ${side}`, type: isLimit ? 'LIMIT' : 'MARKET', quantity, price: entryPrice, notional: notionalValue, fee: openFee, createdAt, status: 'FILLED', leverage: selectedLeverage }, ...previous.fills].slice(0, 200),
    }))
    setNotice({ kind: 'success', text: `${side} ${tokenAmount(quantity)} ${asset}-PERP opened at ${usd(entryPrice)} · ${selectedLeverage}x · margin ${usd(requiredMargin)} · fee ${usd(openFee)}.` })
  }

  async function submitServerOrder(type, plannedPrice) {
    try {
      const response = await apiFetch(`${API_BASE}/api/simulation/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue: PAPER_VENUE, symbol: `${asset}-USD`, side: side === 'LONG' ? 'buy' : 'sell', size: quantity, orderType: type, ...(type === 'limit' ? { limitPrice: plannedPrice } : {}), leverage: selectedLeverage, takeProfit: numericTP, stopLoss: numericSL, assumedFeeBps: 5 }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `Paper order failed (HTTP ${response.status}).`)
      if (payload.account) setAccount(payload.account)
      setNotice({ kind: 'success', text: payload.status === 'OPEN'
        ? `${side} limit order resting at ${usd(plannedPrice)}. Margin is reserved in your server account.`
        : `${side} ${tokenAmount(payload.filledSize)} ${asset}-PERP simulated on ${payload.venue} at ${usd(payload.averageFillPrice)}. Fee ${usd(payload.fee)}. Server ledger updated.` })
    } catch (requestError) {
      setNotice({ kind: 'error', text: requestError instanceof Error ? requestError.message : 'Could not submit the server paper order.' })
    }
  }

  async function submitOrder(event) {
    event.preventDefault()
    if (validationMessage) { setNotice({ kind: 'error', text: validationMessage }); return }
    const planned = orderType === 'MARKET' ? price : Number(limitPrice)
    const isPassiveLimit = orderType === 'LIMIT' && ((side === 'LONG' && planned < price) || (side === 'SHORT' && planned > price))
    if (isPassiveLimit) return submitServerOrder('limit', planned)
    return submitServerOrder(orderType.toLowerCase(), planned)
  }

  async function closePosition(position, reason = 'MANUAL CLOSE') {
    try {
      const response = await apiFetch(`${API_BASE}/api/simulation/positions/${encodeURIComponent(position.id)}/close`, { method: 'POST' })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `Position close failed (HTTP ${response.status}).`)
      if (payload.account) setAccount(payload.account)
      setNotice({ kind: 'success', text: `${position.asset}-PERP ${payload.remainingSize > 0 ? 'partially closed' : 'closed'}. Realized PnL ${payload.realizedPnl >= 0 ? '+' : ''}${usd(payload.realizedPnl)} · fee ${usd(payload.fee)}. Server ledger updated.` })
    } catch (requestError) {
      setNotice({ kind: 'error', text: requestError instanceof Error ? requestError.message : 'Could not close the server paper position.' })
    }
  }

  async function cancelOrder(order) {
    try {
      const response = await apiFetch(`${API_BASE}/api/simulation/orders/${encodeURIComponent(order.id)}/cancel`, { method: 'POST' })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `Cancel failed (HTTP ${response.status}).`)
      if (payload.account) setAccount(payload.account)
      setNotice({ kind: 'success', text: `Limit order ${order.id.slice(-6)} cancelled. Reserved margin released.` })
    } catch (requestError) {
      setNotice({ kind: 'error', text: requestError instanceof Error ? requestError.message : 'Could not cancel the server paper order.' })
    }
  }

  const openOrders = account.orders.filter((order) => order.status === 'OPEN')
  const positions = account.positions
  const recentFills = account.fills.slice(0, 5)

  return (
    <div className="page-stack sandbox-page">
      <section className="welcome-row"><div><div className="eyebrow">ARRAKIS PERPETUALS TERMINAL</div><h1>Trade<span className="accent-period">.</span></h1><p className="muted">Use sandbox simulation or connect a Solana wallet for supported live venue orders. Live execution is venue-specific and requires explicit wallet approval.</p></div><div className="sandbox-status"><span className="sandbox-status-dot" /> LIVE VENUES + SANDBOX <span className="sandbox-muted-pill">{priceStatus}</span></div></section>

      <>
      <SolanaMarketExplorer />
      <PhoenixPerpsWorkspace solanaWallet={solanaWallet} />
      <VelocityPerpsWorkspace />
      <PacificaPerpsWorkspace solanaWallet={solanaWallet} />
      <JupiterPerpsWorkspace solanaWallet={solanaWallet} />
      <div className="sandbox-market-search" style={{ marginBottom: 10 }}>
        <input type="search" value={marketSearch} onChange={(event) => setMarketSearch(event.target.value)} placeholder="Search BTC, ETH, SOL or BNB…" aria-label="Search perpetual markets" style={{ width: "100%", maxWidth: 420 }} />
      </div>
      <div className="sandbox-market-tabs" aria-label="Choose perpetual market">
        {Object.keys(MARKET_ASSETS).filter((symbol) => `${symbol} ${MARKET_ASSETS[symbol].name}`.toLowerCase().includes(marketSearch.trim().toLowerCase())).map((symbol) => <button key={symbol} type="button" className={asset === symbol ? 'sandbox-market-tab active' : 'sandbox-market-tab'} onClick={() => { setAsset(symbol); setNotice(null); setLimitPrice(String(prices[symbol]?.price || '')); setTakeProfit(''); setStopLoss(''); }}><TokenIcon asset={symbol} size={36} /><span className="sandbox-market-tab-copy"><strong>{symbol}-PERP</strong><span>{MARKET_ASSETS[symbol].name} perpetual</span></span><span className="sandbox-market-tab-price">{prices[symbol]?.price ? usd(prices[symbol].price) : '—'}<small className={Number(prices[symbol]?.change24h) >= 0 ? 'positive' : 'negative'}>{prices[symbol] ? `${Number(prices[symbol].change24h) >= 0 ? '+' : ''}${money(prices[symbol].change24h, 2)}%` : 'Loading'}</small></span></button>)}
      </div>

      <div className="sandbox-terminal-grid">
        <div className="sandbox-terminal-main">
          <section className="panel sandbox-chart-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">PERPETUAL REFERENCE</div><h2>{MARKET_ASSETS[asset].name} / USDC</h2></div><div className="sandbox-market-head-price"><strong>{prices[asset]?.price ? usd(prices[asset].price) : '—'}</strong><span className={Number(prices[asset]?.change24h) >= 0 ? 'positive' : 'negative'}>{prices[asset] ? `${Number(prices[asset].change24h) >= 0 ? '+' : ''}${money(prices[asset].change24h, 2)}% 24h` : priceStatus}</span></div></div><SolChart asset={asset} /></section>
          <OrderBookPanel asset={asset} />
        </div>

        <aside className="panel sandbox-order-ticket">
          <div className="sandbox-section-heading"><div><div className="eyebrow">ORDER TICKET</div><h2>Open a position</h2></div><span className="sandbox-muted-pill">Test USDC</span></div>
          <div className="sandbox-side-switch"><button type="button" className={side === 'LONG' ? 'buy active' : 'buy'} onClick={() => { setSide('LONG'); setNotice(null); setTakeProfit(price ? String(price * 1.03) : ''); setStopLoss(price ? String(price * 0.98) : ''); }}>Long</button><button type="button" className={side === 'SHORT' ? 'sell active' : 'sell'} onClick={() => { setSide('SHORT'); setNotice(null); setTakeProfit(price ? String(price * 0.97) : ''); setStopLoss(price ? String(price * 1.02) : ''); }}>Short</button></div>
          <div className="sandbox-order-types"><button type="button" className={orderType === 'MARKET' ? 'active' : ''} onClick={() => { setOrderType('MARKET'); setNotice(null); }}>Market</button><button type="button" className={orderType === 'LIMIT' ? 'active' : ''} onClick={() => { setOrderType('LIMIT'); setLimitPrice(String(price || '')); setNotice(null); }}>Limit</button></div>
          <form onSubmit={submitOrder} className="sandbox-order-form">
            <label className="field-label">Position size ({asset})<input type="number" min="0.000001" step="any" value={size} onChange={(event) => setSize(event.target.value)} /></label>
            {orderType === 'LIMIT' && <label className="field-label">Limit price (USDC)<input type="number" min="0.000001" step="any" value={limitPrice} onChange={(event) => setLimitPrice(event.target.value)} /></label>}
            <label className="field-label">Leverage<select value={leverage} onChange={(event) => setLeverage(event.target.value)}>{['1', '2', '3', '5', '10'].map((value) => <option key={value} value={value}>{value}x</option>)}</select></label>
            <div className="sandbox-size-chips">{(asset === 'ETH' ? ['0.01', '0.1', '0.5', '1'] : asset === 'SOL' ? ['0.1', '1', '5', '10'] : ['0.1', '1', '5', '10']).map((amount) => <button key={amount} type="button" onClick={() => setSize(amount)}>{amount}</button>)}</div>
            <label className="field-label">Take-profit (USDC)<input type="number" min="0.000001" step="any" value={takeProfit} onChange={(event) => setTakeProfit(event.target.value)} /></label>
            <label className="field-label">Stop-loss (USDC)<input type="number" min="0.000001" step="any" value={stopLoss} onChange={(event) => setStopLoss(event.target.value)} /></label>
            <div className="sandbox-estimate-lines"><div><span>Available margin</span><strong>{usd(Math.max(0, marginAvailable))}</strong></div><div><span>Reference price</span><strong>{price > 0 ? usd(price) : '—'}</strong></div><div><span>Position notional</span><strong>{Number.isFinite(notional) && notional > 0 ? usd(notional) : '—'}</strong></div><div><span>Initial margin</span><strong>{Number.isFinite(margin) && margin > 0 ? usd(margin) : '—'} · {leverage}x</strong></div><div><span>Open fee (0.05%)</span><strong>{Number.isFinite(fee) && fee > 0 ? usd(fee) : '—'}</strong></div></div>
            {validationMessage && <p className="sandbox-validation">{validationMessage}</p>}
            <button type="submit" className={`button button-full sandbox-submit ${side === 'LONG' ? 'buy' : 'sell'}`} disabled={!market?.price}>{orderType === 'LIMIT' ? 'Place limit' : 'Open'} {side === 'LONG' ? 'Long' : 'Short'} {asset}</button>
            {notice && <p role="status" className={`sandbox-notice ${notice.kind}`}>{notice.text}</p>}
          </form>
          <div className="sandbox-risk-note"><strong>Sandbox settlement</strong><p>Test orders open simulated perpetual positions using your test USDC. TP/SL triggers use executable bid/ask prices and remain queued for automatic close retries if liquidity is unavailable. No real assets or blockchain transactions are involved.</p></div>
        </aside>
      </div>

      <section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">POSITION MANAGEMENT</div><h2>Open positions <span className="sandbox-count">{positions.length}</span></h2></div></div>
        {positions.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Leverage</th><th>Margin</th><th>Unrealized PnL</th><th>TP / SL</th><th /></tr></thead><tbody>{positions.map((position) => { const serverPosition = valuation?.positions?.find((entry) => entry.id === position.id); const priced = serverPosition?.status === 'priced'; const pnl = priced ? serverPosition.unrealizedPnl : null; return <tr key={position.id}><td><span className="sandbox-asset-cell"><TokenIcon asset={position.asset} size={22} />{position.asset}-PERP</span></td><td className={position.side === 'LONG' ? 'positive' : 'negative'}>{position.side}</td><td>{tokenAmount(position.quantity)} {position.asset}</td><td>{usd(position.entryPrice)}</td><td>{priced ? usd(serverPosition.markPrice) : 'Mark unavailable'}</td><td>{position.leverage}x</td><td>{usd(position.margin)}</td><td className={priced ? (pnl >= 0 ? 'positive' : 'negative') : 'muted'}>{priced ? `${pnl >= 0 ? '+' : ''}${usd(pnl)}` : (serverPosition?.reason ?? 'Unpriced')}</td><td>{position.protectiveStatus === 'TRIGGERED_PENDING_CLOSE' ? <span className="sandbox-filled-tag">{position.protectiveTriggerKind === 'STOP_LOSS' ? 'Stop-loss triggered · closing' : 'Take-profit triggered · closing'}</span> : <>{position.takeProfit ? usd(position.takeProfit) : '—'} / {position.stopLoss ? usd(position.stopLoss) : '—'}</>}</td><td><button type="button" className="sandbox-cancel-button" onClick={() => closePosition(position)}>Close</button></td></tr>})}</tbody></table></div> : <div className="sandbox-empty-state"><strong>No open positions</strong><p>Choose ETH, SOL or BNB above and open a test long or short. Positions and PnL will appear here.</p></div>}
      </section>

      <section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">ORDER MANAGEMENT</div><h2>Open orders <span className="sandbox-count">{openOrders.length}</span></h2></div></div>{openOrders.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Direction</th><th>Size</th><th>Limit</th><th>Leverage</th><th>Reserved margin</th><th /></tr></thead><tbody>{openOrders.map((order) => <tr key={order.id}><td><span className="sandbox-asset-cell"><TokenIcon asset={order.asset} size={22} />{order.asset}-PERP</span></td><td>{order.side}</td><td>{tokenAmount(order.quantity)} {order.asset}</td><td>{usd(order.limitPrice)}</td><td>{order.leverage}x</td><td>{usd(Number(order.reservedMargin || 0) + Number(order.reservedFee || 0))}</td><td><button type="button" className="sandbox-cancel-button" onClick={() => cancelOrder(order)}>Cancel</button></td></tr>)}</tbody></table></div> : <div className="sandbox-empty-state"><strong>No open orders</strong><p>Non-marketable limit orders will stay here until the reference price reaches your limit or you cancel.</p></div>}</section>

      <section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">RECENT ACTIVITY</div><h2>Trade history</h2></div><span className="sandbox-muted-pill">Server ledger</span></div>{recentFills.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Market</th><th>Event</th><th>Amount</th><th>Price</th><th>Fee</th><th>Realized PnL</th></tr></thead><tbody>{recentFills.map((fill) => <tr key={fill.id}><td>{shortTime(fill.createdAt)}</td><td>{fill.pair || `${fill.asset || 'TEST'}-PERP`}</td><td>{fill.side || fill.event || '—'}</td><td>{fill.quantity ? `${tokenAmount(fill.quantity)} ${fill.asset}` : '—'}</td><td>{fill.price ? usd(fill.price) : '—'}</td><td>{fill.fee != null ? usd(fill.fee) : '—'}</td><td className={Number(fill.pnl || 0) >= 0 ? 'positive' : 'negative'}>{fill.pnl != null ? `${Number(fill.pnl) >= 0 ? '+' : ''}${usd(fill.pnl)}` : '—'}</td></tr>)}</tbody></table></div> : <div className="sandbox-empty-state"><strong>No trades yet</strong><p>Position opens, closes and test-fund claims will be recorded here.</p></div>}</section>
      </>
    </div>
  )
}


function AssistantConsole({ account, prices, priceStatus, data, accountConfirmed = false }) {
  const quickPrompts = [
    'Analyze current SOL market context and identify risks before a simulated trade.',
    'Assess the risk of a hypothetical 10 SOL long and explain what data is missing.',
    'Review my current sandbox positions, available margin and portfolio exposure.',
    'Summarize recent sandbox activity and explain what the results can and cannot tell me.',
  ]
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const [statusChecked, setStatusChecked] = useState(false)
  const [error, setError] = useState('')
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content: 'I’m ARRAKIS Analyst. Ask me to analyze market context, assess a hypothetical trade, inspect risk flags, or review your sandbox activity. I use read-only analysis tools and explain the evidence. I never place trades.',
    },
  ])
  const transcriptRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    async function checkAssistant() {
      try {
        const response = await apiFetch(`${API_BASE}/api/assistant/status`)
        const payload = await response.json().catch(() => ({}))
        if (!cancelled && response.ok) setStatus(payload)
      } catch {
        // The chat request itself will give a clearer connection error if the backend is offline.
      } finally {
        if (!cancelled) setStatusChecked(true)
      }
    }
    checkAssistant()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const node = transcriptRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, busy])

  function getAnswer(payload) {
    if (typeof payload === 'string') return payload
    const candidates = [payload?.answer, payload?.response, payload?.text, payload?.outputText, payload?.result?.answer, payload?.result?.text, payload?.data?.answer]
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate
      if (candidate && typeof candidate === 'object') {
        const nested = candidate.text || candidate.content || candidate.message
        if (typeof nested === 'string' && nested.trim()) return nested
      }
    }
    if (typeof payload?.message === 'string' && payload.message.trim()) return payload.message
    return ''
  }

  async function sendMessage(value) {
    const text = String(value || input).trim()
    if (!text || busy) return
    setInput('')
    setError('')
    setMessages((previous) => [...previous, { role: 'user', content: text }])
    setBusy(true)
    // Only send account context when the server account is confirmed. Fallback
    // or stale balances must never reach the assistant as if they were current.
    const safeAccount = accountConfirmed ? {
      balances: account.balances,
      openPositions: (account.positions || []).map((position) => ({
        asset: position.asset, side: position.side, quantity: position.quantity,
        entryPrice: position.entryPrice, leverage: position.leverage,
        margin: position.margin, takeProfit: position.takeProfit, stopLoss: position.stopLoss,
      })),
      pendingOrders: (account.orders || []).filter((order) => order.status === 'OPEN').map((order) => ({
        asset: order.asset, side: order.side, quantity: order.quantity,
        limitPrice: order.limitPrice, leverage: order.leverage,
      })),
      recentActivity: (account.fills || []).slice(0, 8).map((fill) => ({
        pair: fill.pair, side: fill.side || fill.event, quantity: fill.quantity,
        price: fill.price, pnl: fill.pnl, createdAt: fill.createdAt,
      })),
    } : null
    const conversationHistory = messages.slice(-8)
      .filter((message) => message && (message.role === 'user' || message.role === 'assistant'))
      .map((message) => ({ role: message.role, content: String(message.content || '').slice(0, 3000) }))
    const context = {
      mode: 'ARRAKIS sandbox is the only trading mode in this release. Orders, positions, swaps and test balances are simulated in the authenticated server-side tester account. Market prices are public reference data. The assistant is read-only and must not place orders.',
      priceStatus,
      marketReferences: Object.fromEntries(['BTC', 'ETH', 'SOL', 'BNB'].map((asset) => [asset, prices[asset] || null])),
      adapterMetrics: {
        marketPrice: data?.marketPrice ?? null,
        marketStatus: data?.marketStatus ?? 'unknown',
        fundingRate: data?.fundingRate ?? null,
        openInterest: data?.openInterest ?? null,
      },
      account: safeAccount,
      accountContext: safeAccount ? 'confirmed' : 'unavailable',
    }
    try {
      const response = await apiFetch(`${API_BASE}/api/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          question: text,
          prompt: text,
          messages: conversationHistory,
          conversation: conversationHistory,
          history: conversationHistory,
          context,
        }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        const detail = payload.error || payload.message || payload.details || `Assistant API returned HTTP ${response.status}.`
        throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
      }
      const answer = getAnswer(payload)
      if (!answer) throw new Error('The assistant endpoint responded, but no answer text was found in its response. Check the /api/assistant response shape.')
      setMessages((previous) => [...previous, {
        role: 'assistant', content: answer,
        toolsUsed: Array.isArray(payload.toolsUsed) ? payload.toolsUsed : (Array.isArray(payload.toolCalls) ? payload.toolCalls : []),
        provider: payload.provider, model: payload.model,
        decisionReadiness: payload.decisionReadiness,
      }])
      if (payload.provider || payload.model || payload.configured != null) {
        setStatus((previous) => ({ ...(previous || {}), ...payload }))
      }
    } catch (requestError) {
      const reason = requestError instanceof Error ? requestError.message : 'Unknown assistant error.'
      setError(reason)
      setMessages((previous) => [...previous, {
        role: 'assistant',
        content: `I couldn’t complete that request. ${reason}\n\nCheck that the ARRAKIS backend is running and that its AI provider is configured in server/.env. The API key must stay on the backend, never in frontend files.`,
        isError: true,
      }])
    } finally {
      setBusy(false)
    }
  }

  const setupRequired = status?.configured === false || status?.ready === false
  const statusLabel = setupRequired ? 'SETUP REQUIRED' : (status?.configured || status?.ready ? 'AI CONNECTED' : (statusChecked ? 'BACKEND CHECK' : 'CONNECTING'))

  return (
    <section className="panel arrakis-ai-console">
      <div className="sandbox-section-heading">
        <div><div className="eyebrow">ANALYST CONSOLE</div><h2>Ask ARRAKIS<span className="accent-period">.</span></h2></div>
        <span className={`ai-status-pill ${setupRequired ? 'needs-setup' : ((status?.configured || status?.ready) ? 'connected' : '')}`}>{statusLabel}</span>
      </div>
      {setupRequired && <div className="ai-setup-notice"><strong>Connect the language model</strong><p>Configure your provider in <code>server/.env</code> and restart the backend. Keep the API key on the server; never put it in frontend files or Vite environment variables. Without a key, the rest of ARRAKIS can continue to work.</p></div>}
      <div className="ai-intro-card"><div className="eyebrow">ARRAKIS ANALYST</div><p>I can help compare venue data, assess a hypothetical trade, examine risk flags and summarize saved analysis. I use ARRAKIS’s analysis tools where available and explain the evidence. I cannot execute or approve trades.</p></div>
      <div className="ai-quick-prompts" aria-label="Example analyst questions">
        {quickPrompts.map((prompt) => <button type="button" key={prompt} disabled={busy} onClick={() => sendMessage(prompt)}>{prompt}</button>)}
      </div>
      <div className="ai-transcript" ref={transcriptRef} aria-live="polite">
        {messages.map((message, index) => <article key={`${message.role}-${index}`} className={`ai-message ${message.role === 'user' ? 'user-message' : 'assistant-message'} ${message.isError ? 'error-message' : ''}`}>
          <div className="ai-message-label">{message.role === 'user' ? 'YOU' : 'ARRAKIS ANALYST'}</div>
          <div className="ai-message-content">{message.content}</div>
          {!!message.toolsUsed?.length && <div className="ai-tools-used"><span>Analysis tools</span>{message.toolsUsed.map((tool, toolIndex) => <code key={`${tool}-${toolIndex}`}>{typeof tool === 'string' ? tool : (tool.name || tool.toolName || 'analysis tool')}</code>)}</div>}
          {(message.provider || message.model) && <div className="ai-model-meta">{[message.provider, message.model].filter(Boolean).join(' · ')}</div>}
        </article>)}
        {busy && <article className="ai-message assistant-message"><div className="ai-message-label">ARRAKIS ANALYST</div><div className="ai-pending-dots">Analyzing current context and available evidence…</div></article>}
      </div>
      {error && <p className="ai-inline-error" role="status">Last request failed: {error}</p>}
      <form className="ai-composer" onSubmit={(event) => { event.preventDefault(); sendMessage(input) }}>
        <label htmlFor="arrakis-ai-question">Message</label>
        <textarea id="arrakis-ai-question" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask about venue comparisons, risk flags, liquidity or historical replay…" rows={3} disabled={busy} />
        <div className="ai-composer-footer"><span>Read-only analysis · No trade execution</span><button type="submit" className="button button-primary" disabled={busy || !input.trim()}>{busy ? 'Analyzing…' : 'Ask Analyst ↗'}</button></div>
      </form>
      <p className="sandbox-footnote">Analysis uses the configured ARRAKIS backend and its available read-only tools. Sandbox balances and simulated trades are supplied as context only; the assistant cannot sign transactions or execute orders.</p>
    </section>
  )
}

function FoundationPage({ page, data, account, setAccount, prices, onNavigate, accountConfirmed = false, valuation = null }) {
  const [swapFrom, setSwapFrom] = useState('USDC')
  const [swapTo, setSwapTo] = useState('SOL')
  const [swapAmount, setSwapAmount] = useState('100')
  const [swapNotice, setSwapNotice] = useState(null)
  const configs = {
    overview: { eyebrow: 'YOUR WORKSPACE', title: 'Overview', description: 'Your simulated exchange workspace for checking markets, trading test assets and tracking your account.' },
    swap: { eyebrow: 'ASSET CONVERSION', title: 'Swap', description: 'Convert between test assets using live market references and sandbox settlement.' },
    portfolio: { eyebrow: 'YOUR EXPOSURE', title: 'Portfolio', description: 'Your balances, pending orders and completed activity in one account.' },
    intelligence: { eyebrow: 'MARKET CONTEXT', title: 'Intelligence', description: 'Reference metrics from connected ARRAKIS market adapters.' },
  }
  const config = configs[page] || configs.overview
  const equity = valuation?.status === 'complete' ? valuation.equity : null
  const assets = ['USDC', 'BTC', 'ETH', 'SOL', 'BNB']
  const pending = account.orders.filter((order) => order.status === 'OPEN')

  async function executeSwap(event) {
    event.preventDefault()
    const amount = Number(swapAmount)
    const fromPrice = Number(prices[swapFrom]?.price ?? (swapFrom === 'USDC' ? 1 : 0))
    const toPrice = Number(prices[swapTo]?.price ?? (swapTo === 'USDC' ? 1 : 0))
    if (swapFrom === swapTo) { setSwapNotice({ kind: 'error', text: 'Choose two different assets.' }); return }
    if (!Number.isFinite(amount) || amount <= 0) { setSwapNotice({ kind: 'error', text: 'Enter an amount greater than zero.' }); return }
    if (!fromPrice || !toPrice) { setSwapNotice({ kind: 'error', text: 'Reference price unavailable. Try again shortly.' }); return }
    if (amount > Number(account.balances[swapFrom] || 0)) { setSwapNotice({ kind: 'error', text: `Insufficient ${swapFrom} test balance.` }); return }
    if (swapFrom === 'USDC' && amount > availableMargin(account)) { setSwapNotice({ kind: 'error', text: `That would use collateral reserved for open positions or limit orders. Available margin: ${usd(Math.max(0, availableMargin(account)))}.` }); return }
    try {
      const response = await apiFetch(`${API_BASE}/api/tester/swap`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: swapFrom, to: swapTo, amount }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `Sandbox swap failed (HTTP ${response.status}).`)
      if (payload.account) setAccount(payload.account)
      setSwapNotice({ kind: 'success', text: `Swapped ${tokenAmount(amount)} ${swapFrom} for approximately ${tokenAmount(payload.quote.received)} ${swapTo}. Fee: ${usd(payload.quote.fee)}. Server ledger updated.` })
    } catch (requestError) {
      setSwapNotice({ kind: 'error', text: requestError instanceof Error ? requestError.message : 'Could not complete the server sandbox swap.' })
    }
  }

  if (page === 'swap') {
    const fromPrice = Number(prices[swapFrom]?.price ?? (swapFrom === 'USDC' ? 1 : 0))
    const toPrice = Number(prices[swapTo]?.price ?? (swapTo === 'USDC' ? 1 : 0))
    const amount = Number(swapAmount)
    const quote = amount > 0 && fromPrice > 0 && toPrice > 0 ? (amount * fromPrice * (1 - SANDBOX_FEE_RATE)) / toPrice : 0
    return <div className="page-stack sandbox-page"><section className="welcome-row"><div><div className="eyebrow">{config.eyebrow}</div><h1>Swap<span className="accent-period">.</span></h1><p className="muted">{config.description}</p></div><span className="tag">SIMULATED ACCOUNT</span></section><div className="sandbox-swap-layout"><section className="panel sandbox-swap-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">CONVERSION</div><h2>Swap test assets</h2></div></div><form onSubmit={executeSwap} className="sandbox-order-form"><label className="field-label">You pay<select value={swapFrom} onChange={(event) => { setSwapFrom(event.target.value); setSwapNotice(null); }}>{assets.map((asset) => <option value={asset} key={asset}>{asset}</option>)}</select></label><label className="field-label">Amount<input type="number" min="0.000001" step="any" value={swapAmount} onChange={(event) => setSwapAmount(event.target.value)} /></label><button type="button" className="sandbox-reverse-button" onClick={() => { setSwapFrom(swapTo); setSwapTo(swapFrom); setSwapNotice(null); }}>↓ Swap direction</button><label className="field-label">You receive<select value={swapTo} onChange={(event) => { setSwapTo(event.target.value); setSwapNotice(null); }}>{assets.map((asset) => <option value={asset} key={asset}>{asset}</option>)}</select></label><div className="sandbox-swap-quote"><div><span>Estimated receive</span><strong>{quote > 0 ? `${tokenAmount(quote)} ${swapTo}` : '—'}</strong></div><div><span>Fee</span><strong>{amount > 0 && fromPrice > 0 ? usd(amount * fromPrice * SANDBOX_FEE_RATE) : '—'}</strong></div><div><span>Rate</span><strong>{fromPrice && toPrice ? `1 ${swapFrom} ≈ ${tokenAmount(fromPrice / toPrice)} ${swapTo}` : '—'}</strong></div><div><span>Settlement</span><strong>ARRAKIS sandbox</strong></div></div><button className="button button-primary button-full sandbox-submit" type="submit">Confirm test swap</button>{swapNotice && <p role="status" className={`sandbox-notice ${swapNotice.kind}`}>{swapNotice.text}</p>}</form><p className="sandbox-footnote">Swaps update your server-side sandbox account using public market reference prices; no wallet signature or blockchain transaction occurs.</p></section><section className="panel sandbox-swap-panel"><div className="eyebrow">ACCOUNT</div><h2>Your test balances</h2>{assets.map((asset) => <div className="sandbox-balance-row" key={asset}><span className="sandbox-balance-asset"><TokenIcon asset={asset} size={24} />{asset}</span><strong>{tokenAmount(account.balances[asset] || 0)}</strong><span>{usd((account.balances[asset] || 0) * (prices[asset]?.price ?? (asset === 'USDC' ? 1 : 0)))}</span></div>)}</section></div></div>
  }

  if (page === 'portfolio') {
    return <div className="page-stack sandbox-page"><section className="welcome-row"><div><div className="eyebrow">{config.eyebrow}</div><h1>Portfolio<span className="accent-period">.</span></h1><p className="muted">{config.description}</p></div><span className="tag">SANDBOX ACCOUNT</span></section><div className="sandbox-portfolio-summary"><article className="panel"><span className="sandbox-label">TOTAL TEST EQUITY</span><strong>{equity == null ? 'Incomplete valuation' : usd(equity)}</strong><span className="sandbox-footnote">{equity == null ? (valuation?.incompleteReasons?.[0] ?? 'Server valuation unavailable') : 'Server valuation · venue marks · spot reference for non-USDC balances'}</span></article><article className="panel"><span className="sandbox-label">OPEN ORDERS</span><strong>{pending.length}</strong><span className="sandbox-footnote">Reserved balances are excluded from available balances</span></article><article className="panel"><span className="sandbox-label">COMPLETED EVENTS</span><strong>{account.fills.length}</strong><span className="sandbox-footnote">Stored in your tester account</span></article></div><section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">PERPETUAL EXPOSURE</div><h2>Open positions</h2></div><button type="button" className="button button-secondary" onClick={() => onNavigate('trade')}>Manage trades</button></div>{account.positions.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Direction</th><th>Size</th><th>Entry</th><th>Mark</th><th>Margin</th><th>uPnL</th></tr></thead><tbody>{account.positions.map((position) => { const serverPosition = valuation?.positions?.find((entry) => entry.id === position.id); const priced = serverPosition?.status === 'priced'; const pnl = priced ? serverPosition.unrealizedPnl : null; return <tr key={position.id}><td><span className="sandbox-asset-cell"><TokenIcon asset={position.asset} size={22} />{position.asset}-PERP</span></td><td className={position.side === 'LONG' ? 'positive' : 'negative'}>{position.side}</td><td>{tokenAmount(position.quantity)} {position.asset}</td><td>{usd(position.entryPrice)}</td><td>{priced ? usd(serverPosition.markPrice) : 'Mark unavailable'}</td><td>{usd(position.margin)}</td><td className={priced ? (pnl >= 0 ? 'positive' : 'negative') : 'muted'}>{priced ? `${pnl >= 0 ? '+' : ''}${usd(pnl)}` : (serverPosition?.reason ?? 'Unpriced')}</td></tr>})}</tbody></table></div> : <div className="sandbox-empty-state">No open positions in this test account.</div>}</section><section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">ASSET BREAKDOWN</div><h2>Balances</h2></div></div><div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Asset</th><th>Available balance</th><th>Reference price</th><th>Value (USDC)</th></tr></thead><tbody>{assets.map((asset) => <tr key={asset}><td><span className="sandbox-asset-cell"><TokenIcon asset={asset} size={24} /><strong>{asset}</strong></span></td><td>{tokenAmount(account.balances[asset] || 0)}</td><td>{usd(prices[asset]?.price ?? (asset === 'USDC' ? 1 : 0))}</td><td>{usd((account.balances[asset] || 0) * (prices[asset]?.price ?? (asset === 'USDC' ? 1 : 0)))}</td></tr>)}</tbody></table></div></section><section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">PENDING</div><h2>Open orders</h2></div><button type="button" className="button button-secondary" onClick={() => onNavigate('trade')}>Go to Trade</button></div>{pending.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Market</th><th>Side</th><th>Amount</th><th>Limit</th><th>Status</th></tr></thead><tbody>{pending.map((order) => <tr key={order.id}><td><span className="sandbox-asset-cell"><TokenIcon asset={order.asset} size={22} />{order.asset}-PERP</span></td><td>{order.side}</td><td>{tokenAmount(order.quantity)} {order.asset}</td><td>{usd(order.limitPrice)}</td><td><span className="sandbox-filled-tag">{order.status}</span></td></tr>)}</tbody></table></div> : <div className="sandbox-empty-state">No open orders. Place a limit order from the Trade workspace.</div>}</section><section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">HISTORY</div><h2>Latest activity</h2></div></div>{account.fills.length ? <div className="sandbox-table-wrap"><table className="sandbox-table"><thead><tr><th>Time</th><th>Event</th><th>Quantity</th><th>Price</th><th>Fee</th></tr></thead><tbody>{account.fills.slice(0, 20).map((fill) => <tr key={fill.id}><td>{shortTime(fill.createdAt)}</td><td>{fill.side || fill.event} · {fill.pair || fill.asset}</td><td>{fill.quantity ? `${tokenAmount(fill.quantity)} ${fill.asset}` : '—'}</td><td>{fill.price ? usd(fill.price) : '—'}</td><td>{fill.fee != null ? usd(fill.fee) : '—'}</td></tr>)}</tbody></table></div> : <div className="sandbox-empty-state">No completed activity yet.</div>}</section></div>
  }

  if (page === 'intelligence') {
    return <div className="page-stack sandbox-page"><section className="welcome-row"><div><div className="eyebrow">{config.eyebrow}</div><h1>Intelligence<span className="accent-period">.</span></h1><p className="muted">AI-assisted DeFi analysis, execution-risk review and current market context.</p></div><span className="tag">AI ANALYST + MARKET DATA</span></section><AssistantConsole account={account} prices={prices} priceStatus={data.marketStatus} data={data} accountConfirmed={accountConfirmed} /><section className="sandbox-portfolio-summary">{assets.slice(1).map((asset) => <article className="panel" key={asset}><span className="sandbox-label">{asset}/USDC</span><strong>{prices[asset]?.price ? usd(prices[asset].price) : '—'}</strong><span className={Number(prices[asset]?.change24h) >= 0 ? 'positive' : 'negative'}>{prices[asset] ? `${Number(prices[asset].change24h) >= 0 ? '+' : ''}${money(prices[asset].change24h, 2)}% (24h)` : 'Loading'}</span></article>)}</section><section className="panel sandbox-orders-panel"><div className="sandbox-section-heading"><div><div className="eyebrow">TRADING GUARDRAILS</div><h2>How ARRAKIS operates</h2></div><span className="sandbox-muted-pill">Simulation only</span></div><div className="sandbox-intel-grid"><div><span>Execution</span><strong>Local simulation</strong></div><div><span>Balances</span><strong>Test assets</strong></div><div><span>Market prices</span><strong>Public references</strong></div><div><span>AI Analyst</span><strong>Read-only</strong></div></div><p className="sandbox-footnote">The paper-trading account remains isolated from live funds. Live Jupiter, Phoenix and Pacifica actions are separate venue workflows and require an explicit wallet approval; Velocity is market-data only.</p></section></div>
  }

  return <div className="page-stack sandbox-page"><section className="welcome-row"><div><div className="eyebrow">{config.eyebrow}</div><h1>{config.title}<span className="accent-period">.</span></h1><p className="muted">{config.description}</p></div><button type="button" className="button button-primary" onClick={() => onNavigate('trade')}>Open trading terminal ↗</button></section></div>
}

function getSolanaStandardWallets() {
  if (typeof window === "undefined") return [];
  const wallets = new Map();
  const register = (wallet) => {
    if (!wallet || !wallet.features || !Array.isArray(wallet.chains)) return;
    const supportsMainnet = wallet.chains.includes("solana:mainnet");
    const canSignTransaction = Boolean(wallet.features["solana:signAndSendTransaction"]);
    const canSignMessage = Boolean(wallet.features["solana:signMessage"]);
    if (supportsMainnet && (canSignTransaction || canSignMessage)) wallets.set(wallet.name, wallet);
  };
  const onRegister = (event) => {
    if (typeof event.detail === "function") event.detail(register);
  };
  window.addEventListener("wallet-standard:register-wallet", onRegister);
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
  window.removeEventListener("wallet-standard:register-wallet", onRegister);
  return [...wallets.values()];
}

function encodeSolanaBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    value /= 58n;
    encoded = alphabet[remainder] + encoded;
  }
  return "1".repeat(zeros) + encoded;
}

async function signPacificaAction(solanaWallet, type, data) {
  const walletAddress = solanaWallet?.address || "";
  const feature = solanaWallet?.wallet?.features?.["solana:signMessage"];
  if (!walletAddress || !solanaWallet?.account || !feature?.signMessage) {
    throw new Error("Connect a Wallet Standard wallet that supports Solana message signing.");
  }
  const preparedResponse = await apiFetch(`${API_BASE}/api/solana/pacifica/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ walletAddress, type, data }),
  });
  const prepared = await preparedResponse.json().catch(() => ({}));
  if (!preparedResponse.ok) throw new Error(prepared.error || "Pacifica could not prepare the signing message.");
  const binary = atob(prepared.messageBase64);
  const message = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const signedOutputs = await feature.signMessage({ account: solanaWallet.account, message });
  const signed = Array.isArray(signedOutputs) ? signedOutputs[0] : signedOutputs;
  if (!signed?.signature) throw new Error("The wallet did not return a Pacifica message signature.");
  const signature = encodeSolanaBase58(signed.signature);
  const submitResponse = await apiFetch(`${API_BASE}/api/solana/pacifica/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      walletAddress,
      type,
      data: prepared.data,
      timestamp: prepared.timestamp,
      expiryWindow: prepared.expiryWindow,
      signature,
    }),
  });
  const result = await submitResponse.json().catch(() => ({}));
  if (!submitResponse.ok) throw new Error(result.error || "Pacifica rejected the signed action.");
  return result;
}

function SolanaWalletControl({ onWalletChange = () => {} }) {
  const [wallet, setWallet] = useState(null);
  const [account, setAccount] = useState(null);
  const [provider, setProvider] = useState(null);
  const [address, setAddress] = useState("");
  const [status, setStatus] = useState("Wallet not connected");
  const [busy, setBusy] = useState(false);

  function findInjectedProvider() {
    if (typeof window === "undefined") return null;
    const candidates = [window.phantom?.solana, window.backpack?.solana, window.solflare, window.solana];
    return candidates.find((candidate) => candidate && typeof candidate.connect === "function") || null;
  }

  async function connect() {
    setBusy(true);
    try {
      const standardWallets = getSolanaStandardWallets();
      const standardWallet = standardWallets[0];
      if (standardWallet) {
        const connectFeature = standardWallet.features["standard:connect"];
        if (!connectFeature?.connect) throw new Error("This wallet does not expose the standard connect feature.");
        const result = await connectFeature.connect();
        const accounts = result?.accounts || standardWallet.accounts || [];
        const selected = accounts.find((item) => item.chains?.includes("solana:mainnet")) || accounts[0];
        if (!selected?.address) throw new Error("The wallet did not return a Solana mainnet account.");
        setWallet(standardWallet);
        setProvider(null);
        setAccount(selected);
        setAddress(selected.address);
        const canSign = Boolean(standardWallet.features["solana:signAndSendTransaction"]);
        const canSignMessage = Boolean(standardWallet.features["solana:signMessage"]);
        setStatus(canSign || canSignMessage ? `Connected · ${standardWallet.name} · signing available` : "Connected · read-only");
        onWalletChange({ address: selected.address, wallet: standardWallet, account: selected, walletName: standardWallet.name, canSign, canSignMessage });
        return;
      }

      const injected = findInjectedProvider();
      if (!injected) {
        setStatus("No compatible Solana wallet found. Open ARRAKIS inside your wallet app.");
        return;
      }
      const result = await injected.connect();
      const publicKey = result?.publicKey?.toString?.() || injected.publicKey?.toString?.() || "";
      if (!publicKey) throw new Error("The wallet did not return a public address.");
      setWallet(null);
      setProvider(injected);
      setAccount(null);
      setAddress(publicKey);
      setStatus("Connected · read-only provider; transaction signing unavailable");
      onWalletChange({ address: publicKey, wallet: null, account: null, walletName: "Injected wallet", canSign: false });
      injected.on?.("accountChanged", (nextKey) => {
        const nextAddress = nextKey?.toString?.() || "";
        setAddress(nextAddress);
        onWalletChange(nextAddress ? { address: nextAddress, wallet: null, account: null, walletName: "Injected wallet", canSign: false } : null);
        if (!nextAddress) {
          setProvider(null);
          setStatus("Wallet disconnected");
        }
      });
      injected.on?.("disconnect", () => {
        setProvider(null);
        setAddress("");
        onWalletChange(null);
        setStatus("Wallet disconnected");
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Wallet connection was not completed.");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    try {
      await wallet?.features?.["standard:disconnect"]?.disconnect?.();
      await provider?.disconnect?.();
    } catch { /* Clear the local session even if the provider is already closed. */ }
    setWallet(null);
    setProvider(null);
    setAccount(null);
    setAddress("");
    onWalletChange(null);
    setStatus("Wallet disconnected");
  }

  return (
    <div className="arrakis-wallet-control" style={{ display: "flex", alignItems: "center", gap: 8 }}>
      {address ? (
        <>
          <span className="sandbox-muted-pill" title={address}>SOL {address.slice(0, 4)}…{address.slice(-4)}</span>
          <button type="button" className="button button-secondary" onClick={disconnect}>Disconnect</button>
        </>
      ) : (
        <button type="button" className="button button-secondary" onClick={connect} disabled={busy}>
          {busy ? "Connecting…" : "Connect Solana wallet"}
        </button>
      )}
      <span className="muted tiny" role="status" aria-live="polite">{status}</span>
    </div>
  );
}

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: '◉' },
  { id: 'trade', label: 'Trade', icon: '↗' },
  { id: 'swap', label: 'Swap', icon: '⇄' },
  { id: 'portfolio', label: 'Portfolio', icon: '◤' },
  { id: 'intelligence', label: 'Intelligence', icon: '⌘' },
]

function App() {
  const [activePage, setActivePage] = useState('overview')
  const [solanaWallet, setSolanaWallet] = useState(null)
  const data = useReferenceData('dydx')
  const { prices, status: priceStatus } = useReferencePrices()
  const [account, setAccount, accountMeta] = useSandboxAccount()
  const accountConfirmed = accountMeta.status === 'confirmed'
  const accountBanner = accountMeta.status === 'confirmed' ? null
    : accountMeta.status === 'loading' ? 'Loading server account…'
    : accountMeta.status === 'stale' ? `Stale · last server update ${shortTime(accountMeta.fetchedAt)}. Figures may be out of date.`
    : 'Server account unavailable. Balances are hidden until the server responds.'


  function navigate(page) {
    setActivePage(page)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function claimTestFunds() {
    try {
      const response = await apiFetch(`${API_BASE}/api/tester/faucet`, { method: 'POST' })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || `Faucet request failed (HTTP ${response.status}).`)
      if (payload.account) setAccount(payload.account)
    } catch (error) {
      console.warn('ARRAKIS test faucet request failed:', error)
      window.alert(error instanceof Error ? error.message : 'Could not claim test funds.')
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button type="button" className="brand" onClick={() => navigate('overview')} aria-label="ARRAKIS overview">
          <span className="brand-mark">A</span><span className="brand-name">ARRAKIS<span className="brand-period">.</span></span>
        </button>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="main-nav" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => <button key={item.id} type="button" className={activePage === item.id ? 'nav-item active' : 'nav-item'} onClick={() => navigate(item.id)} aria-current={activePage === item.id ? 'page' : undefined}><span className="nav-icon" aria-hidden="true">{item.icon}</span><span>{item.label}</span>{activePage === item.id && <span className="nav-indicator" />}</button>)}
        </nav>
        <div className="sidebar-bottom"><div className="connection-status"><span className="status-ring" /><span>Sandbox engine ready</span></div><p>Test funds only<br />No mainnet execution</p></div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="breadcrumb"><span className="muted">ARRAKIS</span><span className="breadcrumb-divider">/</span><strong>{NAV_ITEMS.find((item) => item.id === activePage)?.label}</strong></div>
          <div className="topbar-right sandbox-topbar-right"><SolanaWalletControl onWalletChange={setSolanaWallet} />
            <span className="mode-indicator sandbox-mode-indicator"><span className="live-dot" /> SIMULATION MODE</span>
            <div className="sandbox-topbar-balance"><span className="muted tiny">SANDBOX USDC</span><strong>{accountConfirmed ? usd(account.balances.USDC || 0) : '—'}</strong></div>

            <div className="avatar-mark">A</div>
          </div>
        </header>

        <main className="page-content">
          {accountBanner && <p className="sandbox-notice error" role="status">{accountBanner}</p>}
          <AccountBalanceStrip account={account} prices={prices} onClaimFunds={claimTestFunds} confirmed={accountConfirmed} valuation={accountMeta.valuation} />
          {activePage === 'overview' && (accountConfirmed ? <Overview account={account} prices={prices} onNavigate={navigate} valuation={accountMeta.valuation} /> : <section className="panel"><p className="muted">Overview needs a confirmed server account. {accountBanner}</p></section>)}
          {activePage === 'trade' && (accountConfirmed ? <TradePage account={account} setAccount={setAccount} prices={prices} priceStatus={priceStatus} valuation={accountMeta.valuation} solanaWallet={solanaWallet} /> : <section className="panel"><p className="muted">Trading is paused until the server account is confirmed. {accountBanner}</p></section>)}
          {['swap', 'portfolio'].includes(activePage) && (accountConfirmed ? <FoundationPage page={activePage} data={data} account={account} setAccount={setAccount} prices={prices} onNavigate={navigate} valuation={accountMeta.valuation} /> : <section className="panel"><p className="muted">This page needs a confirmed server account. {accountBanner}</p></section>)}
          {activePage === 'intelligence' && <FoundationPage page={activePage} data={data} account={account} setAccount={setAccount} prices={prices} onNavigate={navigate} accountConfirmed={accountConfirmed} valuation={accountMeta.valuation} />}
        </main>

        <footer className="app-footer"><span>ARRAKIS <span className="muted">· Built for clarity.</span></span><span className="muted">ARRAKIS server sandbox · Simulated balances · No on-chain orders</span></footer>
      </div>
    </div>
  )
}

function BetaAccessGate({ children }) {
  const [codeVerified, setCodeVerified] = useState(!REQUIRE_BETA_ACCESS)
  const [authenticated, setAuthenticated] = useState(false)
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState('register')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function verifyCode(candidate) {
    const response = await fetch(`${API_BASE}/api/beta/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: candidate }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.verified !== true) throw new Error(payload.error || `Access check failed (HTTP ${response.status}).`)
    window.sessionStorage.setItem(BETA_CODE_SESSION_KEY, candidate)
    setCodeVerified(true)
    setError('')
  }

  useEffect(() => {
    let cancelled = false
    if (!REQUIRE_BETA_ACCESS) setCodeVerified(true)
    const savedCode = window.sessionStorage.getItem(BETA_CODE_SESSION_KEY) || ''
    const savedToken = window.localStorage.getItem(TESTER_TOKEN_KEY) || ''
    if (REQUIRE_BETA_ACCESS && !savedCode) return undefined
    const verifyAccess = REQUIRE_BETA_ACCESS
      ? fetch(`${API_BASE}/api/beta/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: savedCode }) }).then(async (response) => {
          const payload = await response.json().catch(() => ({}))
          if (!response.ok || payload.verified !== true) throw new Error(payload.error || 'Private test password verification failed.')
          if (!cancelled) setCodeVerified(true)
        })
      : Promise.resolve()
    verifyAccess.then(async () => {
      if (!savedToken) return
      const headers = { Authorization: `Bearer ${savedToken}`, ...(savedCode ? { 'X-ARRAKIS-BETA-CODE': savedCode } : {}) }
      const sessionResponse = await fetch(`${API_BASE}/api/testers/me`, { headers })
      if (sessionResponse.ok && !cancelled) setAuthenticated(true)
      else window.localStorage.removeItem(TESTER_TOKEN_KEY)
    }).catch((requestError) => {
      if (!cancelled) setError(requestError instanceof Error ? requestError.message : 'Could not verify the ARRAKIS tester session.')
    })
    return () => { cancelled = true }
  }, [])

  async function handleCodeSubmit(event) {
    event.preventDefault()
    if (!code.trim()) { setError('Enter the access code shared by the ARRAKIS team.'); return }
    setBusy(true); setError('')
    try { await verifyCode(code.trim()) }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Access verification failed.') }
    finally { setBusy(false) }
  }

  async function handleTesterSubmit(event) {
    event.preventDefault()
    if (!username.trim() || !password) { setError('Enter your tester username and password.'); return }
    setBusy(true); setError('')
    try {
      const betaCode = window.sessionStorage.getItem(BETA_CODE_SESSION_KEY) || ''
      const response = await fetch(`${API_BASE}/api/testers/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ARRAKIS-BETA-CODE': betaCode },
        body: JSON.stringify({ username: username.trim(), password }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || !payload.token) throw new Error(payload.error || `Tester sign-in failed (HTTP ${response.status}).`)
      window.localStorage.setItem(TESTER_TOKEN_KEY, payload.token)
      setAuthenticated(true)
      setError('')
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Tester sign-in failed.') }
    finally { setBusy(false) }
  }

  if (authenticated) return children
  return (
    <div className="beta-access-screen">
      <section className="beta-access-card" aria-labelledby="beta-access-title">
        <div className="beta-access-mark">A<span>.</span></div>
        <div className="beta-access-eyebrow">ARRAKIS PRIVATE TEST</div>
        <h1 id="beta-access-title">Welcome to ARRAKIS</h1>
        {!codeVerified ? <>
          <p>Enter the shared ARRAKIS private test password.</p>
          <form onSubmit={handleCodeSubmit} className="beta-access-form">
            <label htmlFor="beta-access-code">Private test password</label>
            <input id="beta-access-code" type="password" autoComplete="current-password" value={code} onChange={(event) => setCode(event.target.value)} placeholder="Enter private test password" maxLength={256} />
            {error && <p className="beta-access-error" role="alert">{error}</p>}
            <button type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Unlock private test'}</button>
          </form>
        </> : <>
          <p>{mode === 'register' ? 'The shared password admits you to the private test. Create your own tester username and password to keep your simulated account separate.' : 'Sign in to your individual ARRAKIS tester account.'}</p>
          <form onSubmit={handleTesterSubmit} className="beta-access-form">
            <label htmlFor="tester-username">Tester username</label>
            <input id="tester-username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} minLength={3} maxLength={24} placeholder="3–24 letters, numbers or _" />
            <label htmlFor="tester-password">Password</label>
            <input id="tester-password" type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} minLength={10} maxLength={128} placeholder="At least 10 characters" />
            {error && <p className="beta-access-error" role="alert">{error}</p>}
            <button type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'register' ? 'Create tester account' : 'Sign in'}</button>
          </form>
          <button type="button" className="beta-access-switch" onClick={() => { setMode(mode === 'register' ? 'login' : 'register'); setError('') }}>{mode === 'register' ? 'Already registered? Sign in' : 'New tester? Create an account'}</button>
        </>}
        <p className="beta-access-footnote">Simulated trading only. Public wallet monitoring is read-only; no signing or on-chain orders.</p>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<BetaAccessGate><App /></BetaAccessGate>)
