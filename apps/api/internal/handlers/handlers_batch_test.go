package handlers

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/lab-ecommerce-legacy/api/internal/config"
	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestRoundRatingAvgParity(t *testing.T) {
	tests := []struct {
		in   float64
		want float64
	}{
		{0, 0},
		{4.6666666667, 4.7},
		{4.25, 4.3},
		{4.24, 4.2},
		{5.0, 5.0},
	}
	for _, tc := range tests {
		if got := roundRatingAvg(tc.in); got != tc.want {
			t.Fatalf("roundRatingAvg(%v) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestInventoryStatusMapping(t *testing.T) {
	tests := []struct {
		qty  int
		want string
	}{
		{-1, "out_of_stock"},
		{0, "out_of_stock"},
		{1, "low_stock"},
		{8, "low_stock"},
		{9, "in_stock"},
		{25, "in_stock"},
	}
	for _, tc := range tests {
		if got := inventoryStatus(tc.qty); got != tc.want {
			t.Fatalf("inventoryStatus(%d) = %q, want %q", tc.qty, got, tc.want)
		}
	}
}

func TestAttachVariantsToProductsOrderingParity(t *testing.T) {
	products := []Product{
		{ID: 1, Slug: "ethiopia"},
		{ID: 2, Slug: "colombia"},
		{ID: 3, Slug: "kettle"},
	}
	variants := []Variant{
		{ID: 10, ProductID: 1, SKU: "ETH-250"},
		{ID: 11, ProductID: 1, SKU: "ETH-500"},
		{ID: 20, ProductID: 3, SKU: "KET-BLK"},
		{ID: 99, ProductID: 999, SKU: "ORPHAN"},
	}

	attachVariantsToProducts(products, variants)

	if len(products[0].Variants) != 2 || products[0].Variants[0].ID != 10 || products[0].Variants[1].ID != 11 {
		t.Fatalf("product 1 variants = %+v, want IDs [10 11]", products[0].Variants)
	}
	if len(products[1].Variants) != 0 {
		t.Fatalf("product 2 variants = %+v, want empty", products[1].Variants)
	}
	if len(products[2].Variants) != 1 || products[2].Variants[0].ID != 20 {
		t.Fatalf("product 3 variants = %+v, want ID [20]", products[2].Variants)
	}

	raw, err := json.Marshal(products[1])
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	if strings.Contains(string(raw), `"variants"`) {
		t.Fatalf("expected product with 0 variants to omit variants field, got %s", raw)
	}
}

func TestPgxInt32ArrayEncoding(t *testing.T) {
	ids := extractProductIDsInt32([]Product{{ID: 1}, {ID: 7}, {ID: 42}})
	if !reflect.DeepEqual(ids, []int32{1, 7, 42}) {
		t.Fatalf("extractProductIDsInt32 = %v, want [1 7 42]", ids)
	}

	m := pgtype.NewMap()
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		encoded, err := m.Encode(pgtype.Int4ArrayOID, format, ids, nil)
		if err != nil {
			t.Fatalf("pgtype.Map.Encode(Int4ArrayOID, format=%d, []int32) failed: %v", format, err)
		}
		if len(encoded) == 0 {
			t.Fatalf("expected non-empty encoded bytes for format=%d", format)
		}
	}
}

// --- Lightweight deterministic SQL driver for query-count & JSON parity tests ---

type recordedQuery struct {
	sql  string
	args []any
}

type stubQueryResponder func(query string, args []any) ([]string, [][]driver.Value, error)

type stubSQLHarness struct {
	mu        sync.Mutex
	queries   []recordedQuery
	responder stubQueryResponder
}

func (h *stubSQLHarness) openDB(t *testing.T) *sql.DB {
	t.Helper()
	db := sql.OpenDB(&stubConnector{harness: h})
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func (h *stubSQLHarness) reset() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.queries = nil
}

func (h *stubSQLHarness) snapshot() []recordedQuery {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]recordedQuery, len(h.queries))
	copy(out, h.queries)
	return out
}

type stubConnector struct {
	harness *stubSQLHarness
}

func (c *stubConnector) Connect(context.Context) (driver.Conn, error) {
	return &stubConn{harness: c.harness}, nil
}

func (c *stubConnector) Driver() driver.Driver { return stubDriver{} }

type stubDriver struct{}

