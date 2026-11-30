import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph as Pipeline9 } from "../lib"
import { solveWithProgress } from "../scripts/benchmark/benchmark-run-task"
import type {
  BenchmarkTask,
  WorkerProgress,
} from "../scripts/benchmark/benchmark-types"

const createEmptyScenario = () => ({
  bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
  connections: [],
  obstacles: [],
  layerCount: 2,
  minTraceWidth: 0.1,
})

test("single-threaded stall reports the phase that was actually running", async (): Promise<void> => {
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [{ solverName: "first" }, { solverName: "stalling" }],
    startTimeOfPhase: { first: 0 },
    timeSpentOnPhase: { first: 1 },
    step(): void {
      this.iterations++
      if (this.iterations === 2) this.currentPipelineStepIndex = 1
      if (this.iterations === 3) {
        const blockedUntil = performance.now() + 20
        while (performance.now() < blockedUntil) {}
        throw new Error("stalling phase blocked the event loop")
      }
    },
    async solveAsync(): Promise<void> {
      while (!this.solved && !this.failed) {
        this.step()
      }
    },
  }
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "StallingSolver",
    scenarioName: "stalling-phase",
    sampleNumber: 1,
    scenario: createEmptyScenario(),
  }
  const reports: WorkerProgress[] = []
  let solveError: string | undefined
  try {
    await solveWithProgress(task, solver, performance.now(), {
      progressIntervalMs: 60_000,
      onProgress: (progress): void => {
        reports.push(progress)
      },
    })
  } catch (error) {
    solveError = error instanceof Error ? error.message : String(error)
  }

  expect(solveError).toBe("stalling phase blocked the event loop")
  expect(reports.map((report) => report.phaseName)).toEqual([
    "first",
    "stalling",
  ])
})

test("single-threaded Pipeline9 benchmark reports intermediate pipeline phases", async (): Promise<void> => {
  const scenario = {
    ...createEmptyScenario(),
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: -3, y: -1, layer: "top" },
          { x: 3, y: -1, layer: "top" },
        ],
      },
    ],
  }
  const solver = new Pipeline9(scenario, {
    effort: 0.1,
    cacheProvider: null,
  })
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "AutoroutingPipelineSolver9_PreloadedTraceGraph",
    scenarioName: "serial-phases",
    sampleNumber: 1,
    threads: 1,
    scenario,
  }
  const reportedPhases = new Set<string>()
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: 60_000,
    onProgress: (progress): void => {
      if (progress.phaseName) reportedPhases.add(progress.phaseName)
    },
  })

  expect(solver.solved).toBe(true)
  expect(typeof solver.timeToSolve).toBe("number")
  expect(reportedPhases.size).toBeGreaterThan(2)
  expect(reportedPhases.has("portPointPathingSolver")).toBe(true)
})

test("single-threaded stepAsync solver reports each phase without calling sync solve", async (): Promise<void> => {
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [{ solverName: "first" }, { solverName: "second" }],
    startTimeOfPhase: { first: 0, second: 0 },
    timeSpentOnPhase: { first: 1 },
    solve(): void {
      throw new Error("Async solver requires async execution")
    },
    async stepAsync(): Promise<void> {
      await Promise.resolve()
      this.iterations++
      if (this.iterations === 1) this.currentPipelineStepIndex = 1
      if (this.iterations === 2) this.solved = true
    },
    async solveAsync(): Promise<void> {
      while (!this.solved && !this.failed) {
        await this.stepAsync()
      }
    },
  }
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "NetworkedAsyncSolver",
    scenarioName: "step-async-phases",
    sampleNumber: 1,
    scenario: createEmptyScenario(),
  }
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: 60_000,
    onProgress: (progress): void => {
      reports.push(progress)
    },
  })

  expect(solver.solved).toBe(true)
  expect(reports.map((report) => report.phaseName)).toEqual([
    "first",
    "second",
    "second",
  ])
})
