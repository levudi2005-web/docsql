/**
 * Geometry helpers for relationship lines.
 *
 * The layout engine (ELK) returns a list of bend points per edge. Those points describe
 * the middle of the route, while the real start/end live on the column handles of the
 * table cards. These helpers glue the two together and turn the result into an SVG path
 * with rounded corners, so every relationship keeps its own lane.
 */

export type RoutePoint = { x: number; y: number }

const EPSILON = 1

function distance(a: RoutePoint, b: RoutePoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function samePoint(a: RoutePoint, b: RoutePoint): boolean {
  return Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

/** Drop duplicated and collinear points so a route never doubles back on itself. */
export function simplifyRoute(points: RoutePoint[]): RoutePoint[] {
  const unique: RoutePoint[] = []
  for (const point of points) {
    const last = unique[unique.length - 1]
    if (last && samePoint(last, point)) continue
    unique.push(point)
  }
  const result: RoutePoint[] = []
  for (let index = 0; index < unique.length; index += 1) {
    const current = unique[index]
    const previous = result[result.length - 1]
    const next = unique[index + 1]
    if (previous && next) {
      const sameColumn = Math.abs(previous.x - current.x) < EPSILON && Math.abs(current.x - next.x) < EPSILON
      const sameRow = Math.abs(previous.y - current.y) < EPSILON && Math.abs(current.y - next.y) < EPSILON
      if (sameColumn || sameRow) continue
    }
    result.push(current)
  }
  return result
}

/** Travel along the row first, otherwise turn right at the handle column. */
function elbow(point: RoutePoint, anchor: RoutePoint): RoutePoint | null {
  if (Math.abs(point.y - anchor.y) < EPSILON) return null
  if (Math.abs(point.x - anchor.x) > 12) return { x: point.x, y: anchor.y }
  return { x: anchor.x, y: point.y }
}

/**
 * Join the layout bend points with the real handle anchors.
 * The first and last leg stay orthogonal, so the line leaves the source card and enters
 * the target card straight, exactly like the engine intended for the middle of the route.
 */
export function anchorRoute(route: RoutePoint[], source: RoutePoint, target: RoutePoint): RoutePoint[] {
  const points = route.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
  if (points.length === 0) return [source, target]
  const startElbow = elbow(points[0], source)
  const endElbow = elbow(points[points.length - 1], target)
  return simplifyRoute([
    source,
    ...(startElbow ? [startElbow] : []),
    ...points,
    ...(endElbow ? [endElbow] : []),
    target,
  ])
}

/* ------------------------------------------------------------------ crossings */

/** A little bridge drawn where two wires cross, so nobody reads the crossing as a joint. */
export type Hop = { x: number; y: number; radius: number }

export type Polyline = { id: string; points: RoutePoint[] }

/** Radius of the bridge arc. */
export const HOP_RADIUS = 7
/** Keep the bridge away from the rounded corners at both ends of the segment. */
const HOP_MARGIN = 26
/** The crossing wire may not run over the very tip of the other segment. */
const HOP_TOLERANCE = 14

function isHorizontal(a: RoutePoint, b: RoutePoint): boolean {
  return Math.abs(a.y - b.y) < 0.5
}

function isVertical(a: RoutePoint, b: RoutePoint): boolean {
  return Math.abs(a.x - b.x) < 0.5
}

/**
 * Where do two axis-aligned segments cross?
 * Returns the point plus the id of the horizontal wire, which is the one that hops.
 */
function crossPoint(
  first: Polyline,
  firstIndex: number,
  second: Polyline,
  secondIndex: number,
): { hopper: string; x: number; y: number } | null {
  const a1 = first.points[firstIndex]
  const a2 = first.points[firstIndex + 1]
  const b1 = second.points[secondIndex]
  const b2 = second.points[secondIndex + 1]
  const firstHorizontal = isHorizontal(a1, a2) && isVertical(b1, b2)
  const secondHorizontal = isHorizontal(b1, b2) && isVertical(a1, a2)
  if (!firstHorizontal && !secondHorizontal) return null
  const h1 = firstHorizontal ? a1 : b1
  const h2 = firstHorizontal ? a2 : b2
  const v1 = firstHorizontal ? b1 : a1
  const v2 = firstHorizontal ? b2 : a2
  const x = v1.x
  const y = h1.y
  const left = Math.min(h1.x, h2.x) + HOP_MARGIN
  const right = Math.max(h1.x, h2.x) - HOP_MARGIN
  const top = Math.min(v1.y, v2.y) + HOP_TOLERANCE
  const bottom = Math.max(v1.y, v2.y) - HOP_TOLERANCE
  if (x < left || x > right || y < top || y > bottom) return null
  return { hopper: firstHorizontal ? first.id : second.id, x, y }
}

/** Every crossing between the given wires, grouped by the wire that has to carry the bridge. */
export function crossingHops(polylines: Polyline[]): Record<string, Hop[]> {
  const result: Record<string, Hop[]> = {}
  const add = (id: string, hop: Hop) => {
    const list = result[id] ?? (result[id] = [])
    if (list.some((item) => Math.abs(item.x - hop.x) < 3 && Math.abs(item.y - hop.y) < 3)) return
    list.push(hop)
  }
  for (let i = 0; i < polylines.length; i += 1) {
    for (let j = i + 1; j < polylines.length; j += 1) {
      const first = polylines[i]
      const second = polylines[j]
      for (let s = 0; s < first.points.length - 1; s += 1) {
        for (let t = 0; t < second.points.length - 1; t += 1) {
          const crossing = crossPoint(first, s, second, t)
          if (crossing) add(crossing.hopper, { x: crossing.x, y: crossing.y, radius: HOP_RADIUS })
        }
      }
    }
  }
  for (const list of Object.values(result)) list.sort((a, b) => a.x - b.x || a.y - b.y)
  return result
}

/**
 * Crossings only depend on geometry, and every wire asks for the same answer during one render
 * pass, so the last result is kept instead of recomputed wire by wire.
 */
let hopCache: { key: string; value: Record<string, Hop[]> } = { key: '', value: {} }

export function crossingHopsCached(polylines: Polyline[]): Record<string, Hop[]> {
  const key = polylines
    .map((line) => `${line.id}:${line.points.map((point) => `${Math.round(point.x)},${Math.round(point.y)}`).join(' ')}`)
    .join('|')
  if (hopCache.key === key) return hopCache.value
  const value = crossingHops(polylines)
  hopCache = { key, value }
  return value
}

/** Lay a straight run, lifting the line into a small bridge wherever it crosses another wire. */
function pushRun(parts: string[], from: RoutePoint, to: RoutePoint, hops: Hop[]): void {
  const length = distance(from, to)
  if (length < EPSILON) return
  const horizontal = isHorizontal(from, to)
  const vertical = isVertical(from, to)
  const direction = { x: (to.x - from.x) / length, y: (to.y - from.y) / length }
  const bridges = horizontal
    ? hops
        .filter((hop) => Math.abs(hop.y - from.y) < 1
          && hop.x > Math.min(from.x, to.x) + hop.radius + 1
          && hop.x < Math.max(from.x, to.x) - hop.radius - 1)
        .sort((a, b) => (direction.x > 0 ? a.x - b.x : b.x - a.x))
    : vertical
      ? hops
          .filter((hop) => Math.abs(hop.x - from.x) < 1
            && hop.y > Math.min(from.y, to.y) + hop.radius + 1
            && hop.y < Math.max(from.y, to.y) - hop.radius - 1)
          .sort((a, b) => (direction.y > 0 ? a.y - b.y : b.y - a.y))
      : []
  let cursor = from
  for (const hop of bridges) {
    const before = { x: hop.x - direction.x * hop.radius, y: hop.y - direction.y * hop.radius }
    const after = { x: hop.x + direction.x * hop.radius, y: hop.y + direction.y * hop.radius }
    if (distance(cursor, before) > 0.5) parts.push(`L ${round(before.x)} ${round(before.y)}`)
    // Horizontal wires bridge upwards, vertical wires bridge to the right.
    const normal = horizontal ? { x: 0, y: -1 } : { x: 1, y: 0 }
    const sweep = direction.x * normal.y - direction.y * normal.x < 0 ? 0 : 1
    parts.push(`A ${hop.radius} ${hop.radius} 0 0 ${sweep} ${round(after.x)} ${round(after.y)}`)
    cursor = after
  }
  if (distance(cursor, to) > 0.5) parts.push(`L ${round(to.x)} ${round(to.y)}`)
}

/** SVG path that follows the polyline, rounds every corner and bridges the wires it crosses. */
export function roundedPath(points: RoutePoint[], radius = 16, hops: Hop[] = []): string {
  if (points.length === 0) return ''
  const start = points[0]
  if (points.length === 1) return `M ${round(start.x)} ${round(start.y)}`
  const parts: string[] = [`M ${round(start.x)} ${round(start.y)}`]
  let cursor = start
  for (let index = 1; index < points.length; index += 1) {
    const current = points[index]
    const previous = points[index - 1]
    const next = points[index + 1]
    if (!next) {
      pushRun(parts, cursor, current, hops)
      break
    }
    const inLength = distance(current, previous)
    const outLength = distance(current, next)
    const corner = Math.min(radius, inLength / 2, outLength / 2)
    if (corner < 0.5 || inLength < EPSILON || outLength < EPSILON) {
      pushRun(parts, cursor, current, hops)
      cursor = current
      continue
    }
    const enter = {
      x: current.x + ((previous.x - current.x) / inLength) * corner,
      y: current.y + ((previous.y - current.y) / inLength) * corner,
    }
    const exit = {
      x: current.x + ((next.x - current.x) / outLength) * corner,
      y: current.y + ((next.y - current.y) / outLength) * corner,
    }
    pushRun(parts, cursor, enter, hops)
    parts.push(`Q ${round(current.x)} ${round(current.y)} ${round(exit.x)} ${round(exit.y)}`)
    cursor = exit
  }
  return parts.join(' ')
}

/** Point sitting at `ratio` of the polyline length — used to park the cardinality badge. */
export function pointAlongPath(points: RoutePoint[], ratio = 0.5): RoutePoint {
  if (points.length === 0) return { x: 0, y: 0 }
  if (points.length === 1) return points[0]
  let total = 0
  for (let index = 1; index < points.length; index += 1) total += distance(points[index - 1], points[index])
  if (total < EPSILON) return points[0]
  let remaining = total * Math.min(Math.max(ratio, 0), 1)
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    const length = distance(from, to)
    if (remaining <= length || index === points.length - 1) {
      const progress = length < EPSILON ? 0 : Math.min(remaining / length, 1)
      return { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress }
    }
    remaining -= length
  }
  return points[points.length - 1]
}

/* ------------------------------------------------------------------ live router */

export type Box = { x: number; y: number; width: number; height: number }
export type PortSide = 'top' | 'bottom' | 'left' | 'right'

/** Distance kept between a wire and any card it walks past. */
const CLEARANCE = 16
/** How far a wire leaves its handle before it is allowed to turn. */
const STUB = 22
/** Turning costs extra, so the router prefers a calm line with few corners. */
const TURN_COST = 80

const EMPTY = Number.POSITIVE_INFINITY

function stubPoint(point: RoutePoint, side: PortSide, length: number): RoutePoint {
  if (side === 'left') return { x: point.x - length, y: point.y }
  if (side === 'right') return { x: point.x + length, y: point.y }
  if (side === 'top') return { x: point.x, y: point.y - length }
  return { x: point.x, y: point.y + length }
}

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const result: number[] = []
  for (const value of sorted) {
    const last = result[result.length - 1]
    if (last === undefined || Math.abs(last - value) > 0.5) result.push(value)
  }
  return result
}

