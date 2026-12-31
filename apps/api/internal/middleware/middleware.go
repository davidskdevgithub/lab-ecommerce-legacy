package middleware

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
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
					appendVary(w.Header(), "Origin")
				}
			}

			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, x-synthetic-traffic-key, x-cart-session, x-exp-variant, If-None-Match, traceparent, tracestate")
			w.Header().Set("Access-Control-Expose-Headers", "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, Server-Timing, ETag")

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// SimulatedLatency introduces realistic variable backend jitter on /api/* endpoints.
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
			w.Header().Set("Cache-Control", NoStoreCacheControl)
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

const (
	PublicCatalogCacheControl = "public, max-age=30, stale-while-revalidate=120"
	NoStoreCacheControl       = "no-store"
)

func appendVary(h http.Header, tokens ...string) {
	existing := h.Values("Vary")
	merged := make([]string, 0, len(existing)+len(tokens))
	seen := make(map[string]struct{}, len(existing)+len(tokens))

	addTokens := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			token := strings.TrimSpace(part)
			if token == "" {
				continue
			}
			key := strings.ToLower(token)
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			merged = append(merged, token)
		}
	}

	for _, v := range existing {
		addTokens(v)
	}
	for _, t := range tokens {
		addTokens(t)
	}
	if len(merged) > 0 {
		h.Set("Vary", strings.Join(merged, ", "))
	}
}

func statusAllowsBody(code int) bool {
	if code >= 100 && code < 200 {
		return false
	}
	return code != http.StatusNoContent &&
		code != http.StatusResetContent &&
		code != http.StatusNotModified
}

func acceptsGzip(headerValues []string) bool {
	foundGzip := false
	starAcceptable := false
	for _, raw := range headerValues {
		for _, item := range strings.Split(raw, ",") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			parts := strings.Split(item, ";")
			coding := strings.ToLower(strings.TrimSpace(parts[0]))
			if coding != "gzip" && coding != "x-gzip" && coding != "*" {
				continue
			}

			q := 1.0
			validQ := true
			for _, param := range parts[1:] {
				kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
				if len(kv) != 2 {
					continue
				}
				if strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
					parsed, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64)
					if err != nil || parsed < 0 || parsed > 1 {
						validQ = false
					} else {
						q = parsed
					}
					break
				}
			}

			if coding == "gzip" || coding == "x-gzip" {
				if !validQ || q == 0 {
					return false
				}
				foundGzip = true
				continue
			}

			// coding == "*"
			if validQ && q > 0 {
				starAcceptable = true
			}
		}
	}
	return foundGzip || starAcceptable
}

var gzipWriterPool = sync.Pool{
	New: func() any {
		gw, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return gw
	},
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	status      int
	headerSet   bool
	wroteHeader bool
	skipGzip    bool
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if code >= 100 && code < 200 {
		g.ResponseWriter.WriteHeader(code)
		return
	}
	if g.wroteHeader || g.headerSet {
		return
	}
	g.status = code
	g.headerSet = true

	if !statusAllowsBody(code) || g.Header().Get("Content-Encoding") != "" {
		g.skipGzip = true
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(code)
	}
}

func (g *gzipResponseWriter) commitHeaders(firstChunk []byte) {
	if g.wroteHeader {
		return
	}
	if !g.headerSet {
		g.status = http.StatusOK
		g.headerSet = true
	}
	if g.skipGzip || !statusAllowsBody(g.status) || g.Header().Get("Content-Encoding") != "" {
		g.skipGzip = true
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(g.status)
		return
	}

	if len(firstChunk) > 0 && g.Header().Get("Content-Type") == "" {
		g.Header().Set("Content-Type", http.DetectContentType(firstChunk))
	}
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.wroteHeader = true
	g.ResponseWriter.WriteHeader(g.status)

	gw := gzipWriterPool.Get().(*gzip.Writer)
	gw.Reset(g.ResponseWriter)
	g.gz = gw
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}

	g.commitHeaders(p)

	if g.skipGzip {
		return g.ResponseWriter.Write(p)
	}
	return g.gz.Write(p)
}

