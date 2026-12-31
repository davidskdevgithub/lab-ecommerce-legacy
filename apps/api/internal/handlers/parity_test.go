package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/lab-ecommerce-legacy/api/internal/config"
	"github.com/lab-ecommerce-legacy/api/internal/db"
	"github.com/lab-ecommerce-legacy/api/internal/middleware"
	"github.com/lab-ecommerce-legacy/api/internal/seed"
)

// countingConnector wraps pgx/v5/stdlib's driver.Connector to count exact SQL
// statements executed while preserving pgx's NamedValueChecker ([]int32 ANY($1::int[])).
type countingConnector struct {
	inner   driver.Connector
	counter *atomic.Int64
}

func (c *countingConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.inner.Connect(ctx)
	if err != nil {
		return nil, err
	}
	return &countingConn{Conn: conn, counter: c.counter}, nil
}

func (c *countingConnector) Driver() driver.Driver {
	return c.inner.Driver()
}

type countingConn struct {
	driver.Conn
	counter *atomic.Int64
}

func (c *countingConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.counter.Add(1)
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, query, args)
}

func (c *countingConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	c.counter.Add(1)
	return c.Conn.(driver.ExecerContext).ExecContext(ctx, query, args)
}

func (c *countingConn) CheckNamedValue(nv *driver.NamedValue) error {
	if checker, ok := c.Conn.(driver.NamedValueChecker); ok {
		return checker.CheckNamedValue(nv)
	}
	return driver.ErrSkip
}

func (c *countingConn) Ping(ctx context.Context) error {
	if pinger, ok := c.Conn.(driver.Pinger); ok {
		return pinger.Ping(ctx)
	}
	return nil
}

func (c *countingConn) ResetSession(ctx context.Context) error {
	if resetter, ok := c.Conn.(driver.SessionResetter); ok {
		return resetter.ResetSession(ctx)
	}
	return nil
}

func (c *countingConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	return c.Conn.(driver.ConnBeginTx).BeginTx(ctx, opts)
}

func openCountingPostgres(t *testing.T, dsn string) (*sql.DB, *atomic.Int64) {
	t.Helper()

	pgxCfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgx.ParseConfig failed: %v", err)
	}
	counter := &atomic.Int64{}
	baseConnector := stdlib.GetConnector(*pgxCfg)
	conn := sql.OpenDB(&countingConnector{inner: baseConnector, counter: counter})
	conn.SetMaxOpenConns(5)
	conn.SetMaxIdleConns(2)
	t.Cleanup(func() { _ = conn.Close() })

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := conn.PingContext(ctx); err != nil {
		t.Fatalf("ping test postgres failed: %v", err)
	}
	if err := db.Migrate(ctx, conn); err != nil {
		t.Fatalf("db.Migrate failed: %v", err)
	}
	if err := seed.Run(ctx, conn); err != nil {
		t.Fatalf("seed.Run failed: %v", err)
	}
	counter.Store(0)
	return conn, counter
}

func newLiveTestStack(conn *sql.DB, ffSQLBatch bool) http.Handler {
	mux := http.NewServeMux()
	h := New(conn, config.Config{
		CORSAllowedOrigins: []string{"http://localhost:3000"},
		SimulatedLatencyMS: 0, // zero latency only in tests so parity suite runs in ms
		FFSQLBatch:         ffSQLBatch,
	})
	h.RegisterRoutes(mux)

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	var handler http.Handler = mux
	handler = middleware.CachePolicy(handler)
	handler = middleware.Gzip(handler)
	handler = middleware.Observability(logger)(handler)
	handler = middleware.CORS([]string{"http://localhost:3000"})(handler)
	return handler
}

func normalizeInventoryTimestamp(t *testing.T, raw []byte) []byte {
	t.Helper()
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		t.Fatalf("unmarshal inventory JSON: %v", err)
	}
	if _, ok := obj["checked_at"]; ok {
		obj["checked_at"] = "NORMALIZED"
	}
	out, err := json.Marshal(obj)
	if err != nil {
		t.Fatalf("re-marshal normalized inventory JSON: %v", err)
	}
	return out
}

