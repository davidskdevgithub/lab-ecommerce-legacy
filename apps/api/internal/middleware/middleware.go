package middleware

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"math/rand/v2"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
)

type contextKey string

const syntheticContextKey contextKey = "is_synthetic_traffic"

const SyntheticHeader = "x-synthetic-traffic-key"

func IsSynthetic(ctx context.Context) bool {
	val, _ := ctx.Value(syntheticContextKey).(bool)
	return val
}

func SyntheticAuth(expectedKey string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			provided := r.Header.Get(SyntheticHeader)
			authorized := expectedKey != "" &&
				len(provided) == len(expectedKey) &&
				subtle.ConstantTimeCompare([]byte(provided), []byte(expectedKey)) == 1

			ctx := context.WithValue(r.Context(), syntheticContextKey, authorized)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func CORS(allowedOrigins []string) func(http.Handler) http.Handler {
	allowAll := false
	allowedSet := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		if o == "*" {
			allowAll = true
		}
		allowedSet[o] = struct{}{}
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if allowAll {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else if origin != "" {
				if _, ok := allowedSet[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Add("Vary", "Origin")
				}
			}

			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, x-synthetic-traffic-key, x-cart-session, traceparent, tracestate")
			w.Header().Set("Access-Control-Expose-Headers", "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, Server-Timing")

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// SimulatedLatency introduces realistic variable backend jitter on /api/* endpoints.
// Deliberately omits Cache-Control and HTTP compression to reflect legacy v0 behavior.
func SimulatedLatency(baseMS int) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if baseMS > 0 && strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/synthetic/cleanup" {
				// Realistic variable latency between 0.5x and 1.5x of baseMS
				minMS := baseMS / 2
				span := baseMS
				if span < 1 {
					span = 1
				}
				delay := time.Duration(minMS+rand.IntN(span+1)) * time.Millisecond
				_, simSpan := otel.Tracer("ecommerce-api/middleware").Start(r.Context(), "middleware.simulated_latency")
				simSpan.SetAttributes(attribute.Int64("simulated.latency_ms", delay.Milliseconds()))
				select {
				case <-time.After(delay):
					simSpan.End()
				case <-r.Context().Done():
					simSpan.End()
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

type tokenBucket struct {
	tokens     float64
	lastRefill time.Time
}

type RateLimiter struct {
	mu             sync.Mutex
	buckets        map[string]*tokenBucket
	ratePerSecond  float64
	burst          float64
	rpm            int
	lastPruneCheck time.Time
}

func NewRateLimiter(rpm, burst int) *RateLimiter {
	if rpm <= 0 {
		rpm = 60
	}
	if burst <= 0 {
		burst = 20
	}
	return &RateLimiter{
		buckets:        make(map[string]*tokenBucket),
		ratePerSecond:  float64(rpm) / 60.0,
		burst:          float64(burst),
		rpm:            rpm,
		lastPruneCheck: time.Now(),
	}
}

func (rl *RateLimiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" || r.URL.Path == "/" || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}

		// Authorized synthetic traffic bypasses rate limiting completely.
		if IsSynthetic(r.Context()) {
			w.Header().Set("X-Synthetic-Bypass", "true")
			next.ServeHTTP(w, r)
			return
		}

		ip := extractClientIP(r)
		allowed, remaining, retryAfterSec := rl.allow(ip)
		w.Header().Set("X-RateLimit-Limit", strconv.Itoa(rl.rpm))
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(remaining))

		if !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfterSec))
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error":               "rate_limit_exceeded",
				"message":             "Too many requests. Please slow down.",
				"retry_after_seconds": retryAfterSec,
			})
			return
		}

		next.ServeHTTP(w, r)
	})
}

func (rl *RateLimiter) allow(ip string) (bool, int, int) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	if now.Sub(rl.lastPruneCheck) > 5*time.Minute {
		for k, b := range rl.buckets {
			if now.Sub(b.lastRefill) > 10*time.Minute {
				delete(rl.buckets, k)
			}
		}
		rl.lastPruneCheck = now
	}

	bucket, exists := rl.buckets[ip]
	if !exists {
		bucket = &tokenBucket{
			tokens:     rl.burst,
			lastRefill: now,
		}
		rl.buckets[ip] = bucket
	}

	elapsed := now.Sub(bucket.lastRefill).Seconds()
	bucket.tokens += elapsed * rl.ratePerSecond
	if bucket.tokens > rl.burst {
		bucket.tokens = rl.burst
	}
	bucket.lastRefill = now

	if bucket.tokens < 1.0 {
		deficit := 1.0 - bucket.tokens
		retryAfter := int(deficit/rl.ratePerSecond) + 1
		return false, 0, retryAfter
	}

	bucket.tokens -= 1.0
	return true, int(bucket.tokens), 0
}

func extractClientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		if ip := strings.TrimSpace(parts[0]); ip != "" {
			return ip
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		return xri
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}
