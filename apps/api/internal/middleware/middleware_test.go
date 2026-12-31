package middleware

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"go.opentelemetry.io/otel"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

func parseHeaderTokens(values []string) []string {
	var out []string
	for _, raw := range values {
		for _, part := range strings.Split(raw, ",") {
			token := strings.TrimSpace(part)
			if token != "" {
				out = append(out, token)
			}
		}
	}
	return out
}

func assertContainsTokensNoDuplicates(t *testing.T, headerName string, values []string, required ...string) {
	t.Helper()
	tokens := parseHeaderTokens(values)
	seen := make(map[string]int, len(tokens))
	for _, tok := range tokens {
		key := strings.ToLower(tok)
		seen[key]++
		if seen[key] > 1 {
			t.Fatalf("%s header has duplicate token %q in %v", headerName, tok, values)
		}
	}
	for _, req := range required {
		if seen[strings.ToLower(req)] == 0 {
			t.Fatalf("%s header %v missing required token %q", headerName, values, req)
		}
	}
}

func gunzipBytes(t *testing.T, data []byte) []byte {
	t.Helper()
	gr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("gzip.NewReader failed: %v", err)
	}
	defer gr.Close()
	out, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("reading gzip body failed: %v", err)
	}
	return out
}

func TestCORSHeadersAndPreflight(t *testing.T) {
	handler := CORS([]string{"http://localhost:3000"})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	t.Run("preflight OPTIONS exposes ETag and allows x-exp-variant and If-None-Match", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodOptions, "/api/products", nil)
		req.Header.Set("Origin", "http://localhost:3000")
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusNoContent)
		}
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
			t.Fatalf("Access-Control-Allow-Origin = %q, want %q", got, "http://localhost:3000")
		}
		assertContainsTokensNoDuplicates(t, "Access-Control-Allow-Headers", rec.Header().Values("Access-Control-Allow-Headers"),
			"Content-Type", "x-synthetic-traffic-key", "x-cart-session", "x-exp-variant", "If-None-Match", "traceparent", "tracestate")
		assertContainsTokensNoDuplicates(t, "Access-Control-Expose-Headers", rec.Header().Values("Access-Control-Expose-Headers"),
			"Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "Server-Timing", "ETag")
		assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Origin")
	})

	t.Run("Vary Origin is preserved alongside Accept-Encoding and x-exp-variant", func(t *testing.T) {
		chain := CORS([]string{"http://localhost:3000"})(
			Gzip(
				CachePolicy(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write([]byte(`{"ok":true}`))
				})),
			),
		)

		req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		req.Header.Set("Origin", "http://localhost:3000")
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()

		chain.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Origin", "Accept-Encoding", "x-exp-variant")
	})
}

