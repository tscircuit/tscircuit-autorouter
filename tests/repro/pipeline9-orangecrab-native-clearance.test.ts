import { expect, test } from "bun:test"
import { getOrangeCrabCompletedDdrSnapshot } from "tests/fixtures/getOrangeCrabCompletedDdrSnapshot"

test("OrangeCrab completes native DDR routing with fixed copper and declared clearances", async (): Promise<void> => {
  await expect(getOrangeCrabCompletedDdrSnapshot()).toMatchSvgSnapshot(
    import.meta.path,
  )
})
