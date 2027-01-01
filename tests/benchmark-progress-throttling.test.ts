import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph as Pipeline9 } from "../lib"
import { solveWithProgress } from "../scripts/benchmark/benchmark-run-task"
import type {
  BenchmarkTask,
  WorkerProgress,
} from "../scripts/benchmark/benchmark-types"

test("throttled benchmark progress avoids building reports but preserves phase changes", async (): Promise<void> => {
  let completedTimingReads = 0
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [{ solverName: "first" }, { solverName: "second" }],
    startTimeOfPhase: { first: 0, second: 0 },
    timeSpentOnPhase: {
      get first(): number {
        completedTimingReads++
        return 1
      },
    },
    step(): void {
      this.iterations++
      if (this.iterations === 100) this.currentPipelineStepIndex = 1
      if (this.iterations === 200) this.solved = true
    },
  }
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "test",
    scenarioName: "test",
    sampleNumber: 1,
    scenario: {
      bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      connections: [],
      obstacles: [],
      layerCount: 2,
      minTraceWidth: 0.1,
    },
  }
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: Infinity,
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
  expect(reports.map((report) => report.solverIterations)).toEqual([
    0, 100, 200,
  ])
  expect(reports[1]!.stageTiming?.stages[0]).toEqual({
    stageName: "first",
    elapsedTimeMs: 1,
  })
  expect(completedTimingReads).toBe(2)
})

test("single-threaded Pipeline9 benchmark runs report intermediate pipeline phases", async (): Promise<void> => {
  const scenario = {
    layerCount: 2,
    minTraceWidth: 0.1,
    obstacles: [],
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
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
    scenarioName: "single-thread-phase-progress",
    sampleNumber: 1,
    threads: 1,
    scenario,
  }
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: 1000,
    onProgress: (progress): void => {
      reports.push(progress)
    },
  })

  expect(solver.solved).toBe(true)
  const observedPhases = Array.from(
    new Set(reports.map((report) => report.phaseName).filter(Boolean)),
  )
  expect(observedPhases.length).toBeGreaterThan(2)
  expect(observedPhases[0]).toBe(solver.pipelineDef[0]?.solverName)
  expect(observedPhases).toContain("highDensityRouteSolver")
})

test("single-threaded async-stepping solvers report phase changes via stepAsync", async (): Promise<void> => {
  let stepAsyncCalls = 0
  let solveAsyncCalls = 0
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [{ solverName: "first" }, { solverName: "second" }],
    startTimeOfPhase: { first: 0, second: 0 },
    timeSpentOnPhase: { first: 1 },
    step(): void {
      throw new Error("sync step should not be used when stepAsync exists")
    },
    async stepAsync(): Promise<void> {
      stepAsyncCalls++
      this.iterations++
      await Promise.resolve()
      if (this.iterations === 1) this.currentPipelineStepIndex = 1
      if (this.iterations === 2) this.solved = true
    },
    async solveAsync(): Promise<void> {
      solveAsyncCalls++
      while (!this.solved && !this.failed) {
        await this.stepAsync()
      }
    },
  }
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "AutoroutingPipelineSolver9_Networked",
    scenarioName: "async-step-phase-progress",
    sampleNumber: 1,
    threads: 1,
    scenario: {
      bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      connections: [],
      obstacles: [],
      layerCount: 2,
      minTraceWidth: 0.1,
    },
  }
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: Infinity,
    onProgress: (progress): void => {
      reports.push(progress)
    },
  })

  expect(solver.solved).toBe(true)
  expect(stepAsyncCalls).toBe(2)
  expect(solveAsyncCalls).toBe(0)
  expect(reports.map((report) => report.phaseName)).toEqual([
    "first",
    "second",
    "second",
  ])
})
