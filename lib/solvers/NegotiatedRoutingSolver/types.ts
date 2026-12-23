export type Point = { x: number; y: number }
export type PortId = string
export type NetId = string
export type ConnectionName = string

export interface Contact extends Point {
  id: PortId
  layers: string[]
}

export interface Network {
  key: NetId
  width: number
  pins: Contact[]
  plane?: string
  /** Root an uncommitted tree at this contact. Joined copper takes priority. */
  rootPortId?: PortId
  /** Maximum number of new drills along a branch to the existing tree. */
  maxBranchVias?: number
  /** Routing layers only. A through drill still occupies the entire stack. */
  allowedLayers?: string[]
}

export interface Shape extends Point {
  width: number
  height: number
  round: boolean
  angle: number
  layers: string[]
  owner?: NetId
  via?: boolean
  surfacePad?: boolean
  mechanicalHole?: boolean
  pourExclusion?: boolean
  viaExclusion?: boolean
}

export interface Board {
  nets: Network[]
  layers: string[]
  /** Copper center depths in mm. Omit for planar matching. */
  layerDepths?: Record<string, number>
  outline: Point[]
  pitch: number
  anchor: Point
  clearance: number
  viaClearance?: number
  traceToPadClearance?: number
  allowViaInPad?: boolean
  holeClearance: number
  viaDiameter: number
  edgeClearance: number
  obstacles: Shape[]
}

export interface Terminal extends Contact {
  cell: number
  plated: boolean
  joined: boolean
}

export interface Branch {
  pin: number
  path: number[]
  planeDrop: boolean
}

export interface Net extends Network {
  id: number
  profile: number
  layerOffsets: number[]
  pins: Terminal[]
  routes: Branch[]
  misses: number
  conflicts: number
  timed: boolean
  limit: number
  carrierLayer?: number
}

export interface LengthGroup {
  minLength?: number
  maxLength?: number
  members: NetId[]
  skew: number
  fixedLengths: number[]
  /** Routed references with a single known carrier layer. */
  fixedCarriers?: { start: Point; end: Point; layer: string }[]
}