func gunzipLive(t *testing.T, data []byte) []byte {
	t.Helper()
	gr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("gzip.NewReader failed: %v", err)
	}
	defer gr.Close()
	out, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("read gzip body failed: %v", err)
	}
	return out
}

func TestLivePostgresParityAndQueryBudgets(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		if strings.TrimSpace(os.Getenv("PARITY_REQUIRED")) == "1" {
			t.Fatal("PARITY_REQUIRED=1 but TEST_DATABASE_URL is not set")
		}
		t.Skip("TEST_DATABASE_URL not set; skipping live Postgres parity tests")
	}

	conn, queryCounter := openCountingPostgres(t, dsn)

	var ethiopiaID int
	if err := conn.QueryRow(`SELECT id FROM products WHERE slug = $1`, "ethiopia-yirgacheffe-kochere").Scan(&ethiopiaID); err != nil {
		t.Fatalf("lookup seeded product ethiopia-yirgacheffe-kochere: %v", err)
	}

	legacyMux := http.NewServeMux()
	New(conn, config.Config{SimulatedLatencyMS: 0, FFSQLBatch: false}).RegisterRoutes(legacyMux)

	batchMux := http.NewServeMux()
	New(conn, config.Config{SimulatedLatencyMS: 0, FFSQLBatch: true}).RegisterRoutes(batchMux)

	doDirect := func(handler http.Handler, target string) (*httptest.ResponseRecorder, int64) {
		queryCounter.Store(0)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
		return rec, queryCounter.Load()
	}

	t.Run("1:1 byte-for-byte JSON parity between FF_SQL_BATCH=false and FF_SQL_BATCH=true", func(t *testing.T) {
		endpoints := []struct {
			path            string
			ignoreCheckedAt bool
		}{
			{path: "/api/categories"},
			{path: "/api/products"},
			{path: "/api/products?category=single-origin"},
			{path: "/api/products?category=does-not-exist"},
			{path: "/api/products?featured=true"},
			{path: "/api/products?category=single-origin&featured=true"},
			{path: "/api/products/ethiopia-yirgacheffe-kochere"},
			{path: fmt.Sprintf("/api/products/%d/variants", ethiopiaID)},
			{path: fmt.Sprintf("/api/products/%d/inventory", ethiopiaID), ignoreCheckedAt: true},
			{path: fmt.Sprintf("/api/products/%d/reviews", ethiopiaID)},
			{path: fmt.Sprintf("/api/products/%d/recommendations", ethiopiaID)},
			{path: "/api/search?q=ethiopia"},
			{path: "/api/search?q=fruity"},
		}

		for _, ep := range endpoints {
			t.Run(ep.path, func(t *testing.T) {
				legacyRec, legacyQ := doDirect(legacyMux, ep.path)
				batchRec, batchQ := doDirect(batchMux, ep.path)

				if legacyRec.Code != http.StatusOK || batchRec.Code != http.StatusOK {
					t.Fatalf("%s: status legacy=%d batch=%d, want 200", ep.path, legacyRec.Code, batchRec.Code)
				}

				legacyBody := legacyRec.Body.Bytes()
				batchBody := batchRec.Body.Bytes()
				if ep.ignoreCheckedAt {
					legacyBody = normalizeInventoryTimestamp(t, legacyBody)
					batchBody = normalizeInventoryTimestamp(t, batchBody)
				}

				if !bytes.Equal(legacyBody, batchBody) {
					t.Fatalf("%s: JSON parity mismatch (legacy=%d bytes, batch=%d bytes)", ep.path, len(legacyBody), len(batchBody))
				}
				t.Logf("PARITY OK %-46s | legacy=%2d queries (%6d B) -> batch=%2d queries (%6d B)",
					ep.path, legacyQ, len(legacyRec.Body.Bytes()), batchQ, len(batchRec.Body.Bytes()))
			})
		}
	})

	t.Run("SQL query-count budgets on real PostgreSQL 16", func(t *testing.T) {
		// Combined /shop load: GET /api/categories + GET /api/products
		_, legacyCatQ := doDirect(legacyMux, "/api/categories")
		_, legacyProdQ := doDirect(legacyMux, "/api/products")
		legacyShopTotal := legacyCatQ + legacyProdQ

		_, batchCatQ := doDirect(batchMux, "/api/categories")
		_, batchProdQ := doDirect(batchMux, "/api/products")
		batchShopTotal := batchCatQ + batchProdQ

		t.Logf("SHOP SQL BUDGET: legacy=%d queries (%d cat + %d prod) -> batch=%d queries (%d cat + %d prod)",
			legacyShopTotal, legacyCatQ, legacyProdQ, batchShopTotal, batchCatQ, batchProdQ)

		if legacyShopTotal <= 50 {
			t.Fatalf("expected legacy /shop queries > 50 (counter sanity check), got %d", legacyShopTotal)
		}
		if batchShopTotal > 3 {
			t.Fatalf("batch /shop total SQL queries = %d, want <= 3", batchShopTotal)
		}

		// Inventory: 1 query vs > 1 legacy
		_, legacyInvQ := doDirect(legacyMux, fmt.Sprintf("/api/products/%d/inventory", ethiopiaID))
		_, batchInvQ := doDirect(batchMux, fmt.Sprintf("/api/products/%d/inventory", ethiopiaID))
		t.Logf("INVENTORY SQL BUDGET: legacy=%d -> batch=%d", legacyInvQ, batchInvQ)
		if legacyInvQ <= 1 {
			t.Fatalf("expected legacy inventory queries > 1, got %d", legacyInvQ)
		}
		if batchInvQ != 1 {
			t.Fatalf("batch inventory SQL queries = %d, want 1", batchInvQ)
		}

		// Recommendations: <= 3 queries
		_, legacyRecQ := doDirect(legacyMux, fmt.Sprintf("/api/products/%d/recommendations", ethiopiaID))
		_, batchRecQ := doDirect(batchMux, fmt.Sprintf("/api/products/%d/recommendations", ethiopiaID))
		t.Logf("RECOMMENDATIONS SQL BUDGET: legacy=%d -> batch=%d", legacyRecQ, batchRecQ)
		if batchRecQ > 3 {
			t.Fatalf("batch recommendations SQL queries = %d, want <= 3", batchRecQ)
		}

		// ?view=card: <= 2 queries regardless of FF_SQL_BATCH
		_, cardLegacyFlagQ := doDirect(legacyMux, "/api/products?view=card")
		_, cardBatchFlagQ := doDirect(batchMux, "/api/products?view=card")
		t.Logf("VIEW=CARD SQL BUDGET: FF_SQL_BATCH=false -> %d queries, FF_SQL_BATCH=true -> %d queries", cardLegacyFlagQ, cardBatchFlagQ)
		if cardLegacyFlagQ > 2 || cardBatchFlagQ > 2 {
			t.Fatalf("view=card SQL queries = (%d, %d), want <= 2", cardLegacyFlagQ, cardBatchFlagQ)
		}
	})

	t.Run("opt-in v1 contracts, payload budget, cursor pagination & middleware chain", func(t *testing.T) {
		srv := httptest.NewServer(newLiveTestStack(conn, true))
		defer srv.Close()

		client := &http.Client{
			Transport: &http.Transport{DisableCompression: true},
		}

		// 1. GET /api/products?view=card plain vs gzip payload budget (<= 20 KB gzipped) + field checks
		reqPlain, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/products?view=card", nil)
		respPlain, err := client.Do(reqPlain)
		if err != nil {
			t.Fatalf("GET view=card plain: %v", err)
		}
		plainBody, _ := io.ReadAll(respPlain.Body)
		respPlain.Body.Close()

		reqGzip, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/products?view=card", nil)
		reqGzip.Header.Set("Origin", "http://localhost:3000")
		reqGzip.Header.Set("Accept-Encoding", "gzip")
		respGzip, err := client.Do(reqGzip)
		if err != nil {
			t.Fatalf("GET view=card gzip: %v", err)
		}
		gzipWire, _ := io.ReadAll(respGzip.Body)
		respGzip.Body.Close()

		t.Logf("PAYLOAD BUDGET /api/products?view=card: uncompressed=%d B (%.2f KB), gzipped=%d B (%.2f KB)",
			len(plainBody), float64(len(plainBody))/1024.0, len(gzipWire), float64(len(gzipWire))/1024.0)

		if respGzip.StatusCode != http.StatusOK {
			t.Fatalf("view=card gzip status = %d, want 200", respGzip.StatusCode)
		}
		if got := respGzip.Header.Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("view=card Content-Encoding = %q, want gzip", got)
		}
		if len(gzipWire) > 20*1024 {
			t.Fatalf("view=card gzipped size = %d bytes, exceeds 20 KB budget (%d)", len(gzipWire), 20*1024)
		}
		if !bytes.Equal(gunzipLive(t, gzipWire), plainBody) {
			t.Fatalf("gunzipped view=card body does not match uncompressed body")
		}

		heavyFields := []string{
			"metadata", "tasting_story", "roaster_notes", "description",
			"gallery_urls", "region", "farm", "process", "altitude", "brew_methods", "variants",
		}
		var cardPayload map[string]any
		if err := json.Unmarshal(plainBody, &cardPayload); err != nil {
			t.Fatalf("unmarshal view=card: %v", err)
		}
		cardItems := cardPayload["products"].([]any)
		if len(cardItems) == 0 {
			t.Fatal("expected seeded products in view=card")
		}
		for idx, item := range cardItems {
			obj := item.(map[string]any)
			for _, hf := range heavyFields {
				if _, exists := obj[hf]; exists {
					t.Fatalf("card[%d] contains forbidden heavy field %q", idx, hf)
				}
			}
			for _, reqField := range []string{"default_variant", "variant_count", "min_price_cents", "available_grinds"} {
				if _, exists := obj[reqField]; !exists {
					t.Fatalf("card[%d] missing required field %q", idx, reqField)
				}
			}
			if _, ok := obj["available_grinds"].([]any); !ok {
				t.Fatalf("card[%d] available_grinds must be JSON array, got %#v", idx, obj["available_grinds"])
			}
		}

		// 2. Cursor pagination walk (?view=card&limit=7 and ?limit=7) matches full catalog IDs exactly
		fullRec, _ := doDirect(batchMux, "/api/products")
		var fullCatalog struct {
			Products []Product `json:"products"`
		}
		if err := json.Unmarshal(fullRec.Body.Bytes(), &fullCatalog); err != nil {
			t.Fatalf("unmarshal full catalog: %v", err)
		}
		wantIDs := make([]int, len(fullCatalog.Products))
		for i, p := range fullCatalog.Products {
			wantIDs[i] = p.ID
		}

		for _, basePath := range []string{"/api/products?view=card&limit=7", "/api/products?limit=7"} {
			var gotIDs []int
			cursor := ""
			pages := 0
			for {
				pages++
				if pages > 50 {
					t.Fatalf("%s: pagination loop exceeded 50 pages", basePath)
				}
				target := srv.URL + basePath
				if cursor != "" {
					target += "&cursor=" + cursor
				}
				resp, err := client.Get(target)
				if err != nil {
					t.Fatalf("GET %s: %v", target, err)
				}
				body, _ := io.ReadAll(resp.Body)
				resp.Body.Close()

				if resp.StatusCode != http.StatusOK {
					t.Fatalf("GET %s status = %d, body=%s", target, resp.StatusCode, string(body))
				}

				var page struct {
					Products []struct {
						ID int `json:"id"`
					} `json:"products"`
					Total      int    `json:"total"`
					HasMore    bool   `json:"has_more"`
					NextCursor string `json:"next_cursor"`
				}
				if err := json.Unmarshal(body, &page); err != nil {
					t.Fatalf("unmarshal page: %v", err)
				}
				if page.Total != len(wantIDs) {
					t.Fatalf("%s page %d: total = %d, want %d", basePath, pages, page.Total, len(wantIDs))
				}
				for _, item := range page.Products {
					gotIDs = append(gotIDs, item.ID)
				}
				if !page.HasMore {
					var rawMap map[string]any
					_ = json.Unmarshal(body, &rawMap)
					if _, hasKey := rawMap["next_cursor"]; hasKey {
						t.Fatalf("%s final page must omit next_cursor", basePath)
					}
					break
				}
				if page.NextCursor == "" {
					t.Fatalf("%s page %d: has_more=true but next_cursor empty", basePath, pages)
				}
				cursor = page.NextCursor
			}

			if !reflect.DeepEqual(gotIDs, wantIDs) {
				t.Fatalf("%s walk IDs = %v, want %v", basePath, gotIDs, wantIDs)
			}

			// Past-end cursor
			pastEndURL := srv.URL + basePath + "&cursor=" + encodeProductCursor(wantIDs[len(wantIDs)-1]+1000)
			respPast, err := client.Get(pastEndURL)
			if err != nil {
				t.Fatalf("GET past-end: %v", err)
			}
			pastBody, _ := io.ReadAll(respPast.Body)
			respPast.Body.Close()

			var pastMap map[string]any
			_ = json.Unmarshal(pastBody, &pastMap)
			if len(pastMap["products"].([]any)) != 0 || int(pastMap["total"].(float64)) != len(wantIDs) || pastMap["has_more"].(bool) {
				t.Fatalf("%s past-end unexpected payload: %s", basePath, string(pastBody))
			}
			if _, hasKey := pastMap["next_cursor"]; hasKey {
				t.Fatalf("%s past-end must omit next_cursor", basePath)
			}
		}

		// 3. GET /api/products/{slug}?include=variants -> public Cache-Control, weak ETag, 304 on If-None-Match
		incVarURL := srv.URL + "/api/products/ethiopia-yirgacheffe-kochere?include=variants"
		reqInc, _ := http.NewRequest(http.MethodGet, incVarURL, nil)
		reqInc.Header.Set("Accept-Encoding", "gzip")
		respInc, err := client.Do(reqInc)
		if err != nil {
			t.Fatalf("GET include=variants: %v", err)
		}
		incWire, _ := io.ReadAll(respInc.Body)
		respInc.Body.Close()

		if respInc.StatusCode != http.StatusOK {
			t.Fatalf("include=variants status = %d, want 200", respInc.StatusCode)
		}
		if got := respInc.Header.Get("Cache-Control"); got != middleware.PublicCatalogCacheControl {
			t.Fatalf("include=variants Cache-Control = %q, want %q", got, middleware.PublicCatalogCacheControl)
		}
		etag := respInc.Header.Get("ETag")
		if !strings.HasPrefix(etag, `W/"`) {
			t.Fatalf("include=variants ETag = %q, want weak ETag", etag)
		}
		var incObj map[string]any
		if err := json.Unmarshal(gunzipLive(t, incWire), &incObj); err != nil {
			t.Fatalf("unmarshal include=variants: %v", err)
		}
		if len(incObj["product"].(map[string]any)["variants"].([]any)) == 0 {
			t.Fatalf("expected seeded variants in include=variants response")
		}

		req304, _ := http.NewRequest(http.MethodGet, incVarURL, nil)
		req304.Header.Set("Accept-Encoding", "gzip")
		req304.Header.Set("If-None-Match", etag)
		resp304, err := client.Do(req304)
		if err != nil {
			t.Fatalf("GET include=variants If-None-Match: %v", err)
		}
		body304, _ := io.ReadAll(resp304.Body)
		resp304.Body.Close()
		if resp304.StatusCode != http.StatusNotModified || len(body304) != 0 || resp304.Header.Get("Content-Encoding") != "" {
			t.Fatalf("include=variants 304 check failed: status=%d bodyLen=%d ce=%q", resp304.StatusCode, len(body304), resp304.Header.Get("Content-Encoding"))
		}

		// 4. Temporary 0-variant product proves B1 ("variants": [] explicitly serialized) on real Postgres
		var catID int
		if err := conn.QueryRow(`SELECT id FROM categories ORDER BY id ASC LIMIT 1`).Scan(&catID); err != nil {
			t.Fatalf("lookup category id: %v", err)
		}
		tempSlug := "parity-test-zero-variant-" + strconv.FormatInt(time.Now().UnixNano(), 10)
		t.Cleanup(func() {
			_, _ = conn.Exec(`DELETE FROM products WHERE slug = $1`, tempSlug)
		})
		if _, err := conn.Exec(`
			INSERT INTO products (slug, name, category_id, product_type, short_description, description, image_url, base_price_cents)
			VALUES ($1, 'Zero Variant Test', $2, 'accessory', 'Short', 'Long', '/test.png', 1500)`,
			tempSlug, catID,
		); err != nil {
			t.Fatalf("insert temporary 0-variant product: %v", err)
		}

		respZero, err := client.Get(srv.URL + "/api/products/" + tempSlug + "?include=variants")
		if err != nil {
			t.Fatalf("GET 0-variant include=variants: %v", err)
		}
		zeroBody, _ := io.ReadAll(respZero.Body)
		respZero.Body.Close()
		if respZero.StatusCode != http.StatusOK {
			t.Fatalf("0-variant include=variants status = %d, body=%s", respZero.StatusCode, string(zeroBody))
		}
		var zeroMap map[string]any
		if err := json.Unmarshal(zeroBody, &zeroMap); err != nil {
			t.Fatalf("unmarshal 0-variant response: %v", err)
		}
		zeroProd := zeroMap["product"].(map[string]any)
		zeroVars, exists := zeroProd["variants"]
		if !exists {
			t.Fatalf("B1 regression: 0-variant product omitted variants key: %s", string(zeroBody))
		}
		if vs, ok := zeroVars.([]any); !ok || len(vs) != 0 {
			t.Fatalf("B1 regression: expected variants=[], got %#v", zeroVars)
		}

		// 5. GET /api/products/{slug}?include=variants,inventory -> Cache-Control: no-store, no ETag
		respInv, err := client.Get(srv.URL + "/api/products/ethiopia-yirgacheffe-kochere?include=variants,inventory")
		if err != nil {
			t.Fatalf("GET include=variants,inventory: %v", err)
		}
		invBody, _ := io.ReadAll(respInv.Body)
		respInv.Body.Close()
		if respInv.StatusCode != http.StatusOK {
			t.Fatalf("include=variants,inventory status = %d, want 200", respInv.StatusCode)
		}
		if got := respInv.Header.Get("Cache-Control"); got != middleware.NoStoreCacheControl {
			t.Fatalf("include=variants,inventory Cache-Control = %q, want %q", got, middleware.NoStoreCacheControl)
		}
		if got := respInv.Header.Get("ETag"); got != "" {
			t.Fatalf("include=variants,inventory ETag = %q, want empty", got)
		}
		var invObj map[string]any
		if err := json.Unmarshal(invBody, &invObj); err != nil {
			t.Fatalf("unmarshal include=variants,inventory: %v", err)
		}
		if invObj["inventory"] == nil {
			t.Fatalf("expected top-level inventory in include=variants,inventory response")
		}

		// 6. GET /api/categories?view=public omits internal_notes
		respCats, err := client.Get(srv.URL + "/api/categories?view=public")
		if err != nil {
			t.Fatalf("GET categories?view=public: %v", err)
		}
		catsBody, _ := io.ReadAll(respCats.Body)
		respCats.Body.Close()
		if respCats.StatusCode != http.StatusOK {
			t.Fatalf("categories?view=public status = %d, want 200", respCats.StatusCode)
		}
		if strings.Contains(string(catsBody), "internal_notes") {
			t.Fatalf("categories?view=public must omit internal_notes: %s", string(catsBody))
		}
	})
}