func (g *gzipResponseWriter) Flush() {
	g.commitHeaders(nil)
	if g.gz != nil {
		_ = g.gz.Flush()
	}
	_ = http.NewResponseController(g.ResponseWriter).Flush()
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func (g *gzipResponseWriter) close() {
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
		return
	}
	if g.headerSet && !g.wroteHeader {
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(g.status)
	}
}

// Gzip compresses eligible HTTP responses using stdlib compress/gzip.
// Intended to run inside Observability so responseRecorder measures wire bytes.
func Gzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		appendVary(w.Header(), "Accept-Encoding")

		if r.Method == http.MethodHead || !acceptsGzip(r.Header.Values("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		gw := &gzipResponseWriter{ResponseWriter: w}
		defer gw.close()
		next.ServeHTTP(gw, r)
	})
}

type cacheMode int

const (
	cacheModeNone cacheMode = iota
	cacheModePublicCatalog
	cacheModeNoStore
)

func includeQueryContainsInventory(rawQuery string) bool {
	if rawQuery == "" {
		return false
	}
	values, err := url.ParseQuery(rawQuery)
	if err != nil {
		// Fail safe to no-store on malformed query strings.
		return true
	}
	for _, raw := range values["include"] {
		for _, tok := range strings.Split(raw, ",") {
			if strings.EqualFold(strings.TrimSpace(tok), "inventory") {
				return true
			}
		}
	}
	return false
}

func classifyCachePolicy(method, path, rawQuery string) cacheMode {
	if !strings.HasPrefix(path, "/api/") {
		return cacheModeNone
	}
	if method != http.MethodGet && method != http.MethodHead {
		return cacheModeNoStore
	}

	switch path {
	case "/api/banners", "/api/categories", "/api/products":
		return cacheModePublicCatalog
	case "/api/search", "/api/cart", "/api/checkout":
		return cacheModeNoStore
	}

	if strings.HasPrefix(path, "/api/cart/") || strings.HasPrefix(path, "/api/synthetic/") {
		return cacheModeNoStore
	}

	if strings.HasPrefix(path, "/api/products/") {
		rest := strings.TrimPrefix(path, "/api/products/")
		parts := strings.Split(rest, "/")
		if len(parts) == 1 && parts[0] != "" {
			if includeQueryContainsInventory(rawQuery) {
				return cacheModeNoStore
			}
			return cacheModePublicCatalog
		}
		if len(parts) == 2 && parts[0] != "" {
			switch parts[1] {
			case "variants", "reviews", "recommendations":
				return cacheModePublicCatalog
			case "inventory":
				return cacheModeNoStore
			}
		}
	}

	return cacheModeNoStore
}

func computeWeakETag(body []byte) string {
	sum := sha256.Sum256(body)
	return fmt.Sprintf(`W/"%x"`, sum[:16])
}

func extractETagOpaque(tag string) (string, bool) {
	s := strings.TrimSpace(tag)
	if strings.HasPrefix(s, "W/") {
		s = s[2:]
	}
	if len(s) < 2 || s[0] != '"' || s[len(s)-1] != '"' {
		return "", false
	}
	return s[1 : len(s)-1], true
}