func TestGzipMiddleware(t *testing.T) {
	largePayload := `{"items":[` + strings.Repeat(`{"slug":"ethiopia-yirgacheffe","notes":"jasmine bergamot peach","price_cents":2100},`, 40) + `{"slug":"last","notes":"cocoa","price_cents":1800}]}`

	jsonHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", "99999")
		w.Header().Set("ETag", `W/"test-etag"`)
		w.Header().Set("Cache-Control", PublicCatalogCacheControl)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(largePayload))
	})

	t.Run("compresses JSON when Accept-Encoding includes gzip", func(t *testing.T) {
		h := Gzip(jsonHandler)
		req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		req.Header.Set("Accept-Encoding", "deflate, gzip, br")
		rec := httptest.NewRecorder()

		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", got)
		}
		if got := rec.Header().Get("Content-Length"); got != "" {
			t.Fatalf("Content-Length = %q, want empty when gzipped", got)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("Content-Type = %q, want application/json", got)
		}
		if got := rec.Header().Get("ETag"); got != `W/"test-etag"` {
			t.Fatalf("ETag = %q, want %q", got, `W/"test-etag"`)
		}
		if got := rec.Header().Get("Cache-Control"); got != PublicCatalogCacheControl {
			t.Fatalf("Cache-Control = %q, want %q", got, PublicCatalogCacheControl)
		}
		assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Accept-Encoding")

		if rec.Body.Len() >= len(largePayload) {
			t.Fatalf("expected compressed wire bytes (%d) < raw bytes (%d)", rec.Body.Len(), len(largePayload))
		}
		decompressed := gunzipBytes(t, rec.Body.Bytes())
		if string(decompressed) != largePayload {
			t.Fatalf("gunzipped body mismatch")
		}
	})

	t.Run("compresses JSON for Accept-Encoding wildcard and x-gzip", func(t *testing.T) {
		h := Gzip(jsonHandler)
		for _, ae := range []string{"*", "identity, *", "*;q=0.5", "x-gzip", "x-gzip;q=0.8", "*;q=0, gzip;q=1"} {
			req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
			req.Header.Set("Accept-Encoding", ae)
			rec := httptest.NewRecorder()

			h.ServeHTTP(rec, req)

			if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
				t.Fatalf("Accept-Encoding=%q: Content-Encoding = %q, want gzip", ae, got)
			}
			if string(gunzipBytes(t, rec.Body.Bytes())) != largePayload {
				t.Fatalf("Accept-Encoding=%q: gunzipped body mismatch", ae)
			}
		}
	})

	t.Run("passes uncompressed when Accept-Encoding is absent or gzip q=0", func(t *testing.T) {
		cases := []string{"", "br, deflate", "gzip;q=0", "br, gzip; q=0.0", "gzip;q=0.000", "gzip;q=0, *", "*, gzip;q=0", "x-gzip;q=0, *", "*;q=0"}
		h := Gzip(jsonHandler)
		for _, ae := range cases {
			req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
			if ae != "" {
				req.Header.Set("Accept-Encoding", ae)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if got := rec.Header().Get("Content-Encoding"); got != "" {
				t.Fatalf("Accept-Encoding=%q: Content-Encoding = %q, want empty", ae, got)
			}
			assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Accept-Encoding")
			if rec.Body.String() != largePayload {
				t.Fatalf("Accept-Encoding=%q: body mismatch", ae)
			}
		}
	})

	t.Run("does not duplicate Vary Accept-Encoding if already present", func(t *testing.T) {
		h := Gzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			appendVary(w.Header(), "Accept-Encoding", "Origin")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		}))
		req := httptest.NewRequest(http.MethodGet, "/api/banners", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()

		h.ServeHTTP(rec, req)
		assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Accept-Encoding", "Origin")
	})

	t.Run("does not corrupt 204, 205, 304, or HEAD responses", func(t *testing.T) {
		tests := []struct {
			name   string
			method string
			status int
		}{
			{name: "204 No Content", method: http.MethodDelete, status: http.StatusNoContent},
			{name: "205 Reset Content", method: http.MethodPost, status: http.StatusResetContent},
			{name: "304 Not Modified", method: http.MethodGet, status: http.StatusNotModified},
			{name: "HEAD 200", method: http.MethodHead, status: http.StatusOK},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				h := Gzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.WriteHeader(tc.status)
				}))
				req := httptest.NewRequest(tc.method, "/api/products", nil)
				req.Header.Set("Accept-Encoding", "gzip")
				rec := httptest.NewRecorder()

				h.ServeHTTP(rec, req)

				if rec.Code != tc.status {
					t.Fatalf("status = %d, want %d", rec.Code, tc.status)
				}
				if got := rec.Header().Get("Content-Encoding"); got != "" {
					t.Fatalf("Content-Encoding = %q, want empty", got)
				}
				if rec.Body.Len() != 0 {
					t.Fatalf("expected empty body, got %d bytes", rec.Body.Len())
				}
				assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Accept-Encoding")
			})
		}
	})

	t.Run("forwards 1xx interim status and still gzips final 200 response", func(t *testing.T) {
		spy := &interimSpyResponseWriter{header: make(http.Header)}
		h := Gzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Add("Link", "</app.css>; rel=preload; as=style")
			w.WriteHeader(http.StatusEarlyHints)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(largePayload))
		}))

		req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		h.ServeHTTP(spy, req)

		if len(spy.codes) != 2 || spy.codes[0] != http.StatusEarlyHints || spy.codes[1] != http.StatusOK {
			t.Fatalf("status codes = %v, want [103 200]", spy.codes)
		}
		if got := spy.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", got)
		}
		if string(gunzipBytes(t, spy.body.Bytes())) != largePayload {
			t.Fatalf("gunzipped body mismatch after 103 Early Hints")
		}
	})

	t.Run("runs inside Observability so responseRecorder measures compressed wire bytes and preserves Server-Timing", func(t *testing.T) {
		prevTP := otel.GetTracerProvider()
		tp := sdktrace.NewTracerProvider()
		otel.SetTracerProvider(tp)
		defer otel.SetTracerProvider(prevTP)

		var logBuf bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

		mux := http.NewServeMux()
		mux.HandleFunc("GET /api/products", jsonHandler)

		chain := Observability(logger)(Gzip(mux))
		req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()

		chain.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", got)
		}
		if st := rec.Header().Get("Server-Timing"); !strings.HasPrefix(st, `traceparent;desc="00-`) {
			t.Fatalf("Server-Timing = %q, want traceparent header", st)
		}

		var entry struct {
			Route         string `json:"route"`
			Status        int    `json:"status"`
			ResponseBytes int    `json:"response_bytes"`
		}
		if err := json.Unmarshal(logBuf.Bytes(), &entry); err != nil {
			t.Fatalf("failed to parse observability log %q: %v", logBuf.String(), err)
		}
		if entry.Status != http.StatusOK {
			t.Fatalf("logged status = %d, want 200", entry.Status)
		}
		if entry.Route != "GET /api/products" {
			t.Fatalf("logged route = %q, want %q", entry.Route, "GET /api/products")
		}
		if entry.ResponseBytes != rec.Body.Len() {
			t.Fatalf("logged response_bytes = %d, want compressed wire length %d", entry.ResponseBytes, rec.Body.Len())
		}
		if entry.ResponseBytes >= len(largePayload) {
			t.Fatalf("logged response_bytes (%d) should be strictly less than uncompressed size (%d)", entry.ResponseBytes, len(largePayload))
		}
	})

	t.Run("is safe for concurrent requests under race detector", func(t *testing.T) {
		h := Gzip(jsonHandler)
		var wg sync.WaitGroup
		for range 16 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
				req.Header.Set("Accept-Encoding", "gzip")
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Errorf("status = %d, want 200", rec.Code)
					return
				}
				if string(gunzipBytes(t, rec.Body.Bytes())) != largePayload {
					t.Errorf("decompressed payload mismatch")
				}
			}()
		}
		wg.Wait()
	})
}

