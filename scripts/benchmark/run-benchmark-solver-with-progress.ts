import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import type { BenchmarkTask } from "./benchmark-types"

export type ProgressSteppableSolver = {
  solved?: boolean
  failed?: boolean
  timeToSolve?: number
  step?: () => void
  stepAsync?: () => Promise<void>
  solve?: () => void | Promise<void>
  solveAsync?: (runtime?: SolverRuntimeExecutor) => Promise<void>
}

export type RunBenchmarkSolverWithProgressOptions = {
  task: BenchmarkTask
  solver: ProgressSteppableSolver
  progressIntervalMs: number
  hasProgressListener: boolean
  emitProgress: (force?: boolean) => void
}

const getThreadCount = (task: BenchmarkTask): number => task.threads ?? 1

const runAsyncSolver = async ({
  task,
  solver,
  progressIntervalMs,
  hasProgressListener,
  emitProgress,
}: RunBenchmarkSolverWithProgressOptions): Promise<void> => {
  const interval =
    hasProgressListener && progressIntervalMs > 0
      ? setInterval(() => emitProgress(true), progressIntervalMs)
      : null
  let runtime:
    | (SolverRuntimeExecutor & { dispose(): Promise<void> })
    | undefined
  try {
    if (getThreadCount(task) > 1) {
      const { createAutorouterSolverRuntime } = await import(
        "../../lib/runtime/bun"
      )
      runtime = createAutorouterSolverRuntime({
        workerCount: getThreadCount(task),
        requireWorker: true,
      })
    }
    await solver.solveAsync!(runtime)
  } finally {
    if (interval) {
      clearInterval(interval)
    }
    await runtime?.dispose()
  }
  emitProgress(true)
}

const runSingleStepLoop = async ({
  solver,
  emitProgress,
}: Pick<
  RunBenchmarkSolverWithProgressOptions,
  "solver" | "emitProgress"
>): Promise<void> => {
  const solveStartedAt = Date.now()
  while (!solver.solved && !solver.failed) {
    if (typeof solver.stepAsync === "function") {
      await solver.stepAsync()
    } else {
      solver.step!()
    }
    emitProgress()
  }
  solver.timeToSolve = Date.now() - solveStartedAt
  emitProgress(true)
}

/**
 * Runs a benchmark solver to completion while ensuring single-threaded solvers
 * report stage transitions synchronously via stepAsync()/step().
 */
export const runBenchmarkSolverWithProgress = async (
  options: RunBenchmarkSolverWithProgressOptions,
): Promise<void> => {
  const { task, solver, emitProgress } = options
  const threads = getThreadCount(task)

  if (
    threads > 1 &&
    ((task.solverConstructorName ?? task.solverName) !==
      "AutoroutingPipelineSolver9_PreloadedTraceGraph" ||
      typeof solver.solveAsync !== "function")
  ) {
    throw new Error("--threads > 1 requires Pipeline9_PreloadedTraceGraph")
  }

  if (typeof solver.solveAsync === "function" && threads > 1) {
    await runAsyncSolver(options)
    return
  }

  if (
    typeof solver.stepAsync === "function" ||
    typeof solver.step === "function"
  ) {
    await runSingleStepLoop({ solver, emitProgress })
    return
  }

  if (typeof solver.solveAsync === "function") {
    await runAsyncSolver(options)
    return
  }

  if (typeof solver.solve === "function") {
    await solver.solve()
    emitProgress(true)
    return
  }

  throw new Error(
    "Solver does not implement step(), stepAsync(), solve(), or solveAsync()",
  )
}
