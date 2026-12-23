import type { CreateRunRequest, RunRecord, SimulatorConfig } from "./types.ts";
import { runApiBurst } from "./runners/apiRunner.ts";
import { runBrowserSimulation } from "./runners/browser/browserRunner.ts";
import { MemoryRunStore, type RunExportFilter, type RunStore } from "./store/runStore.ts";
import { NoopSimulatorTelemetry, type TelemetryExporter } from "./telemetry/otlp.ts";

export class RunManager {
  private controllers = new Map<string, AbortController>();
  private activeBrowserRun = false;

  constructor(
    private readonly cfg: SimulatorConfig,
    private readonly store: RunStore = new MemoryRunStore(),
    private readonly telemetry: TelemetryExporter = new NoopSimulatorTelemetry()
  ) {}

  listRuns(limit = 50): RunRecord[] {
    return this.store.list(limit);
  }

  getRun(id: string): RunRecord | undefined {
    return this.store.get(id);
  }

  exportRuns(filter?: RunExportFilter): RunRecord[] {
    return this.store.exportRuns(filter);
  }

  async startRun(req: CreateRunRequest): Promise<{ record: RunRecord; done: Promise<RunRecord> }> {
    if (req.mode === "browser" && this.activeBrowserRun) {
      throw new Error("A browser simulation run is already in progress. Wait for it to finish or cancel it first to protect VPS RAM.");
    }

    const id = "run_" + crypto.randomUUID().slice(0, 12);
    const record: RunRecord = {
      id,
      mode: req.mode,
      status: "queued",
      created_at: new Date().toISOString(),
      config: req.mode === "browser" ? { ...(req.browser || {}) } : { ...(req.api || {}) },
    };

    this.store.save(record);

    const controller = new AbortController();
    this.controllers.set(id, controller);
    const traceCtx = this.telemetry.startRunTrace();

    const done = (async (): Promise<RunRecord> => {
      record.status = "running";
      record.started_at = new Date().toISOString();
      this.store.save(record);
      if (req.mode === "browser") {
        this.activeBrowserRun = true;
      }

      try {
        if (req.mode === "api") {
          record.summary = await runApiBurst(this.cfg, req.api, controller.signal, traceCtx);
        } else {
          record.summary = await runBrowserSimulation(this.cfg, req.browser, controller.signal);
        }
        record.status = controller.signal.aborted ? "cancelled" : "completed";
      } catch (err) {
        record.status = controller.signal.aborted ? "cancelled" : "failed";
        record.error = err instanceof Error ? err.message : String(err);
      } finally {
        record.finished_at = new Date().toISOString();
        this.store.save(record);
        this.controllers.delete(id);
        if (req.mode === "browser") {
          this.activeBrowserRun = false;
        }
        await this.telemetry.recordCompletedRun(record, traceCtx);
      }
      return record;
    })();

    return { record, done };
  }

  cancelRun(id: string): RunRecord | undefined {
    const record = this.store.get(id);
    if (!record) return undefined;
    const ctrl = this.controllers.get(id);
    if (ctrl) {
      ctrl.abort();
      record.status = "cancelled";
      this.store.save(record);
    }
    return record;
  }
}