func TestCachePolicyAndETag(t *testing.T) {
	payload := `{"products":[{"slug":"ethiopia-yirgacheffe","price_cents":2100},{"slug":"colombia-huila","price_cents":1950}]}`

	newStack := func(logBuf *bytes.Buffer) http.Handler {
		logger := slog.New(slog.NewJSONHandler(logBuf, nil))
		mux := http.NewServeMux()
		okHandler := func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(payload))
		}

		mux.HandleFunc("GET /api/banners", okHandler)
		mux.HandleFunc("GET /api/categories", okHandler)
		mux.HandleFunc("GET /api/products", okHandler)
		mux.HandleFunc("GET /api/products/{slug}", func(w http.ResponseWriter, r *http.Request) {
			if r.PathValue("slug") == "missing" {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":"not found"}`))
				return
			}
			okHandler(w, r)
		})
		mux.HandleFunc("GET /api/products/{id}/variants", okHandler)
		mux.HandleFunc("GET /api/products/{id}/reviews", okHandler)
		mux.HandleFunc("GET /api/products/{id}/recommendations", okHandler)
		mux.HandleFunc("GET /api/products/{id}/inventory", okHandler)
		mux.HandleFunc("GET /api/search", okHandler)
		mux.HandleFunc("GET /api/cart", okHandler)
		mux.HandleFunc("POST /api/cart/items", okHandler)
		mux.HandleFunc("POST /api/checkout", okHandler)
		mux.HandleFunc("DELETE /api/synthetic/cleanup", okHandler)

		return CORS([]string{"http://localhost:3000"})(
			Observability(logger)(
				Gzip(
					CachePolicy(mux),
				),
			),
		)
	}

	t.Run("public catalog endpoints return Cache-Control, weak ETag, and Vary", func(t *testing.T) {
		publicPaths := []string{
			"/api/banners",
			"/api/categories",
			"/api/products",
			"/api/products/ethiopia-yirgacheffe",
			"/api/products/1/variants",
			"/api/products/1/reviews",
			"/api/products/1/recommendations",
		}

		var logBuf bytes.Buffer
		stack := newStack(&logBuf)

		var baselineETag string
		for _, path := range publicPaths {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("Origin", "http://localhost:3000")
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()

			stack.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("%s: status = %d, want 200", path, rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != PublicCatalogCacheControl {
				t.Fatalf("%s: Cache-Control = %q, want %q", path, got, PublicCatalogCacheControl)
			}
			etag := rec.Header().Get("ETag")
			if !strings.HasPrefix(etag, `W/"`) || !strings.HasSuffix(etag, `"`) {
				t.Fatalf("%s: ETag = %q, want weak ETag W/\"...\"", path, etag)
			}
			if baselineETag == "" {
				baselineETag = etag
			} else if etag != baselineETag {
				t.Fatalf("%s: ETag = %q, want identical deterministic ETag %q", path, etag, baselineETag)
			}
			assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Origin", "Accept-Encoding", "x-exp-variant")
		}

		// ETag must be identical when Accept-Encoding is omitted (computed on uncompressed body).
		reqPlain := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		recPlain := httptest.NewRecorder()
		stack.ServeHTTP(recPlain, reqPlain)
		if got := recPlain.Header().Get("ETag"); got != baselineETag {
			t.Fatalf("uncompressed ETag = %q, want same as gzipped ETag %q", got, baselineETag)
		}
	})

	t.Run("If-None-Match returns 304 Not Modified with empty body even with Accept-Encoding gzip", func(t *testing.T) {
		var logBuf bytes.Buffer
		stack := newStack(&logBuf)

		req1 := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		req1.Header.Set("Accept-Encoding", "gzip")
		rec1 := httptest.NewRecorder()
		stack.ServeHTTP(rec1, req1)

		etag := rec1.Header().Get("ETag")
		if etag == "" {
			t.Fatal("expected ETag on first response")
		}
		strongEquiv := strings.TrimPrefix(etag, "W/")

		matchHeaders := []string{
			etag,
			strongEquiv,
			`"other-tag", ` + etag + `, "another"`,
			`*`,
		}

		for _, inm := range matchHeaders {
			logBuf.Reset()
			req2 := httptest.NewRequest(http.MethodGet, "/api/products", nil)
			req2.Header.Set("Accept-Encoding", "gzip")
			req2.Header.Set("If-None-Match", inm)
			rec2 := httptest.NewRecorder()

			stack.ServeHTTP(rec2, req2)

			if rec2.Code != http.StatusNotModified {
				t.Fatalf("If-None-Match=%q: status = %d, want 304", inm, rec2.Code)
			}
			if rec2.Body.Len() != 0 {
				t.Fatalf("If-None-Match=%q: expected empty body, got %d bytes", inm, rec2.Body.Len())
			}
			if ce := rec2.Header().Get("Content-Encoding"); ce != "" {
				t.Fatalf("If-None-Match=%q: Content-Encoding = %q, want empty on 304", inm, ce)
			}
			if got := rec2.Header().Get("ETag"); got != etag {
				t.Fatalf("If-None-Match=%q: ETag = %q, want %q", inm, got, etag)
			}
			if got := rec2.Header().Get("Cache-Control"); got != PublicCatalogCacheControl {
				t.Fatalf("If-None-Match=%q: Cache-Control = %q, want %q", inm, got, PublicCatalogCacheControl)
			}
			assertContainsTokensNoDuplicates(t, "Vary", rec2.Header().Values("Vary"), "Accept-Encoding", "x-exp-variant")

			var entry struct {
				Status        int `json:"status"`
				ResponseBytes int `json:"response_bytes"`
			}
			if err := json.Unmarshal(logBuf.Bytes(), &entry); err != nil {
				t.Fatalf("parse log failed: %v", err)
			}
			if entry.Status != http.StatusNotModified || entry.ResponseBytes != 0 {
				t.Fatalf("If-None-Match=%q: logged status=%d bytes=%d, want 304 and 0", inm, entry.Status, entry.ResponseBytes)
			}
		}

		// Non-matching If-None-Match returns 200 with full gzipped body.
		reqMiss := httptest.NewRequest(http.MethodGet, "/api/products", nil)
		reqMiss.Header.Set("Accept-Encoding", "gzip")
		reqMiss.Header.Set("If-None-Match", `W/"stale-etag"`)
		recMiss := httptest.NewRecorder()
		stack.ServeHTTP(recMiss, reqMiss)

		if recMiss.Code != http.StatusOK {
			t.Fatalf("non-matching If-None-Match: status = %d, want 200", recMiss.Code)
		}
		if string(gunzipBytes(t, recMiss.Body.Bytes())) != payload {
			t.Fatalf("non-matching If-None-Match: body mismatch")
		}
	})

	t.Run("non-200 response on public catalog route unconditionally overrides Cache-Control to no-store, strips ETag, and handles Content-Length", func(t *testing.T) {
		var logBuf bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
		mux := http.NewServeMux()
		errBody := `{"error":"not found"}`
		mux.HandleFunc("GET /api/products/{slug}", func(w http.ResponseWriter, r *http.Request) {
			if r.PathValue("slug") == "empty" {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Content-Length", "42")
				w.Header().Set("ETag", `W/"stale"`)
				w.Header().Set("Cache-Control", "public, max-age=60")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Length", "9999")
			w.Header().Set("ETag", `W/"handler-etag"`)
			w.Header().Set("Cache-Control", "public, max-age=60")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(errBody))
		})
		stack := CORS([]string{"http://localhost:3000"})(
			Observability(logger)(
				Gzip(
					CachePolicy(mux),
				),
			),
		)

		req := httptest.NewRequest(http.MethodGet, "/api/products/missing", nil)
		rec := httptest.NewRecorder()
		stack.ServeHTTP(rec, req)

		if rec.Code != http.StatusNotFound {
			t.Fatalf("status = %d, want 404", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != NoStoreCacheControl {
			t.Fatalf("Cache-Control = %q, want %q", got, NoStoreCacheControl)
		}
		if got := rec.Header().Get("ETag"); got != "" {
			t.Fatalf("ETag = %q, want empty on 404", got)
		}
		if got := rec.Header().Get("Content-Length"); got != strconv.Itoa(len(errBody)) {
			t.Fatalf("Content-Length = %q, want %d", got, len(errBody))
		}

		req204 := httptest.NewRequest(http.MethodGet, "/api/products/empty", nil)
		rec204 := httptest.NewRecorder()
		stack.ServeHTTP(rec204, req204)

		if rec204.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want 204", rec204.Code)
		}
		if got := rec204.Header().Get("Cache-Control"); got != NoStoreCacheControl {
			t.Fatalf("204 Cache-Control = %q, want %q", got, NoStoreCacheControl)
		}
		if got := rec204.Header().Get("ETag"); got != "" {
			t.Fatalf("204 ETag = %q, want empty", got)
		}
		if got := rec204.Header().Get("Content-Length"); got != "" {
			t.Fatalf("204 Content-Length = %q, want empty", got)
		}
		if got := rec204.Header().Get("Content-Type"); got != "" {
			t.Fatalf("204 Content-Type = %q, want empty", got)
		}
	})

	t.Run("GET /api/products/{slug}?include= caches variants/reviews/recommendations but forces no-store when inventory is included", func(t *testing.T) {
		var logBuf bytes.Buffer
		stack := newStack(&logBuf)

		// ?include=variants is cacheable with ETag and supports 304
		req1 := httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe-kochere?include=variants", nil)
		req1.Header.Set("Accept-Encoding", "gzip")
		rec1 := httptest.NewRecorder()
		stack.ServeHTTP(rec1, req1)

		if rec1.Code != http.StatusOK {
			t.Fatalf("include=variants status = %d, want 200", rec1.Code)
		}
		if got := rec1.Header().Get("Cache-Control"); got != PublicCatalogCacheControl {
			t.Fatalf("include=variants Cache-Control = %q, want %q", got, PublicCatalogCacheControl)
		}
		etag := rec1.Header().Get("ETag")
		if !strings.HasPrefix(etag, `W/"`) {
			t.Fatalf("include=variants ETag = %q, want weak ETag", etag)
		}

		req304 := httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe-kochere?include=variants", nil)
		req304.Header.Set("Accept-Encoding", "gzip")
		req304.Header.Set("If-None-Match", etag)
		rec304 := httptest.NewRecorder()
		stack.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("include=variants If-None-Match status = %d, want 304", rec304.Code)
		}

		// ?include=variants,reviews,recommendations (no inventory) remains cacheable
		reqNoInv := httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe-kochere?include=variants,reviews,recommendations", nil)
		recNoInv := httptest.NewRecorder()
		stack.ServeHTTP(recNoInv, reqNoInv)
		if got := recNoInv.Header().Get("Cache-Control"); got != PublicCatalogCacheControl {
			t.Fatalf("include without inventory Cache-Control = %q, want %q", got, PublicCatalogCacheControl)
		}

		// Any ?include= containing inventory MUST be no-store without ETag
		for _, target := range []string{
			"/api/products/ethiopia-yirgacheffe-kochere?include=variants,inventory",
			"/api/products/ethiopia-yirgacheffe-kochere?include=INVENTORY",
			"/api/products/ethiopia-yirgacheffe-kochere?include=variants&include=inventory",
		} {
			reqInv := httptest.NewRequest(http.MethodGet, target, nil)
			reqInv.Header.Set("Accept-Encoding", "gzip")
			recInv := httptest.NewRecorder()
			stack.ServeHTTP(recInv, reqInv)

			if recInv.Code != http.StatusOK {
				t.Fatalf("%s status = %d, want 200", target, recInv.Code)
			}
			if got := recInv.Header().Get("Cache-Control"); got != NoStoreCacheControl {
				t.Fatalf("%s Cache-Control = %q, want %q", target, got, NoStoreCacheControl)
			}
			if got := recInv.Header().Get("ETag"); got != "" {
				t.Fatalf("%s ETag = %q, want empty", target, got)
			}
			assertContainsTokensNoDuplicates(t, "Vary", recInv.Header().Values("Vary"), "Accept-Encoding", "x-exp-variant")
		}
	})

	t.Run("volatile, mutable, and search routes return Cache-Control no-store without ETag", func(t *testing.T) {
		noStoreCases := []struct {
			method string
			path   string
		}{
			{method: http.MethodGet, path: "/api/cart"},
			{method: http.MethodPost, path: "/api/cart/items"},
			{method: http.MethodPost, path: "/api/checkout"},
			{method: http.MethodGet, path: "/api/products/1/inventory"},
			{method: http.MethodGet, path: "/api/search?q=ethiopia"},
			{method: http.MethodDelete, path: "/api/synthetic/cleanup"},
		}

		var logBuf bytes.Buffer
		stack := newStack(&logBuf)

		for _, tc := range noStoreCases {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()

			stack.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s: status = %d, want 200", tc.method, tc.path, rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != NoStoreCacheControl {
				t.Fatalf("%s %s: Cache-Control = %q, want %q", tc.method, tc.path, got, NoStoreCacheControl)
			}
			if got := rec.Header().Get("ETag"); got != "" {
				t.Fatalf("%s %s: ETag = %q, want empty", tc.method, tc.path, got)
			}
			assertContainsTokensNoDuplicates(t, "Vary", rec.Header().Values("Vary"), "Accept-Encoding", "x-exp-variant")
		}
	})
}

