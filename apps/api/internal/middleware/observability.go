package middleware

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/lab-ecommerce-legacy/api/internal/config"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/propagation"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"
)

const ExpVariantHeader = "x-exp-variant"

const expVariantContextKey contextKey = "exp_variant"

// ObservabilityConfig controls experiment attribution and feature-flag metadata
// attached to HTTP telemetry (Mimir metrics vs Tempo spans / Loki logs).
type ObservabilityConfig struct {
	ExpActive  string
	ExpMode    string
	FFSQLBatch bool
}

// ExpVariant returns the server-resolved experiment variant stored on ctx ("none" | "control" | "treatment").
func ExpVariant(ctx context.Context) string {
	if ctx == nil {
		return "none"
	}
	if val, ok := ctx.Value(expVariantContextKey).(string); ok && val != "" {
		return val
	}
	return "none"
}

// ResolveExpVariant resolves the authoritative exp.variant label for an API request (ADR 0002 §2-§3):
//  1. EXP_ACTIVE == "none" -> "none"
//  2. EXP_MODE == "control" | "treatment" -> EXP_MODE (instant kill-switch / graduation)
//  3. EXP_MODE == "ab" -> "control" | "treatment" from header, else "none" (closed allowlist)
func ResolveExpVariant(expActive, expMode, rawHeader string) string {
	if config.NormalizeExpActive(expActive) == "none" {
		return "none"
	}
	mode := config.NormalizeExpMode(expMode)
	if mode == "control" || mode == "treatment" {
		return mode
	}
	switch strings.ToLower(strings.TrimSpace(rawHeader)) {
	case "control":
		return "control"
	case "treatment":
		return "treatment"
	default:
		return "none"
	}
}

type responseRecorder struct {
	http.ResponseWriter
	status      int
	bytes       int
	wroteHeader bool
}

func (rr *responseRecorder) WriteHeader(code int) {
	if code >= 100 && code < 200 {
		rr.ResponseWriter.WriteHeader(code)
		return
	}
	if rr.wroteHeader {
		return
	}
	rr.status = code
	rr.wroteHeader = true
	rr.ResponseWriter.WriteHeader(code)
}

func (rr *responseRecorder) Write(p []byte) (int, error) {
	if !rr.wroteHeader {
		rr.status = http.StatusOK
		rr.wroteHeader = true
	}
	n, err := rr.ResponseWriter.Write(p)
	rr.bytes += n
	return n, err
}

func (rr *responseRecorder) Unwrap() http.ResponseWriter {
	return rr.ResponseWriter
}

func Observability(logger *slog.Logger) func(http.Handler) http.Handler {
	return ObservabilityWithConfig(logger, ObservabilityConfig{
		ExpActive: "none",
		ExpMode:   "control",
	})
}