/** True when the axis-aligned segment cuts through one of the padded card boxes. */
function segmentBlocked(from: RoutePoint, to: RoutePoint, boxes: Box[]): boolean {
  const horizontal = Math.abs(from.y - to.y) < 0.5
  const minX = Math.min(from.x, to.x)
  const maxX = Math.max(from.x, to.x)
  const minY = Math.min(from.y, to.y)
  const maxY = Math.max(from.y, to.y)
  for (const box of boxes) {
    const x0 = box.x - CLEARANCE
    const x1 = box.x + box.width + CLEARANCE
    const y0 = box.y - CLEARANCE
    const y1 = box.y + box.height + CLEARANCE
    if (horizontal) {
      if (from.y > y0 && from.y < y1 && maxX > x0 && minX < x1) return true
    } else if (from.x > x0 && from.x < x1 && maxY > y0 && minY < y1) {
      return true
    }
  }
  return false
}

/** Tiny binary heap keyed by an estimated cost; keeps A* fast enough to run inside a render. */
class MinHeap {
  private keys: number[] = []
  private values: number[] = []

  get size(): number {
    return this.keys.length
  }

  push(key: number, value: number): void {
    this.keys.push(key)
    this.values.push(value)
    let index = this.keys.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (this.keys[parent] <= this.keys[index]) break
      this.swap(parent, index)
      index = parent
    }
  }

  pop(): { key: number; value: number } | null {
    if (this.keys.length === 0) return null
    const key = this.keys[0]
    const value = this.values[0]
    const lastKey = this.keys.pop() as number
    const lastValue = this.values.pop() as number
    if (this.keys.length > 0) {
      this.keys[0] = lastKey
      this.values[0] = lastValue
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < this.keys.length && this.keys[left] < this.keys[smallest]) smallest = left
        if (right < this.keys.length && this.keys[right] < this.keys[smallest]) smallest = right
        if (smallest === index) break
        this.swap(smallest, index)
        index = smallest
      }
    }
    return { key, value }
  }

  private swap(a: number, b: number): void {
    const key = this.keys[a]
    this.keys[a] = this.keys[b]
    this.keys[b] = key
    const value = this.values[a]
    this.values[a] = this.values[b]
    this.values[b] = value
  }
}