type interimSpyResponseWriter struct {
	header http.Header
	body   bytes.Buffer
	codes  []int
}

func (s *interimSpyResponseWriter) Header() http.Header { return s.header }

func (s *interimSpyResponseWriter) WriteHeader(code int) {
	s.codes = append(s.codes, code)
}

func (s *interimSpyResponseWriter) Write(p []byte) (int, error) {
	return s.body.Write(p)
}

func TestRateLimiter429SetsNoStore(t *testing.T) {
	rl := NewRateLimiter(60, 1)
	h := rl.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req1 := httptest.NewRequest(http.MethodGet, "/api/products", nil)
	req1.RemoteAddr = "198.51.100.10:12345"
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("first request status = %d, want 200", rec1.Code)
	}

	req2 := httptest.NewRequest(http.MethodGet, "/api/products", nil)
	req2.RemoteAddr = "198.51.100.10:12345"
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Fatalf("second request status = %d, want 429", rec2.Code)
	}
	if got := rec2.Header().Get("Cache-Control"); got != NoStoreCacheControl {
		t.Fatalf("429 Cache-Control = %q, want %q", got, NoStoreCacheControl)
	}
}

func TestResponseRecorderHeaderGuards(t *testing.T) {
	t.Run("1xx interim status passes through without clobbering final status", func(t *testing.T) {
		spy := &interimSpyResponseWriter{header: make(http.Header)}
		rr := &responseRecorder{ResponseWriter: spy, status: http.StatusOK}

		rr.WriteHeader(http.StatusEarlyHints)
		rr.WriteHeader(http.StatusCreated)
		rr.WriteHeader(http.StatusInternalServerError) // superfluous, must be ignored

		if len(spy.codes) != 2 || spy.codes[0] != http.StatusEarlyHints || spy.codes[1] != http.StatusCreated {
			t.Fatalf("forwarded codes = %v, want [103 201]", spy.codes)
		}
		if rr.status != http.StatusCreated {
			t.Fatalf("rr.status = %d, want 201", rr.status)
		}
	})

	t.Run("Write commits status 200 and ignores subsequent superfluous WriteHeader", func(t *testing.T) {
		spy := &interimSpyResponseWriter{header: make(http.Header)}
		rr := &responseRecorder{ResponseWriter: spy, status: http.StatusOK}

		n, err := rr.Write([]byte("hello"))
		if err != nil || n != 5 {
			t.Fatalf("Write = (%d, %v), want (5, nil)", n, err)
		}
		rr.WriteHeader(http.StatusInternalServerError)

		if rr.status != http.StatusOK {
			t.Fatalf("rr.status = %d, want 200", rr.status)
		}
		if rr.bytes != 5 {
			t.Fatalf("rr.bytes = %d, want 5", rr.bytes)
		}
		if len(spy.codes) != 0 {
			t.Fatalf("unexpected WriteHeader calls forwarded: %v", spy.codes)
		}
	})
}

