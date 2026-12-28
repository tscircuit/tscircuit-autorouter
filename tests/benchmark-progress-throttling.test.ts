import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph as Pipeline9 } from "../lib"
import { createFailedResult } from "../scripts/benchmark/index"
import { solveWithProgress } from "../scripts/benchmark/benchmark-run-task"
import type {
  BenchmarkTask,
  WorkerProgress,
} from "../scripts/benchmark/benchmark-types"

const emptyScenario: BenchmarkTask["scenario"] = {
  bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
  connections: [],
  obstacles: [],
  layerCount: 2,
  minTraceWidth: 0.1,
}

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
    scenario: emptyScenario,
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

test("single-threaded solver with blocking solveAsync reports the running phase before stalling", async (): Promise<void> => {
  const start = performance.now()
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [
      {
        solverName: "preprocessSimpleRouteJsonSolver",
        solverClass: class PreprocessSimpleRouteJsonSolver {},
      },
      {
        solverName: "highDensityRouteSolver",
        solverClass: class Pipeline9HighDensitySolver {},
      },
      {
        solverName: "lengthMatchingPostProcessingSolver",
        solverClass: class LengthMatchingPostProcessingSolver {},
      },
    ],
    startTimeOfPhase: {
      preprocessSimpleRouteJsonSolver: start,
      highDensityRouteSolver: start + 5,
      lengthMatchingPostProcessingSolver: start + 25,
    },
    timeSpentOnPhase: {
      preprocessSimpleRouteJsonSolver: 5,
      highDensityRouteSolver: 20,
    },
    step(): void {
      this.iterations++
      if (this.iterations === 2) this.currentPipelineStepIndex = 1
      if (this.iterations === 4) this.currentPipelineStepIndex = 2
      if (this.iterations === 6) {
        throw new Error("stalled in length matching")
      }
    },
    async solveAsync(runtime?: unknown): Promise<void> {
      if (runtime === undefined) {
        while (!this.solved && !this.failed) {
          this.step()
        }
      }
    },
  }
  const task: BenchmarkTask = {
    datasetName: "srj29",
    solverName: "AutoroutingPipelineSolver9_PreloadedTraceGraph",
    scenarioName: "sample001",
    sampleNumber: 1,
    threads: 1,
    scenario: emptyScenario,
  }
  const reports: WorkerProgress[] = []
  await expect(
    solveWithProgress(task, solver, start, {
      progressIntervalMs: 60_000,
      onProgress: (progress): void => {
        reports.push(progress)
      },
    }),
  ).rejects.toThrow("stalled in length matching")

  expect(reports.map((report) => report.phaseName)).toEqual([
    "preprocessSimpleRouteJsonSolver",
    "highDensityRouteSolver",
    "lengthMatchingPostProcessingSolver",
  ])
  const timedOut = createFailedResult(
    task,
    100,
    "Timed out",
    true,
    reports.at(-1),
  )
  expect(timedOut.errorPhaseName).toBe("lengthMatchingPostProcessingSolver")
  expect(timedOut.errorSolverName).toBe("LengthMatchingPostProcessingSolver")
  expect(timedOut.stageTiming?.stages.map((stage) => stage.stageName)).toEqual([
    "preprocessSimpleRouteJsonSolver",
    "highDensityRouteSolver",
    "lengthMatchingPostProcessingSolver",
  ])
})

test("single-threaded Pipeline9 emits intermediate pipeline phases instead of only the first phase", async (): Promise<void> => {
  const scenario: BenchmarkTask["scenario"] = {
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
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "AutoroutingPipelineSolver9_PreloadedTraceGraph",
    scenarioName: "single-thread-phases",
    sampleNumber: 1,
    scenario,
  }
  const solver = new Pipeline9(structuredClone(scenario), {
    effort: 0.1,
    cacheProvider: null,
  })
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: Infinity,
    onProgress: (progress): void => {
      reports.push(progress)
    },
  })

  expect(solver.solved).toBe(true)
  const observedPhases = reports
    .map((report) => report.phaseName)
    .filter((phaseName): phaseName is string => phaseName !== undefined)
  expect(observedPhases[0]).toBe(solver.pipelineDef[0]!.solverName)
  expect(observedPhases).toContain("portPointPathingSolver")
  expect(observedPhases).toContain("highDensityRouteSolver")
})

test("async stepAsync solvers report each phase transition without calling blocking solve", async (): Promise<void> => {
  let stepCalls = 0
  const solver = {
    solved: false,
    failed: false,
    iterations: 0,
    currentPipelineStepIndex: 0,
    pipelineDef: [
      { solverName: "preprocessSimpleRouteJsonSolver" },
      { solverName: "highDensityRouteSolver" },
      { solverName: "lengthMatchingPostProcessingSolver" },
    ],
    startTimeOfPhase: {
      preprocessSimpleRouteJsonSolver: 0,
      highDensityRouteSolver: 5,
      lengthMatchingPostProcessingSolver: 15,
    },
    timeSpentOnPhase: {
      preprocessSimpleRouteJsonSolver: 5,
      highDensityRouteSolver: 10,
      lengthMatchingPostProcessingSolver: 8,
    },
    step(): void {
      stepCalls++
    },
    async stepAsync(): Promise<void> {
      this.iterations++
      if (this.iterations === 2) this.currentPipelineStepIndex = 1
      if (this.iterations === 4) this.currentPipelineStepIndex = 2
      if (this.iterations === 6) this.solved = true
    },
    async solveAsync(): Promise<void> {
      while (!this.solved && !this.failed) {
        await this.stepAsync()
      }
    },
    solve(): void {
      throw new Error("requires async execution")
    },
  }
  const task: BenchmarkTask = {
    datasetName: "test",
    solverName: "AutoroutingPipelineSolver9_Networked",
    scenarioName: "async-step-phases",
    sampleNumber: 1,
    scenario: emptyScenario,
  }
  const reports: WorkerProgress[] = []
  await solveWithProgress(task, solver, performance.now(), {
    progressIntervalMs: Infinity,
    onProgress: (progress): void => {
      reports.push(progress)
    },
  })

  expect(solver.solved).toBe(true)
  expect(stepCalls).toBe(0)
  expect(reports.map((report) => report.phaseName)).toEqual([
    "preprocessSimpleRouteJsonSolver",
    "highDensityRouteSolver",
    "lengthMatchingPostProcessingSolver",
    "lengthMatchingPostProcessingSolver",
  ])
})
