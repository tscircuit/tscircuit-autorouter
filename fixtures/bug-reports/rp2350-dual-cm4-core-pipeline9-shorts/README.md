# Dual RP2350 CM4 module (Core): Pipeline9 routes with physical shorts

These fixtures were captured directly from the final autorouting phase of a
4-layer, 40 x 55 mm Raspberry Pi CM4-compatible module: two RP2350B (QFN-80,
0.4 mm pitch) with QSPI flash, crystals and decoupling, plus two 100-pin
DF40 board-to-board connectors (0.4 mm pitch) on the bottom side. The board
uses JLCPCB economy rules (0.1 mm traces and clearance, 0.3/0.45 mm vias).

Routing runs in three phases with no manual routes, vias or route hints:

1. `autorouter="fanout"`: every GND pad drops to the inner1 plane
2. `autorouter="fanout"`: every 3V3 pad drops to the inner2 plane
3. the default Pipeline9 autorouter routes the remaining signal nets

`rp2350-dual-cm4-core.srj.json.gz` is the unmodified SimpleRouteJson passed
to `AutoroutingPipelineSolver9_PreloadedTraceGraph` in phase 3:

- 113 connections
- 579 obstacles
- 191 preloaded traces (the two plane fanouts)
- SHA-256 of the uncompressed JSON:
  `59d7febebdd718ce019d126d06820014f6520a65607eec5256a34bd69db14511`

`rp2350-dual-cm4-core-unrouted.circuit.json.gz` is the matching Circuit JSON
with every `pcb_trace`, `pcb_via`, DRC error and warning removed. It keeps all
97 source and PCB components, the copper pours and the board outline.

## Observed

Pipeline9 finishes with `solved=true` and logs `errors=0`, but the board DRC
reports 568 errors in the materialized routes, 172 of them accidental contacts
(physical shorts):

| error type | count |
| --- | --- |
| `pcb_trace_error` | 246 |
| `pcb_via_trace_clearance_error` | 160 |
| `pcb_pad_pad_clearance_error` (via to pad) | 71 |
| `pcb_via_clearance_error` | 63 |
| `pcb_pad_trace_clearance_error` | 28 |

The counts are identical with `@tscircuit/capacity-autorouter` `0.0.1165`
(bundled with `@tscircuit/core` `0.0.2507`) and `0.0.1172`, and across
`autorouterEffortLevel` `1x`, `2x` and `5x`. The violations concentrate where
the 40-pin header nets fan from the DF40 connector into the left side of the
first RP2350, and between the two RP2350s.

Most clearance gaps are 0.00 to 0.09 mm against the board's 0.1 mm minimum.
Typical messages:

- `PCB trace .J1 > .pin52 to net.GND is too close to .J1 > .pin51 to net.GPIO15 (gap: 0.040mm)`
- `PCB trace .J1 > .pin60 to net.GND overlaps with .J1 > .pin40 to net.GPIO9 (accidental contact)`
- `Vias unnamed via and unnamed via from different nets are too close together (gap: 0.006mm)`

The fanout traces in `srj.traces` were produced with a local `@tscircuit/core`
patch that keeps the un-normalized fanout plans when
`normalizeCompletePlanCorners` cannot normalize every corner (otherwise the
3V3 plane fanout throws away a complete fanout). That only affects the
preloaded fanout copper; this reproduction starts from the exact SRJ.