func TestFullChainRealHTTPServerWireBehavior(t *testing.T) {
	payload := `{"products":[` + strings.Repeat(`{"slug":"ethiopia-yirgacheffe","notes":"jasmine bergamot peach","price_cents":2100},`, 60) + `{"slug":"colombia-huila","notes":"caramel","price_cents":1950}]}`

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/products", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// Intentionally set a stale Content-Length to verify middleware clears/updates it accurately.
		w.Header().Set("Content-Length", "999999")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(payload))
	})
	mux.HandleFunc("GET /api/flush-before-write", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Errorf("ResponseController.Flush() failed: %v", err)
		}
		_, _ = w.Write([]byte(payload))
	})

	chain := CORS([]string{"http://localhost:3000"})(
		SyntheticAuth("secret-key")(
			Observability(logger)(
				Gzip(
					CachePolicy(mux),
				),
			),
		),
	)

	srv := httptest.NewServer(chain)
	defer srv.Close()

	// DisableCompression prevents net/http from injecting Accept-Encoding or transparently decompressing.
	client := &http.Client{
		Transport: &http.Transport{DisableCompression: true},
	}

	var catalogETag string

	for _, ae := range []string{"gzip", "*"} {
		t.Run("GET /api/products compressed wire response for Accept-Encoding "+ae, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/products", nil)
			if err != nil {
				t.Fatalf("NewRequest: %v", err)
			}
			req.Header.Set("Origin", "http://localhost:3000")
			req.Header.Set("Accept-Encoding", ae)

			resp, err := client.Do(req)
			if err != nil {
				t.Fatalf("Do: %v", err)
			}
			defer resp.Body.Close()

			wireBytes, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatalf("ReadAll: %v", err)
			}

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want 200", resp.StatusCode)
			}
			if got := resp.Header.Get("Content-Encoding"); got != "gzip" {
				t.Fatalf("Content-Encoding = %q, want gzip", got)
			}
			if cl := resp.Header.Get("Content-Length"); cl != "" && cl != strconv.Itoa(len(wireBytes)) {
				t.Fatalf("Content-Length = %q conflicts with compressed wire length %d (uncompressed=%d)", cl, len(wireBytes), len(payload))
			}
			if len(wireBytes) >= len(payload) {
				t.Fatalf("wire bytes (%d) should be smaller than raw payload (%d)", len(wireBytes), len(payload))
			}
			if string(gunzipBytes(t, wireBytes)) != payload {
				t.Fatalf("gunzipped wire body mismatch")
			}
			if got := resp.Header.Get("Cache-Control"); got != PublicCatalogCacheControl {
				t.Fatalf("Cache-Control = %q, want %q", got, PublicCatalogCacheControl)
			}
			etag := resp.Header.Get("ETag")
			if !strings.HasPrefix(etag, `W/"`) {
				t.Fatalf("ETag = %q, want weak ETag", etag)
			}
			if catalogETag == "" {
				catalogETag = etag
			} else if etag != catalogETag {
				t.Fatalf("ETag = %q, want %q", etag, catalogETag)
			}
			assertContainsTokensNoDuplicates(t, "Vary", resp.Header.Values("Vary"), "Origin", "Accept-Encoding", "x-exp-variant")
		})
	}

	t.Run("GET /api/products uncompressed updates stale Content-Length accurately", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/products", nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()

		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("ReadAll: %v", err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if got := resp.Header.Get("Content-Encoding"); got != "" {
			t.Fatalf("Content-Encoding = %q, want empty", got)
		}
		if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(payload)) {
			t.Fatalf("Content-Length = %q, want %d", got, len(payload))
		}
		if string(body) != payload {
			t.Fatalf("body mismatch")
		}
	})

	t.Run("conditional GET /api/products returns 304 with zero wire bytes and no Content-Encoding", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/products", nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req.Header.Set("Accept-Encoding", "gzip")
		req.Header.Set("If-None-Match", catalogETag)

		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()

		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("ReadAll: %v", err)
		}
		if resp.StatusCode != http.StatusNotModified {
			t.Fatalf("status = %d, want 304", resp.StatusCode)
		}
		if len(body) != 0 {
			t.Fatalf("expected 0 body bytes on 304, got %d", len(body))
		}
		if got := resp.Header.Get("Content-Encoding"); got != "" {
			t.Fatalf("Content-Encoding = %q, want empty on 304", got)
		}
		if got := resp.Header.Get("ETag"); got != catalogETag {
			t.Fatalf("ETag = %q, want %q", got, catalogETag)
		}
	})

	t.Run("HEAD /api/products returns 200 with ETag, Cache-Control, uncompressed Content-Length, and 304 on If-None-Match", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodHead, srv.URL+"/api/products", nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req.Header.Set("Accept-Encoding", "gzip")

		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()

		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("ReadAll: %v", err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if len(body) != 0 {
			t.Fatalf("expected 0 body bytes on HEAD, got %d", len(body))
		}
		if got := resp.Header.Get("Content-Encoding"); got != "" {
			t.Fatalf("Content-Encoding = %q, want empty on HEAD", got)
		}
		if got := resp.Header.Get("ETag"); got != catalogETag {
			t.Fatalf("ETag = %q, want %q", got, catalogETag)
		}
		if got := resp.Header.Get("Cache-Control"); got != PublicCatalogCacheControl {
			t.Fatalf("Cache-Control = %q, want %q", got, PublicCatalogCacheControl)
		}
		if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(payload)) {
			t.Fatalf("Content-Length = %q, want uncompressed length %d", got, len(payload))
		}

		req304, err := http.NewRequest(http.MethodHead, srv.URL+"/api/products", nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req304.Header.Set("If-None-Match", catalogETag)
		resp304, err := client.Do(req304)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp304.Body.Close()

		body304, _ := io.ReadAll(resp304.Body)
		if resp304.StatusCode != http.StatusNotModified {
			t.Fatalf("HEAD If-None-Match status = %d, want 304", resp304.StatusCode)
		}
		if len(body304) != 0 {
			t.Fatalf("expected 0 body bytes on HEAD 304, got %d", len(body304))
		}
	})

	t.Run("ResponseController.Flush before Write commits gzip headers consistently", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/flush-before-write", nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req.Header.Set("Accept-Encoding", "gzip")

		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()

		wireBytes, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("ReadAll: %v", err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if got := resp.Header.Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", got)
		}
		if string(gunzipBytes(t, wireBytes)) != payload {
			t.Fatalf("gunzipped body mismatch after Flush before Write")
		}
	})
}
