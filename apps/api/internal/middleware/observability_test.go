package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestResolveExpVariant(t *testing.T) {
	tests := []struct {
		name      string
		expActive string
		expMode   string
		rawHeader string
		want      string
	}{
		{name: "inactive forces none even when mode and header are treatment", expActive: "none", expMode: "treatment", rawHeader: "treatment", want: "none"},
		{name: "invalid expActive falls back to none", expActive: "bogus_exp", expMode: "ab", rawHeader: "treatment", want: "none"},
		{name: "forced control overrides stale treatment header (kill-switch)", expActive: "pdp_rsc", expMode: "control", rawHeader: "treatment", want: "control"},
		{name: "forced treatment overrides control header", expActive: "cwv_v1", expMode: "treatment", rawHeader: "control", want: "treatment"},
		{name: "invalid expMode falls back to forced control", expActive: "pdp_rsc", expMode: "invalid_mode", rawHeader: "treatment", want: "control"},
		{name: "ab mode honors control header", expActive: "pdp_rsc", expMode: "ab", rawHeader: "control", want: "control"},
		{name: "ab mode honors case/whitespace treatment header", expActive: "pdp_rsc", expMode: "ab", rawHeader: "  TREATMENT\t", want: "treatment"},
		{name: "ab mode maps missing header to none", expActive: "pdp_rsc", expMode: "ab", rawHeader: "", want: "none"},
		{name: "ab mode rejects spoofed high-cardinality header to none", expActive: "pdp_rsc", expMode: "ab", rawHeader: "evil_user_12345", want: "none"},
		{name: "ab mode maps explicit none header to none", expActive: "search_v1", expMode: "ab", rawHeader: "none", want: "none"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ResolveExpVariant(tc.expActive, tc.expMode, tc.rawHeader)
			if got != tc.want {
				t.Fatalf("ResolveExpVariant(%q, %q, %q) = %q, want %q",
					tc.expActive, tc.expMode, tc.rawHeader, got, tc.want)
			}
		})
	}
}

func TestExpVariantContextDefault(t *testing.T) {
	if got := ExpVariant(context.Background()); got != "none" {
		t.Fatalf("ExpVariant(empty ctx) = %q, want %q", got, "none")
	}
	if got := ExpVariant(nil); got != "none" {
		t.Fatalf("ExpVariant(nil) = %q, want %q", got, "none")
	}
}

func extractMetricAttrSets(t *testing.T, rm metricdata.ResourceMetrics) map[string][]attribute.Set {
	t.Helper()
	out := make(map[string][]attribute.Set)
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			switch agg := m.Data.(type) {
			case metricdata.Histogram[float64]:
				for _, dp := range agg.DataPoints {
					out[m.Name] = append(out[m.Name], dp.Attributes)
				}
			case metricdata.Histogram[int64]:
				for _, dp := range agg.DataPoints {
					out[m.Name] = append(out[m.Name], dp.Attributes)
				}
			case metricdata.Sum[int64]:
				for _, dp := range agg.DataPoints {
					out[m.Name] = append(out[m.Name], dp.Attributes)
				}
			default:
				t.Fatalf("unsupported aggregation %T for %q — extend the guardrail", agg, m.Name)
			}
		}
	}
	return out
}