/**
 * Routes one wire around the cards with an orthogonal, corner-minimising path.
 *
 * Used when the cards sit where the user dropped them, so the layout engine cannot
 * help: the search runs over the interesting coordinates (card borders plus the two
 * handles) instead of a uniform grid, which keeps it small and exact.
 * Returns the full polyline including both handles, or `null` when no detour exists.
 */
export function routeOrthogonal(
  source: RoutePoint,
  target: RoutePoint,
  boxes: Box[],
  sourceSide: PortSide = 'right',
  targetSide: PortSide = 'left',
): RoutePoint[] | null {
  const start = stubPoint(source, sourceSide, STUB)
  const end = stubPoint(target, targetSide, STUB)
  const xs = uniqueSorted([
    start.x,
    end.x,
    ...boxes.flatMap((box) => [box.x - CLEARANCE, box.x + box.width + CLEARANCE]),
  ])
  const ys = uniqueSorted([
    start.y,
    end.y,
    ...boxes.flatMap((box) => [box.y - CLEARANCE, box.y + box.height + CLEARANCE]),
  ])
  const startX = xs.indexOf(start.x)
  const startY = ys.indexOf(start.y)
  const endX = xs.indexOf(end.x)
  const endY = ys.indexOf(end.y)
  if (startX < 0 || startY < 0 || endX < 0 || endY < 0) return null

  const columns = xs.length
  const stateCount = columns * ys.length * 3
  const gScore = new Float64Array(stateCount).fill(EMPTY)
  const cameFrom = new Int32Array(stateCount).fill(-1)
  const state = (x: number, y: number, direction: number) => (y * columns + x) * 3 + direction
  const remaining = (x: number, y: number) => Math.abs(xs[x] - xs[endX]) + Math.abs(ys[y] - ys[endY])

  const sourceState = state(startX, startY, 0)
  gScore[sourceState] = 0
  const heap = new MinHeap()
  heap.push(remaining(startX, startY), sourceState)
  const steps: Array<readonly [number, number, number]> = [
    [-1, 0, 1],
    [1, 0, 1],
    [0, -1, 2],
    [0, 1, 2],
  ]
  let goal = -1

  while (heap.size > 0) {
    const item = heap.pop()
    if (!item) break
    const current = item.value
    const direction = current % 3
    const cell = (current - direction) / 3
    const x = cell % columns
    const y = (cell - x) / columns
    if (item.key > gScore[current] + remaining(x, y) + 0.001) continue
    if (x === endX && y === endY) {
      goal = current
      break
    }
    const from: RoutePoint = { x: xs[x], y: ys[y] }
    for (const [dx, dy, nextDirection] of steps) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= columns || ny >= ys.length) continue
      const to: RoutePoint = { x: xs[nx], y: ys[ny] }
      if (segmentBlocked(from, to, boxes)) continue
      const cost = Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
        + (direction !== 0 && direction !== nextDirection ? TURN_COST : 0)
      const next = state(nx, ny, nextDirection)
      const candidate = gScore[current] + cost
      if (candidate >= gScore[next]) continue
      gScore[next] = candidate
      cameFrom[next] = current
      heap.push(candidate + remaining(nx, ny), next)
    }
  }

  if (goal < 0) return null
  const trail: RoutePoint[] = []
  for (let current = goal; current >= 0; current = cameFrom[current]) {
    const direction = current % 3
    const cell = (current - direction) / 3
    const x = cell % columns
    const y = (cell - x) / columns
    trail.push({ x: xs[x], y: ys[y] })
  }
  trail.reverse()
  return simplifyRoute([source, ...trail, target])
}