func ObservabilityWithConfig(logger *slog.Logger, obsCfg ObservabilityConfig) func(http.Handler) http.Handler {
	expActive := config.NormalizeExpActive(obsCfg.ExpActive)
	expMode := config.NormalizeExpMode(obsCfg.ExpMode)

	tracer := otel.Tracer("ecommerce-api/http")
	meter := otel.Meter("ecommerce-api/http")

	reqDurationMs, _ := meter.Float64Histogram(
		"http.server.request.duration",
		metric.WithDescription("HTTP server request duration in milliseconds"),
		metric.WithUnit("ms"),
		metric.WithExplicitBucketBoundaries(5, 15, 30, 60, 100, 150, 200, 300, 500, 1000, 2500),
	)
	respBodySize, _ := meter.Int64Histogram(
		"http.server.response.body.size",
		metric.WithDescription("HTTP server response body size in bytes"),
		metric.WithUnit("By"),
		metric.WithExplicitBucketBoundaries(256, 1024, 4096, 16384, 32768, 65536, 131072, 262144),
	)
	reqCount, _ := meter.Int64Counter(
		"http.server.requests_total",
		metric.WithDescription("Total HTTP requests handled by API"),
	)
	rateLimitedCount, _ := meter.Int64Counter(
		"http.server.rate_limited_total",
		metric.WithDescription("Total HTTP 429 rate-limited responses"),
	)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/health" {
				next.ServeHTTP(w, r)
				return
			}

			start := time.Now()
			ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))

			trafficType := "real"
			if IsSynthetic(ctx) {
				trafficType = "synthetic"
			}

			expVariant := ResolveExpVariant(expActive, expMode, r.Header.Get(ExpVariantHeader))
			ctx = context.WithValue(ctx, expVariantContextKey, expVariant)

			ctx, span := tracer.Start(ctx, r.Method+" "+r.URL.Path,
				trace.WithSpanKind(trace.SpanKindServer),
				trace.WithAttributes(
					semconv.HTTPRequestMethodKey.String(r.Method),
					attribute.String("traffic.type", trafficType),
					attribute.String("exp.variant", expVariant),
					attribute.String("exp.active", expActive),
					attribute.Bool("flags.sql_batch", obsCfg.FFSQLBatch),
				),
			)
			defer span.End()

			sc := span.SpanContext()
			if sc.IsValid() {
				w.Header().Set("Server-Timing", fmt.Sprintf(`traceparent;desc="00-%s-%s-01"`, sc.TraceID().String(), sc.SpanID().String()))
			}

			rec := &responseRecorder{ResponseWriter: w, status: http.StatusOK}
			reqWithCtx := r.WithContext(ctx)
			next.ServeHTTP(rec, reqWithCtx)

			durationMs := float64(time.Since(start).Microseconds()) / 1000.0
			route := normalizeGoRoute(reqWithCtx.Pattern, r.Method, r.URL.Path)

			span.SetName(route)
			span.SetAttributes(
				semconv.HTTPRoute(route),
				semconv.HTTPResponseStatusCode(rec.status),
				attribute.Int("http.response.body.size", rec.bytes),
			)
			if rec.status >= 500 {
				span.SetStatus(codes.Error, http.StatusText(rec.status))
			}

			// Strict Mimir cardinality guardrail (ADR 0002 §3):
			// Only closed-allowlist `exp.variant` is attached to HTTP decision metrics;
			// `exp.active` and `flags.sql_batch` stay exclusively on Tempo spans and Loki logs.
			metricAttrs := metric.WithAttributes(
				semconv.HTTPRequestMethodKey.String(r.Method),
				semconv.HTTPRoute(route),
				attribute.Int("http.response.status_code", rec.status),
				attribute.String("traffic.type", trafficType),
				attribute.String("exp.variant", expVariant),
			)

			reqDurationMs.Record(ctx, durationMs, metricAttrs)
			respBodySize.Record(ctx, int64(rec.bytes), metricAttrs)
			reqCount.Add(ctx, 1, metricAttrs)

			if rec.status == http.StatusTooManyRequests {
				rateLimitedCount.Add(ctx, 1, metric.WithAttributes(
					semconv.HTTPRoute(route),
					attribute.String("traffic.type", trafficType),
				))
			}

			if logger != nil {
				level := slog.LevelInfo
				if rec.status >= 500 {
					level = slog.LevelError
				} else if rec.status >= 400 {
					level = slog.LevelWarn
				}
				logger.Log(ctx, level, "http_request",
					slog.String("method", r.Method),
					slog.String("route", route),
					slog.Int("status", rec.status),
					slog.Float64("duration_ms", durationMs),
					slog.Int("response_bytes", rec.bytes),
					slog.String("traffic_type", trafficType),
					slog.String("exp_variant", expVariant),
					slog.String("exp_active", expActive),
					slog.Bool("ff_sql_batch", obsCfg.FFSQLBatch),
					slog.String("trace_id", sc.TraceID().String()),
					slog.String("span_id", sc.SpanID().String()),
				)
			}
		})
	}
}

func normalizeGoRoute(pattern, method, path string) string {
	if pattern != "" {
		return pattern
	}
	if path == "/" {
		return method + " /"
	}
	if strings.HasPrefix(path, "/api/") {
		return method + " /api/*"
	}
	return method + " /*"
}
