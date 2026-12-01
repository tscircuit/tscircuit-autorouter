# OrangeCrab reference voltage after DDR routing

The spaced OrangeCrab r0.2.1 board starts with empty copper. Two bus-lanes phases route the DDR bytes, then the local autorouter routes the other DDR signals. This fixture selects the 15-pin ECP5_VREF connection from the next phase. It retains the six-layer stack, all 1,050 pad and hole obstacles and all 52 routed DDR traces. Sixteen traces are fixed. The other 36 can move during routing. [Full-board TSX](https://github.com/ShiboSoftwareDev/core-ddr-benchmark/blob/1c0d1027f7619fab330de6bf7e374d97b92f6738/full-boards/orangecrab/board.tsx)

The capture comes from tscircuit 0.0.3306 with the benchmark's candidate packages. Each obstacle keeps its primary identifier, physical pad and port identifiers, off-board connections and source net. The fixture omits repeated aliases shared by all pads of a net. [Original routing input](https://github.com/ShiboSoftwareDev/core-ddr-benchmark/blob/60616c7f402a231cb1453773584f9f00ac7b83c5/repros/orangecrab-e2e/spaced/other-signals-input.json.gz)

OrangeCrab hardware is licensed under CERN-OHL-1.2. [Board source](https://github.com/orangecrab-fpga/orangecrab-hardware/tree/c511d569fe2af39467041f888bc231020f40c6ac/hardware/orangecrab_r0.2.1) · [Hardware license](../../repro/orangecrab-via-roundoff/LICENSE.hardware.txt)