func (stubDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type stubConn struct {
	harness *stubSQLHarness
}

func (c *stubConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *stubConn) Close() error                        { return nil }
func (c *stubConn) Begin() (driver.Tx, error)           { return nil, errors.New("unused") }

// CheckNamedValue matches pgx/v5/stdlib.Conn, passing Go slices like []int32 straight through.
func (c *stubConn) CheckNamedValue(*driver.NamedValue) error { return nil }

func (c *stubConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	plainArgs := make([]any, len(args))
	for i, a := range args {
		plainArgs[i] = a.Value
	}
	c.harness.mu.Lock()
	c.harness.queries = append(c.harness.queries, recordedQuery{sql: query, args: plainArgs})
	responder := c.harness.responder
	c.harness.mu.Unlock()

	cols, rows, err := responder(query, plainArgs)
	if err != nil {
		return nil, err
	}
	return &stubRows{cols: cols, data: rows}, nil
}

type stubRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *stubRows) Columns() []string { return r.cols }
func (r *stubRows) Close() error      { return nil }
func (r *stubRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

func makeFixtureResponder() stubQueryResponder {
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)

	catCols := []string{"id", "slug", "name", "description", "hero_image", "display_order", "internal_notes", "created_at"}
	catBatchCols := append(append([]string(nil), catCols...), "product_count")

	prodCols := []string{
		"id", "slug", "name", "category_id", "product_type",
		"origin", "region", "farm", "roast_level", "process",
		"altitude", "flavor_notes", "brew_methods", "short_description",
		"description", "tasting_story", "roaster_notes", "metadata",
		"image_url", "gallery_urls", "base_price_cents", "is_featured",
		"is_subscribable", "subscription_discount_pct", "bag_count", "created_at",
	}
	prodWithCatCols := append(append([]string(nil), prodCols...), "category_slug", "category_name")
	prodWithMetaCols := append(append([]string(nil), prodWithCatCols...), "review_count", "rating_avg")

	varCols := []string{
		"id", "product_id", "sku", "label", "weight_grams",
		"grind_type", "price_cents", "compare_at_price_cents",
		"stock_quantity", "is_default", "created_at",
	}

	categories := []Category{
		{ID: 1, Slug: "single-origin", Name: "Single Origin", Description: "Bright lots", HeroImage: "/cat-1.png", DisplayOrder: 1, InternalNotes: "internal-1", CreatedAt: now},
		{ID: 2, Slug: "blends", Name: "House Blends", Description: "Balanced", HeroImage: "/cat-2.png", DisplayOrder: 2, InternalNotes: "internal-2", CreatedAt: now},
		{ID: 3, Slug: "gear", Name: "Brew Gear", Description: "Tools", HeroImage: "/cat-3.png", DisplayOrder: 3, InternalNotes: "internal-3", CreatedAt: now},
	}

	products := []Product{
		{
			ID: 1, Slug: "ethiopia-yirgacheffe", Name: "Ethiopia Yirgacheffe", CategoryID: 1, ProductType: "coffee",
			Origin: "Ethiopia", Region: "Gedeb", Farm: "Worka", RoastLevel: "light", Process: "washed", Altitude: "2100m",
			FlavorNotes: json.RawMessage(`["jasmine","peach"]`), BrewMethods: json.RawMessage(`["pour_over"]`),
			ShortDescription: "Floral washed lot", Description: "Bright floral Ethiopia coffee",
			TastingStory: "Story 1", RoasterNotes: "Notes 1", Metadata: json.RawMessage(`{"lot":"A1"}`),
			ImageURL: "/p1.png", GalleryURLs: json.RawMessage(`["/p1.png"]`),
			BasePriceCents: 2100, IsFeatured: true, IsSubscribable: true, SubscriptionDiscountPct: 15, BagCount: 1, CreatedAt: now,
		},
		{
			ID: 2, Slug: "colombia-huila", Name: "Colombia Huila", CategoryID: 1, ProductType: "coffee",
			Origin: "Colombia", Region: "Huila", Farm: "El Paraiso", RoastLevel: "medium", Process: "honey", Altitude: "1850m",
			FlavorNotes: json.RawMessage(`["caramel","apple"]`), BrewMethods: json.RawMessage(`["espresso"]`),
			ShortDescription: "Sweet honey lot", Description: "Caramel sweet Colombia coffee",
			TastingStory: "Story 2", RoasterNotes: "Notes 2", Metadata: json.RawMessage(`{"lot":"B2"}`),
			ImageURL: "/p2.png", GalleryURLs: json.RawMessage(`["/p2.png"]`),
			BasePriceCents: 1950, IsFeatured: false, IsSubscribable: true, SubscriptionDiscountPct: 15, BagCount: 1, CreatedAt: now,
		},
		{
			ID: 3, Slug: "house-espresso", Name: "House Espresso", CategoryID: 2, ProductType: "coffee",
			Origin: "Blend", Region: "", Farm: "", RoastLevel: "dark", Process: "washed", Altitude: "",
			FlavorNotes: json.RawMessage(`["cocoa"]`), BrewMethods: json.RawMessage(`["espresso"]`),
			ShortDescription: "Rich espresso", Description: "Chocolatey house espresso blend",
			TastingStory: "Story 3", RoasterNotes: "Notes 3", Metadata: json.RawMessage(`{}`),
			ImageURL: "/p3.png", GalleryURLs: json.RawMessage(`["/p3.png"]`),
			BasePriceCents: 1800, IsFeatured: true, IsSubscribable: true, SubscriptionDiscountPct: 15, BagCount: 1, CreatedAt: now,
		},
	}

	variants := []Variant{
		{ID: 101, ProductID: 1, SKU: "ETH-250-WB", Label: "250g Whole Bean", WeightGrams: 250, GrindType: "whole_bean", PriceCents: 2100, CompareAtPriceCents: 2400, StockQuantity: 0, IsDefault: true, CreatedAt: now},
		{ID: 102, ProductID: 1, SKU: "ETH-500-PO", Label: "500g Pour Over", WeightGrams: 500, GrindType: "pour_over", PriceCents: 3900, CompareAtPriceCents: 0, StockQuantity: 5, IsDefault: false, CreatedAt: now},
		{ID: 103, ProductID: 1, SKU: "ETH-1KG-WB", Label: "1kg Whole Bean", WeightGrams: 1000, GrindType: "whole_bean", PriceCents: 7200, CompareAtPriceCents: 0, StockQuantity: 20, IsDefault: false, CreatedAt: now},
		{ID: 201, ProductID: 2, SKU: "COL-250-WB", Label: "250g Whole Bean", WeightGrams: 250, GrindType: "whole_bean", PriceCents: 1950, CompareAtPriceCents: 0, StockQuantity: 12, IsDefault: true, CreatedAt: now},
		{ID: 301, ProductID: 3, SKU: "ESP-250-WB", Label: "250g Whole Bean", WeightGrams: 250, GrindType: "whole_bean", PriceCents: 1800, CompareAtPriceCents: 0, StockQuantity: 30, IsDefault: true, CreatedAt: now},
	}

	reviewStats := map[int]struct {
		count int
		avg   float64
	}{
		1: {count: 3, avg: 4.6666666667}, // rounds to 4.7
		2: {count: 0, avg: 0},            // 0 reviews
		3: {count: 4, avg: 4.25},         // rounds to 4.3
	}

	catByID := map[int]Category{}
	for _, c := range categories {
		catByID[c.ID] = c
	}

	prodRow := func(p Product) []driver.Value {
		return []driver.Value{
			int64(p.ID), p.Slug, p.Name, int64(p.CategoryID), p.ProductType,
			p.Origin, p.Region, p.Farm, p.RoastLevel, p.Process,
			p.Altitude, []byte(p.FlavorNotes), []byte(p.BrewMethods), p.ShortDescription,
			p.Description, p.TastingStory, p.RoasterNotes, []byte(p.Metadata),
			p.ImageURL, []byte(p.GalleryURLs), int64(p.BasePriceCents), p.IsFeatured,
			p.IsSubscribable, int64(p.SubscriptionDiscountPct), int64(p.BagCount), p.CreatedAt,
		}
	}

	prodMetaRow := func(p Product) []driver.Value {
		c := catByID[p.CategoryID]
		st := reviewStats[p.ID]
		row := prodRow(p)
		return append(row, c.Slug, c.Name, int64(st.count), st.avg)
	}

	varRow := func(v Variant) []driver.Value {
		return []driver.Value{
			int64(v.ID), int64(v.ProductID), v.SKU, v.Label, int64(v.WeightGrams),
			v.GrindType, int64(v.PriceCents), int64(v.CompareAtPriceCents),
			int64(v.StockQuantity), v.IsDefault, v.CreatedAt,
		}
	}

	return func(query string, args []any) ([]string, [][]driver.Value, error) {
		norm := strings.Join(strings.Fields(query), " ")
		argInt := func(v any) int {
			switch n := v.(type) {
			case int:
				return n
			case int32:
				return int(n)
			case int64:
				return int(n)
			default:
				panic("unexpected non-integer arg")
			}
		}

		switch {
		// Batch ListCategories
		case strings.Contains(norm, "LEFT JOIN products p ON p.category_id = c.id"):
			var rows [][]driver.Value
			for _, c := range categories {
				cnt := int64(0)
				for _, p := range products {
					if p.CategoryID == c.ID {
						cnt++
					}
				}
				rows = append(rows, []driver.Value{
					int64(c.ID), c.Slug, c.Name, c.Description, c.HeroImage,
					int64(c.DisplayOrder), c.InternalNotes, c.CreatedAt, cnt,
				})
			}
			return catBatchCols, rows, nil

		// Legacy ListCategories
		case norm == "SELECT * FROM categories ORDER BY display_order ASC":
			var rows [][]driver.Value
			for _, c := range categories {
				rows = append(rows, []driver.Value{
					int64(c.ID), c.Slug, c.Name, c.Description, c.HeroImage,
					int64(c.DisplayOrder), c.InternalNotes, c.CreatedAt,
				})
			}
			return catCols, rows, nil

		case norm == "SELECT COUNT(*) FROM products WHERE category_id = $1":
			catID := argInt(args[0])
			cnt := int64(0)
			for _, p := range products {
				if p.CategoryID == catID {
					cnt++
				}
			}
			return []string{"count"}, [][]driver.Value{{cnt}}, nil

		// Legacy category lookup by slug
		case norm == "SELECT id FROM categories WHERE slug = $1":
			slug := args[0].(string)
			for _, c := range categories {
				if c.Slug == slug {
					return []string{"id"}, [][]driver.Value{{int64(c.ID)}}, nil
				}
			}
			return []string{"id"}, nil, nil

		// Legacy category lookup by id
		case norm == "SELECT slug, name FROM categories WHERE id = $1":
			catID := argInt(args[0])
			if c, ok := catByID[catID]; ok {
				return []string{"slug", "name"}, [][]driver.Value{{c.Slug, c.Name}}, nil
			}
			return []string{"slug", "name"}, nil, nil

		// Legacy review aggregate per product
		case norm == "SELECT COUNT(*), COALESCE(AVG(rating), 0) FROM reviews WHERE product_id = $1":
			pid := argInt(args[0])
			st := reviewStats[pid]
			return []string{"count", "avg"}, [][]driver.Value{{int64(st.count), st.avg}}, nil

		// Batch GetProductBySlug (JOIN categories without reviews)
		case strings.Contains(norm, "JOIN categories c ON c.id = p.category_id WHERE p.slug = $1"):
			slug := args[0].(string)
			for _, p := range products {
				if p.Slug == slug {
					c := catByID[p.CategoryID]
					return prodWithCatCols, [][]driver.Value{append(prodRow(p), c.Slug, c.Name)}, nil
				}
			}
			return prodWithCatCols, nil, nil

		// Legacy GetProductBySlug
		case norm == "SELECT * FROM products WHERE slug = $1":
			slug := args[0].(string)
			for _, p := range products {
				if p.Slug == slug {
					return prodCols, [][]driver.Value{prodRow(p)}, nil
				}
			}
			return prodCols, nil, nil

		// Batch products with meta: by category slug
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)") && strings.Contains(norm, "WHERE c.slug = $1"):
			slug := args[0].(string)
			var rows [][]driver.Value
			for _, p := range products {
				if catByID[p.CategoryID].Slug == slug {
					rows = append(rows, prodMetaRow(p))
				}
			}
			return prodWithMetaCols, rows, nil

		// Batch products with meta: featured
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)") && strings.Contains(norm, "WHERE p.is_featured = TRUE"):
			var rows [][]driver.Value
			for _, p := range products {
				if p.IsFeatured {
					rows = append(rows, prodMetaRow(p))
				}
			}
			return prodWithMetaCols, rows, nil

		// Batch products with meta: recommendations
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)") && strings.Contains(norm, "WHERE p.id != $1"):
			excludeID := argInt(args[0])
			catID := argInt(args[1])
			var sameCat, otherFeat, otherRest []Product
			for _, p := range products {
				if p.ID == excludeID {
					continue
				}
				switch {
				case p.CategoryID == catID:
					sameCat = append(sameCat, p)
				case p.IsFeatured:
					otherFeat = append(otherFeat, p)
				default:
					otherRest = append(otherRest, p)
				}
			}
			ordered := append(append(sameCat, otherFeat...), otherRest...)
			if len(ordered) > 4 {
				ordered = ordered[:4]
			}
			var rows [][]driver.Value
			for _, p := range ordered {
				rows = append(rows, prodMetaRow(p))
			}
			return prodWithMetaCols, rows, nil

		// Batch products with meta: search
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)") && strings.Contains(norm, "ILIKE"):
			q := strings.ToLower(args[0].(string))
			var rows [][]driver.Value
			for _, p := range products {
				if strings.Contains(strings.ToLower(p.Name), q) || strings.Contains(strings.ToLower(p.Description), q) {
					rows = append(rows, prodMetaRow(p))
				}
			}
			return prodWithMetaCols, rows, nil

		// Batch products with meta: default all
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)"):
			var rows [][]driver.Value
			for _, p := range products {
				rows = append(rows, prodMetaRow(p))
			}
			return prodWithMetaCols, rows, nil

		// Legacy ListProducts variants
		case norm == "SELECT * FROM products WHERE category_id = $1 ORDER BY id ASC":
			catID := argInt(args[0])
			var rows [][]driver.Value
			for _, p := range products {
				if p.CategoryID == catID {
					rows = append(rows, prodRow(p))
				}
			}
			return prodCols, rows, nil

		case norm == "SELECT * FROM products WHERE is_featured = TRUE ORDER BY id ASC":
			var rows [][]driver.Value
			for _, p := range products {
				if p.IsFeatured {
					rows = append(rows, prodRow(p))
				}
			}
			return prodCols, rows, nil

		case norm == "SELECT * FROM products ORDER BY id ASC":
			var rows [][]driver.Value
			for _, p := range products {
				rows = append(rows, prodRow(p))
			}
			return prodCols, rows, nil

		// Legacy recommendations
		case norm == "SELECT category_id FROM products WHERE id = $1":
			pid := argInt(args[0])
			for _, p := range products {
				if p.ID == pid {
					return []string{"category_id"}, [][]driver.Value{{int64(p.CategoryID)}}, nil
				}
			}
			return []string{"category_id"}, nil, nil

		case strings.Contains(norm, "SELECT * FROM products WHERE id != $1"):
			excludeID := argInt(args[0])
			catID := argInt(args[1])
			var sameCat, otherFeat, otherRest []Product
			for _, p := range products {
				if p.ID == excludeID {
					continue
				}
				switch {
				case p.CategoryID == catID:
					sameCat = append(sameCat, p)
				case p.IsFeatured:
					otherFeat = append(otherFeat, p)
				default:
					otherRest = append(otherRest, p)
				}
			}
			ordered := append(append(sameCat, otherFeat...), otherRest...)
			if len(ordered) > 4 {
				ordered = ordered[:4]
			}
			var rows [][]driver.Value
			for _, p := range ordered {
				rows = append(rows, prodRow(p))
			}
			return prodCols, rows, nil

		// Legacy search
		case strings.Contains(norm, "SELECT * FROM products WHERE name ILIKE"):
			q := strings.ToLower(args[0].(string))
			var rows [][]driver.Value
			for _, p := range products {
				if strings.Contains(strings.ToLower(p.Name), q) || strings.Contains(strings.ToLower(p.Description), q) {
					rows = append(rows, prodRow(p))
				}
			}
			return prodCols, rows, nil

		// Batch variants ANY($1::int[])
		case strings.Contains(norm, "FROM product_variants WHERE product_id = ANY($1::int[])"):
			ids, ok := args[0].([]int32)
			if !ok {
				return nil, nil, errors.New("expected []int32 parameter for ANY($1::int[])")
			}
			want := make(map[int]struct{}, len(ids))
			for _, id := range ids {
				want[int(id)] = struct{}{}
			}
			var rows [][]driver.Value
			for _, v := range variants {
				if _, ok := want[v.ProductID]; ok {
					rows = append(rows, varRow(v))
				}
			}
			return varCols, rows, nil

		// Legacy variants per product
		case norm == "SELECT * FROM product_variants WHERE product_id = $1 ORDER BY id ASC":
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, v := range variants {
				if v.ProductID == pid {
					rows = append(rows, varRow(v))
				}
			}
			return varCols, rows, nil

		// Batch GetProductInventory
		case norm == "SELECT id, sku, stock_quantity FROM product_variants WHERE product_id = $1 ORDER BY id ASC":
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, v := range variants {
				if v.ProductID == pid {
					rows = append(rows, []driver.Value{int64(v.ID), v.SKU, int64(v.StockQuantity)})
				}
			}
			return []string{"id", "sku", "stock_quantity"}, rows, nil

		// Legacy GetProductInventory
		case norm == "SELECT id, sku FROM product_variants WHERE product_id = $1 ORDER BY id ASC":
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, v := range variants {
				if v.ProductID == pid {
					rows = append(rows, []driver.Value{int64(v.ID), v.SKU})
				}
			}
			return []string{"id", "sku"}, rows, nil

		case norm == "SELECT stock_quantity FROM product_variants WHERE id = $1":
			vid := argInt(args[0])
			for _, v := range variants {
				if v.ID == vid {
					return []string{"stock_quantity"}, [][]driver.Value{{int64(v.StockQuantity)}}, nil
				}
			}
			return []string{"stock_quantity"}, nil, nil

		default:
			return nil, nil, errors.New("unexpected SQL in stub: " + norm)
		}
	}
}