func ifNoneMatchMatches(headers []string, currentETag string) bool {
	targetOpaque, ok := extractETagOpaque(currentETag)
	if !ok {
		return false
	}

	for _, raw := range headers {
		s := strings.TrimSpace(raw)
		for len(s) > 0 {
			s = strings.TrimLeft(s, " \t,")
			if s == "" {
				break
			}
			if s[0] == '*' {
				rest := strings.TrimLeft(s[1:], " \t")
				if rest == "" || rest[0] == ',' {
					return true
				}
				if idx := strings.IndexByte(s, ','); idx >= 0 {
					s = s[idx+1:]
					continue
				}
				break
			}

			candidate := s
			if strings.HasPrefix(candidate, "W/") {
				candidate = candidate[2:]
			}
			if len(candidate) == 0 || candidate[0] != '"' {
				if idx := strings.IndexByte(s, ','); idx >= 0 {
					s = s[idx+1:]
					continue
				}
				break
			}

			endQuote := strings.IndexByte(candidate[1:], '"')
			if endQuote < 0 {
				break
			}
			opaque := candidate[1 : 1+endQuote]
			after := candidate[1+endQuote+1:]
			afterTrimmed := strings.TrimLeft(after, " \t")
			if afterTrimmed == "" || afterTrimmed[0] == ',' {
				if opaque == targetOpaque {
					return true
				}
				s = afterTrimmed
				continue
			}

			if idx := strings.IndexByte(after, ','); idx >= 0 {
				s = after[idx+1:]
				continue
			}
			break
		}
	}
	return false
}

type cacheResponseBuffer struct {
	header      http.Header
	body        bytes.Buffer
	status      int
	wroteHeader bool
}

func newCacheResponseBuffer() *cacheResponseBuffer {
	return &cacheResponseBuffer{
		header: make(http.Header),
		status: http.StatusOK,
	}
}

func (b *cacheResponseBuffer) Header() http.Header {
	return b.header
}

func (b *cacheResponseBuffer) WriteHeader(code int) {
	if code >= 100 && code < 200 {
		return
	}
	if b.wroteHeader {
		return
	}
	b.status = code
	b.wroteHeader = true
}

func (b *cacheResponseBuffer) Write(p []byte) (int, error) {
	if !b.wroteHeader {
		b.status = http.StatusOK
		b.wroteHeader = true
	}
	return b.body.Write(p)
}

func copyBufferedHeaders(dst, src http.Header) {
	for k, vals := range src {
		if strings.EqualFold(k, "Vary") {
			for _, v := range vals {
				appendVary(dst, v)
			}
			continue
		}
		dst[k] = append([]string(nil), vals...)
	}
}

// CachePolicy applies ADR 0004 HTTP caching, Vary, weak ETag, and 304 Not Modified rules.
// Intended to run inside Gzip so ETag is computed on the uncompressed payload.
func CachePolicy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mode := classifyCachePolicy(r.Method, r.URL.Path, r.URL.RawQuery)
		switch mode {
		case cacheModeNone:
			next.ServeHTTP(w, r)
			return

		case cacheModeNoStore:
			w.Header().Set("Cache-Control", NoStoreCacheControl)
			appendVary(w.Header(), "Accept-Encoding", "x-exp-variant")
			next.ServeHTTP(w, r)
			return

		case cacheModePublicCatalog:
			buf := newCacheResponseBuffer()
			next.ServeHTTP(buf, r)

			copyBufferedHeaders(w.Header(), buf.header)
			appendVary(w.Header(), "Accept-Encoding", "x-exp-variant")

			if buf.status != http.StatusOK {
				w.Header().Del("ETag")
				w.Header().Set("Cache-Control", NoStoreCacheControl)
				body := buf.body.Bytes()
				if statusAllowsBody(buf.status) {
					w.Header().Set("Content-Length", strconv.Itoa(len(body)))
				} else {
					w.Header().Del("Content-Length")
					w.Header().Del("Content-Type")
				}
				w.WriteHeader(buf.status)
				if r.Method != http.MethodHead && statusAllowsBody(buf.status) && len(body) > 0 {
					_, _ = w.Write(body)
				}
				return
			}

			body := buf.body.Bytes()
			etag := computeWeakETag(body)
			w.Header().Set("ETag", etag)
			w.Header().Set("Cache-Control", PublicCatalogCacheControl)

			if ifNoneMatchMatches(r.Header.Values("If-None-Match"), etag) {
				w.Header().Del("Content-Length")
				w.Header().Del("Content-Type")
				w.WriteHeader(http.StatusNotModified)
				return
			}

			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead && len(body) > 0 {
				_, _ = w.Write(body)
			}
		}
	})
}