func TestObservabilityWithConfigTelemetryAndCardinality(t *testing.T) {
	tests := []struct {
		name           string
		obsCfg         ObservabilityConfig
		headerVariant  string
		wantVariant    string
		wantExpActive  string
		wantFFSQLBatch bool
	}{
		{
			name:           "ab mode with treatment header",
			obsCfg:         ObservabilityConfig{ExpActive: "pdp_rsc", ExpMode: "ab", FFSQLBatch: true},
			headerVariant:  "treatment",
			wantVariant:    "treatment",
			wantExpActive:  "pdp_rsc",
			wantFFSQLBatch: true,
		},
		{
			name:           "ab mode with spoofed high-cardinality header falls back to none",
			obsCfg:         ObservabilityConfig{ExpActive: "cwv_v1", ExpMode: "ab", FFSQLBatch: false},
			headerVariant:  "evil_high_card_slug_999",
			wantVariant:    "none",
			wantExpActive:  "cwv_v1",
			wantFFSQLBatch: false,
		},
		{
			name:           "kill-switch forced control overrides stale treatment header",
			obsCfg:         ObservabilityConfig{ExpActive: "pdp_rsc", ExpMode: "control", FFSQLBatch: true},
			headerVariant:  "treatment",
			wantVariant:    "control",
			wantExpActive:  "pdp_rsc",
			wantFFSQLBatch: true,
		},
		{
			name:           "inactive experiment forces none",
			obsCfg:         ObservabilityConfig{ExpActive: "none", ExpMode: "treatment", FFSQLBatch: false},
			headerVariant:  "treatment",
			wantVariant:    "none",
			wantExpActive:  "none",
			wantFFSQLBatch: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			prevMeterProvider := otel.GetMeterProvider()
			prevTracerProvider := otel.GetTracerProvider()
			t.Cleanup(func() {
				otel.SetMeterProvider(prevMeterProvider)
				otel.SetTracerProvider(prevTracerProvider)
			})

			reader := sdkmetric.NewManualReader()
			mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
			otel.SetMeterProvider(mp)
			t.Cleanup(func() { _ = mp.Shutdown(context.Background()) })

			spanExp := tracetest.NewInMemoryExporter()
			tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(spanExp))
			otel.SetTracerProvider(tp)
			t.Cleanup(func() { _ = tp.Shutdown(context.Background()) })

			var logBuf bytes.Buffer
			logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

			var seenInHandler string
			mux := http.NewServeMux()
			mux.HandleFunc("GET /api/products", func(w http.ResponseWriter, r *http.Request) {
				seenInHandler = ExpVariant(r.Context())
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"products":[]}`))
			})

			h := ObservabilityWithConfig(logger, tc.obsCfg)(mux)

			req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
			if tc.headerVariant != "" {
				req.Header.Set(ExpVariantHeader, tc.headerVariant)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			if seenInHandler != tc.wantVariant {
				t.Fatalf("downstream ExpVariant(ctx) = %q, want %q", seenInHandler, tc.wantVariant)
			}

			// 1. Verify Mimir metrics: exp.variant present on the 3 HTTP metrics,
			//    and exp.active / flags.sql_batch NEVER present on ANY metric.
			var rm metricdata.ResourceMetrics
			if err := reader.Collect(context.Background(), &rm); err != nil {
				t.Fatalf("reader.Collect failed: %v", err)
			}
			attrSetsByMetric := extractMetricAttrSets(t, rm)

			expectedMetrics := []string{
				"http.server.request.duration",
				"http.server.response.body.size",
				"http.server.requests_total",
			}
			for _, metricName := range expectedMetrics {
				sets := attrSetsByMetric[metricName]
				if len(sets) == 0 {
					t.Fatalf("expected metric %q to be recorded", metricName)
				}
				for _, set := range sets {
					v, ok := set.Value(attribute.Key("exp.variant"))
					if !ok {
						t.Fatalf("metric %q missing exp.variant label", metricName)
					}
					if v.AsString() != tc.wantVariant {
						t.Fatalf("metric %q exp.variant = %q, want %q", metricName, v.AsString(), tc.wantVariant)
					}
				}
			}

			for metricName, sets := range attrSetsByMetric {
				for _, set := range sets {
					if _, hasActive := set.Value(attribute.Key("exp.active")); hasActive {
						t.Fatalf("Mimir cardinality violation: metric %q MUST NOT have exp.active label", metricName)
					}
					if _, hasFlag := set.Value(attribute.Key("flags.sql_batch")); hasFlag {
						t.Fatalf("Mimir cardinality violation: metric %q MUST NOT have flags.sql_batch label", metricName)
					}
				}
			}

			// 2. Verify Tempo span attributes include exp.variant, exp.active, and flags.sql_batch.
			spans := spanExp.GetSpans()
			if len(spans) != 1 {
				t.Fatalf("expected 1 exported span, got %d", len(spans))
			}
			spanAttrs := attribute.NewSet(spans[0].Attributes...)
			if v, ok := spanAttrs.Value(attribute.Key("exp.variant")); !ok || v.AsString() != tc.wantVariant {
				t.Fatalf("span exp.variant = (%v, %q), want %q", ok, v.AsString(), tc.wantVariant)
			}
			if v, ok := spanAttrs.Value(attribute.Key("exp.active")); !ok || v.AsString() != tc.wantExpActive {
				t.Fatalf("span exp.active = (%v, %q), want %q", ok, v.AsString(), tc.wantExpActive)
			}
			if v, ok := spanAttrs.Value(attribute.Key("flags.sql_batch")); !ok || v.AsBool() != tc.wantFFSQLBatch {
				t.Fatalf("span flags.sql_batch = (%v, %v), want %v", ok, v.AsBool(), tc.wantFFSQLBatch)
			}

			// 3. Verify Loki structured log carries exp_variant, exp_active, and ff_sql_batch.
			logLine := strings.TrimSpace(logBuf.String())
			if logLine == "" {
				t.Fatalf("expected http_request structured log output")
			}
			var record map[string]any
			if err := json.Unmarshal([]byte(logLine), &record); err != nil {
				t.Fatalf("failed to parse JSON log %q: %v", logLine, err)
			}
			if record["msg"] != "http_request" {
				t.Fatalf("log msg = %v, want http_request", record["msg"])
			}
			if record["exp_variant"] != tc.wantVariant {
				t.Fatalf("log exp_variant = %v, want %q", record["exp_variant"], tc.wantVariant)
			}
			if record["exp_active"] != tc.wantExpActive {
				t.Fatalf("log exp_active = %v, want %q", record["exp_active"], tc.wantExpActive)
			}
			if record["ff_sql_batch"] != tc.wantFFSQLBatch {
				t.Fatalf("log ff_sql_batch = %v, want %v", record["ff_sql_batch"], tc.wantFFSQLBatch)
			}
		})
	}
}