func runHandlerRequest(t *testing.T, db *sql.DB, ffSQLBatch bool, method, target string) (*httptest.ResponseRecorder, []attribute.KeyValue) {
	t.Helper()

	spanRecorder := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(spanRecorder))
	defer func() { _ = tp.Shutdown(context.Background()) }()

	mux := http.NewServeMux()
	h := New(db, config.Config{
		SimulatedLatencyMS: 0, // disable sleep in unit tests; SearchProducts jitter logic remains intact
		FFSQLBatch:         ffSQLBatch,
	})
	h.RegisterRoutes(mux)

	ctx, span := tp.Tracer("test").Start(context.Background(), "http.request")
	req := httptest.NewRequest(method, target, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	span.End()

	ended := spanRecorder.Ended()
	if len(ended) == 0 {
		t.Fatal("expected active span to be recorded")
	}
	return rec, ended[0].Attributes()
}

func assertSpanHasSQLBatchAttr(t *testing.T, attrs []attribute.KeyValue, want bool) {
	t.Helper()
	for _, kv := range attrs {
		if kv.Key == "flags.sql_batch" {
			if kv.Value.AsBool() != want {
				t.Fatalf("span attribute flags.sql_batch = %v, want %v", kv.Value.AsBool(), want)
			}
			return
		}
	}
	t.Fatalf("span missing flags.sql_batch attribute (got %v)", attrs)
}

