import type { CreateRunRequest, RunRecord, SimulatorConfig } from "./types.ts";
import { runApiBurst } from "./runners/apiRunner.ts";
import { runBrowserSimulation } from "./runners/browserRunner.ts";

const MAX_STORED_RUNS = 50;

export class RunManager {
  private runs = new Map<string, RunRecord>();
  private runOrder: string[] = [];
  private controllers = new Map<string, AbortController>();
  private activeBrowserRun = false;

  constructor(private readonly cfg: SimulatorConfig) {}

  listRuns(): RunRecord[] {
    return [...this.runOrder]
      .reverse()
      .map((id) => this.runs.get(id))
      .filter((r): r is RunRecord => Boolean(r));
  }

  getRun(id: string): RunRecord | undefined {
    return this.runs.get(id);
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

    this.storeRun(record);

    const controller = new AbortController();
    this.controllers.set(id, controller);

    const done = (async (): Promise<RunRecord> => {
      record.status = "running";
      record.started_at = new Date().toISOString();
      if (req.mode === "browser") {
        this.activeBrowserRun = true;
      }

      try {
        if (req.mode === "api") {
          record.summary = await runApiBurst(this.cfg, req.api, controller.signal);
        } else {
          record.summary = await runBrowserSimulation(this.cfg, req.browser, controller.signal);
        }
        record.status = controller.signal.aborted ? "cancelled" : "completed";
      } catch (err) {
        record.status = controller.signal.aborted ? "cancelled" : "failed";
        record.error = err instanceof Error ? err.message : String(err);
      } finally {
        record.finished_at = new Date().toISOString();
        this.controllers.delete(id);
        if (req.mode === "browser") {
          this.activeBrowserRun = false;
        }
      }
      return record;
    })();

    return { record, done };
  }

  cancelRun(id: string): RunRecord | undefined {
    const record = this.runs.get(id);
    if (!record) return undefined;
    const ctrl = this.controllers.get(id);
    if (ctrl) {
      ctrl.abort();
      record.status = "cancelled";
    }
    return record;
  }

  private storeRun(record: RunRecord) {
    this.runs.set(record.id, record);
    this.runOrder.push(record.id);
    while (this.runOrder.length > MAX_STORED_RUNS) {
      const oldest = this.runOrder.shift();
      if (oldest && !this.controllers.has(oldest)) {
        this.runs.delete(oldest);
      }
    }
  }
}
