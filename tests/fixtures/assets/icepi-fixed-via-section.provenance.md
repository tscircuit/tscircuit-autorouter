# iCEPi fixed via section

Captured from an ordinary Core render of the public iCE/Pi CM0 SBC, source revision `cheyao/icepi-sbc@45037f8522e6b95649ab43772b08fe223cb87f01`, after Bus Lanes completed its 50 requested paths. This is the exact two-connection request Core sends to Pipeline9 for the remaining clock branches.

The 50 supplied traces pass the physical checks in `@tscircuit/checks@0.0.285`. They must remain byte-for-byte unchanged. No pad geometry, widths, clearances, net membership or coordinates were edited. The uncompressed JSON SHA-256 is `dfa5942346da635731e5bcc461f76988d23821ed6f78ef0d152e1a4976b42ffc`.

Capture context: Core `b0b20814972832ddbc527a672222226bdcce985c`, Bun 1.4.3, public TSX benchmark `c7884e6`, and a local Bus experiment that extends the existing carrier search to its permitted physical layers and reuses via-aware site repair. Two saved interactive KiCad tuning windows were excluded in that diagnostic; the stricter 0.1 mm clock-pair bound was retained. The uncorrected benchmark still times out, so this fixture does not establish a benchmark-wide gain.

On autorouter main `98db015`, Tiny Hypergraph reports that fixed section 6 of `surface_bridge_carrier_source_trace_13` changed. Its original 11 assignments include a closed layer-port walk at an existing through-via; replay retains seven. Existing Tiny PR #343 alone and the broader autorouter PR #4153 both fail this captured request ([comparison](https://github.com/tscircuit/core/actions/runs/47931745366)).