func TestBatchSQLQueryCountsAndJSONParity(t *testing.T) {
	harness := &stubSQLHarness{responder: makeFixtureResponder()}
	db := harness.openDB(t)

	tests := []struct {
		name              string
		method            string
		target            string
		wantStatus        int
		wantBatchQueries  int
		wantLegacyQueries int
		ignoreCheckedAt   bool
	}{
		{
			name:              "ListCategories runs 1 query in batch vs 1+N in legacy",
			method:            http.MethodGet,
			target:            "/api/categories",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  1,
			wantLegacyQueries: 4, // 1 + 3 categories
		},
		{
			name:              "ListProducts default runs 2 queries in batch vs 1+3N in legacy",
			method:            http.MethodGet,
			target:            "/api/products",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  2,
			wantLegacyQueries: 10, // 1 + 3*3 products
		},
		{
			name:              "ListProducts by category runs 2 queries in batch",
			method:            http.MethodGet,
			target:            "/api/products?category=single-origin",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  2,
			wantLegacyQueries: 8, // 1 cat lookup + 1 products + 3*2 products
		},
		{
			name:              "ListProducts unknown category runs 1 query and returns empty list",
			method:            http.MethodGet,
			target:            "/api/products?category=does-not-exist",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  1,
			wantLegacyQueries: 1,
		},
		{
			name:              "ListProducts featured runs 2 queries in batch",
			method:            http.MethodGet,
			target:            "/api/products?featured=true",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  2,
			wantLegacyQueries: 7, // 1 + 3*2 featured products
		},
		{
			name:              "GetProductBySlug runs 1 query in batch vs 2 in legacy",
			method:            http.MethodGet,
			target:            "/api/products/ethiopia-yirgacheffe",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  1,
			wantLegacyQueries: 2,
		},
		{
			name:              "GetProductBySlug missing returns 404 in 1 query",
			method:            http.MethodGet,
			target:            "/api/products/unknown-slug",
			wantStatus:        http.StatusNotFound,
			wantBatchQueries:  1,
			wantLegacyQueries: 1,
		},
		{
			name:              "GetProductInventory runs 1 query in batch vs 1+N in legacy",
			method:            http.MethodGet,
			target:            "/api/products/1/inventory",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  1,
			wantLegacyQueries: 4, // 1 + 3 variants
			ignoreCheckedAt:   true,
		},
		{
			name:              "GetProductRecommendations runs 3 queries in batch vs 1+1+3N in legacy",
			method:            http.MethodGet,
			target:            "/api/products/1/recommendations",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  3,
			wantLegacyQueries: 8, // 1 cat lookup + 1 recs + 3*2 recs
		},
		{
			name:              "GetProductRecommendations missing product returns 404 in 1 query",
			method:            http.MethodGet,
			target:            "/api/products/999/recommendations",
			wantStatus:        http.StatusNotFound,
			wantBatchQueries:  1,
			wantLegacyQueries: 1,
		},
		{
			name:              "SearchProducts runs 2 queries in batch vs 1+3N in legacy",
			method:            http.MethodGet,
			target:            "/api/search?q=coffee",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  2,
			wantLegacyQueries: 7, // 1 + 3*2 matching products
		},
		{
			name:              "SearchProducts empty query runs 0 queries",
			method:            http.MethodGet,
			target:            "/api/search?q=",
			wantStatus:        http.StatusOK,
			wantBatchQueries:  0,
			wantLegacyQueries: 0,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			harness.reset()
			legacyRec, legacyAttrs := runHandlerRequest(t, db, false, tc.method, tc.target)
			legacyQueries := harness.snapshot()

			harness.reset()
			batchRec, batchAttrs := runHandlerRequest(t, db, true, tc.method, tc.target)
			batchQueries := harness.snapshot()

			if legacyRec.Code != tc.wantStatus {
				t.Fatalf("legacy status = %d, want %d (body=%s)", legacyRec.Code, tc.wantStatus, legacyRec.Body.String())
			}
			if batchRec.Code != tc.wantStatus {
				t.Fatalf("batch status = %d, want %d (body=%s)", batchRec.Code, tc.wantStatus, batchRec.Body.String())
			}
			if len(legacyQueries) != tc.wantLegacyQueries {
				t.Fatalf("legacy query count = %d, want %d", len(legacyQueries), tc.wantLegacyQueries)
			}
			if len(batchQueries) != tc.wantBatchQueries {
				t.Fatalf("batch query count = %d, want %d", len(batchQueries), tc.wantBatchQueries)
			}

			assertSpanHasSQLBatchAttr(t, legacyAttrs, false)
			assertSpanHasSQLBatchAttr(t, batchAttrs, true)

			var legacyObj, batchObj map[string]any
			if err := json.Unmarshal(legacyRec.Body.Bytes(), &legacyObj); err != nil {
				t.Fatalf("unmarshal legacy JSON: %v", err)
			}
			if err := json.Unmarshal(batchRec.Body.Bytes(), &batchObj); err != nil {
				t.Fatalf("unmarshal batch JSON: %v", err)
			}
			if tc.ignoreCheckedAt {
				delete(legacyObj, "checked_at")
				delete(batchObj, "checked_at")
			}
			if !reflect.DeepEqual(legacyObj, batchObj) {
				t.Fatalf("JSON parity mismatch:\nlegacy: %s\nbatch:  %s", legacyRec.Body.String(), batchRec.Body.String())
			}
		})
	}
}
