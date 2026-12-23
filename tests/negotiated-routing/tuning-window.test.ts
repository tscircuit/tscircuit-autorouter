import { expect, test } from "bun:test"
import { tuningWindow } from "../../lib/solvers/NegotiatedRoutingSolver/matchTappedPairs"

test("a pair can meet delay while there is no carrier length that also meets skew", () => {
  const limits = { lengthTolerance: 0.1, tolerancePs: 0.7 }
  const first = { length: 10, time: 70, rate: 7, bends: 0 }
  const second = { ...first, length: 11.3, time: 77 }
  const { error } = tuningWindow({ first, second, pair: limits })
  expect(error).toBeGreaterThan(1)
  const close = { ...second, length: 11.1 }
  const planned = tuningWindow({ first, second: close, pair: limits })
  expect(planned.error).toBeLessThan(1)
  expect(planned).toEqual(
    tuningWindow({ first: close, second: first, pair: limits }),
  )
  expect(
    tuningWindow({ first, second: { ...first, length: 10.15 }, pair: limits })
      .error,
  ).toBeGreaterThan(1)
})
