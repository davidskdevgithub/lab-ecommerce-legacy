export type RunMode = "browser" | "api";
export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type NetworkProfile = "4g" | "slow-4g" | "none";
export type DeviceProfile = "desktop" | "mobile";
export type BrowserScenario = "happy-path" | "edge-cases";
export type ApiProfile = "mixed" | "catalog" | "pdp-waterfall" | "search";
export type ExpVariantMode = "none" | "ab" | "control" | "treatment";
export type ResolvedExpVariant = "none" | "control" | "treatment";

export interface PercentileStats {
  count: number;
  min: number;
  p50: number;
  p75: number;
  p95: number;
  max: number;
  avg: number;
}

export interface BrowserRunOptions {
  iterations?: number;
  concurrency?: number;
  networkProfile?: NetworkProfile;
  cpuSlowdownRate?: number;
  device?: DeviceProfile;
  scenario?: BrowserScenario;
  storefrontUrl?: string;
  completeCheckout?: boolean;
  expVariant?: ExpVariantMode;
}

export interface ApiRunOptions {
  requests?: number;
  concurrency?: number;
  profile?: ApiProfile;
  anonymous?: boolean;
  apiUrl?: string;
  expVariant?: ExpVariantMode;
}

export interface CreateRunRequest {
  mode: RunMode;
  sync?: boolean;
  browser?: BrowserRunOptions;
  api?: ApiRunOptions;
}

export interface BrowserStepSample {
  step: "home" | "plp" | "search" | "pdp" | "sidecart" | "checkout";
  url: string;
  duration_ms: number;
  ttfb_ms: number | null;
  lcp_ms: number | null;
  cls: number;
  inp_ms: number | null;
  transfer_bytes: number;
  request_count: number;
  console_errors: string[];
  page_errors: string[];
  http_errors: number;
}

export interface BrowserIterationResult {
  iteration: number;
  exp_variant: ResolvedExpVariant;
  ok: boolean;
  error?: string;
  order_number?: string;
  total_duration_ms: number;
  steps: BrowserStepSample[];
}

export interface BrowserStepAggregate {
  duration_ms: PercentileStats;
  ttfb_ms: PercentileStats;
  lcp_ms: PercentileStats;
  cls: PercentileStats;
  inp_ms: PercentileStats;
  transfer_bytes: PercentileStats;
  request_count: PercentileStats;
  console_errors_total: number;
  page_errors_total: number;
  http_errors_total: number;
}

export interface BrowserOverallAggregate {
  journey_duration_ms: PercentileStats;
  ttfb_ms: PercentileStats;
  lcp_ms: PercentileStats;
  cls: PercentileStats;
  inp_ms: PercentileStats;
  transfer_bytes_per_journey: PercentileStats;
  requests_per_journey: PercentileStats;
  console_errors_total: number;
  page_errors_total: number;
  http_errors_total: number;
}

export interface BrowserVariantSummary {
  iterations_requested: number;
  iterations_succeeded: number;
  iterations_failed: number;
  overall: BrowserOverallAggregate;
  by_step: Record<string, BrowserStepAggregate>;
}

export interface BrowserRunSummary {
  iterations_requested: number;
  iterations_succeeded: number;
  iterations_failed: number;
  concurrency: number;
  network_profile: NetworkProfile;
  cpu_slowdown_rate: number;
  device: DeviceProfile;
  scenario: BrowserScenario;
  exp_variant_mode: ExpVariantMode;
  orders_created: string[];
  overall: BrowserOverallAggregate;
  by_step: Record<string, BrowserStepAggregate>;
  by_variant?: Record<string, BrowserVariantSummary>;
  iterations: BrowserIterationResult[];
}

export interface ApiRunSummary {
  profile: ApiProfile;
  anonymous: boolean;
  exp_variant_mode: ExpVariantMode;
  requests_completed: number;
  concurrency: number;
  duration_ms: number;
  throughput_rps: number;
  error_count: number;
  status_codes: Record<string, number>;
  total_bytes: number;
  latency_ms: PercentileStats;
  by_endpoint: Record<
    string,
    {
      count: number;
      errors: number;
      latency_ms: PercentileStats;
    }
  >;
}

export interface RunRecord {
  id: string;
  mode: RunMode;
  status: RunStatus;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  config: Record<string, unknown>;
  error?: string;
  summary?: BrowserRunSummary | ApiRunSummary;
}

export interface SimulatorConfig {
  port: number;
  storefrontUrl: string;
  apiUrl: string;
  syntheticTrafficKey: string;
  maxBrowserConcurrency: number;
  defaultExpVariant?: ExpVariantMode;
  dbPath?: string;
  otlpEndpoint?: string;
  appVersion?: string;
  deployEnv?: string;
}
