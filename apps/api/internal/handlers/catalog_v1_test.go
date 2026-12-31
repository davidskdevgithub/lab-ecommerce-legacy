package handlers

import (
	"database/sql/driver"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/lab-ecommerce-legacy/api/internal/config"
)

func TestProductCursorEncodeDecode(t *testing.T) {
	for _, id := range []int{1, 42, 999999} {
		tok := encodeProductCursor(id)
		got, err := decodeProductCursor(tok)
		if err != nil {
			t.Fatalf("decodeProductCursor(%q) error = %v", tok, err)
		}
		if got != id {
			t.Fatalf("round-trip id = %d, want %d", got, id)
		}
	}

	invalid := []string{
		"",
		"!!!not-base64!!!",
		base64.RawURLEncoding.EncodeToString([]byte("offset:1")),
		base64.RawURLEncoding.EncodeToString([]byte("id:0")),
		base64.RawURLEncoding.EncodeToString([]byte("id:-5")),
		base64.RawURLEncoding.EncodeToString([]byte("id:01")),
		base64.RawURLEncoding.EncodeToString([]byte("id:+1")),
		base64.RawURLEncoding.EncodeToString([]byte("id:abc")),
		base64.RawURLEncoding.EncodeToString([]byte("id:1 ")),
	}
	for _, raw := range invalid {
		if got, err := decodeProductCursor(raw); err == nil {
			t.Fatalf("decodeProductCursor(%q) unexpectedly succeeded with id=%d", raw, got)
		}
	}
}

func TestCatalogV1ParamValidation(t *testing.T) {
	harness := &stubSQLHarness{responder: makeCatalogV1FixtureResponder()}
	db := harness.openDB(t)

	mux := http.NewServeMux()
	h := New(db, config.Config{FFSQLBatch: true})
	h.RegisterRoutes(mux)

	badRequests := []struct {
		target    string
		wantError string
	}{
		{target: "/api/products?view=invalid", wantError: "invalid_view"},
		{target: "/api/products?limit=0", wantError: "invalid_limit"},
		{target: "/api/products?limit=-5", wantError: "invalid_limit"},
		{target: "/api/products?limit=abc", wantError: "invalid_limit"},
		{target: "/api/products?limit=", wantError: "invalid_limit"},
		{target: "/api/products?cursor=not-valid", wantError: "invalid_cursor"},
		{target: "/api/products?cursor=", wantError: "invalid_cursor"},
		{target: "/api/products/1/recommendations?view=full", wantError: "invalid_view"},
		{target: "/api/categories?view=card", wantError: "invalid_view"},
		{target: "/api/products/ethiopia-yirgacheffe?include=", wantError: "invalid_include"},
		{target: "/api/products/ethiopia-yirgacheffe?include=variants,", wantError: "invalid_include"},
		{target: "/api/products/ethiopia-yirgacheffe?include=variants,unknown", wantError: "invalid_include"},
		{target: "/api/products/ethiopia-yirgacheffe?include=variants&view=invalid", wantError: "invalid_view"},
		{target: "/api/products/ethiopia-yirgacheffe?include=%zz", wantError: "invalid_query"},
		{target: "/api/products?view=%zz", wantError: "invalid_query"},
		{target: "/api/categories?view=%zz", wantError: "invalid_query"},
		{target: "/api/products/1/recommendations?view=%zz", wantError: "invalid_query"},
	}

	for _, tc := range badRequests {
		t.Run(tc.target, func(t *testing.T) {
			harness.reset()
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (body=%s)", rec.Code, rec.Body.String())
			}
			var body map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("unmarshal error body: %v", err)
			}
			if body["error"] != tc.wantError {
				t.Fatalf("error = %q, want %q", body["error"], tc.wantError)
			}
			if len(harness.snapshot()) != 0 {
				t.Fatalf("expected 0 SQL queries on validation error, got %d", len(harness.snapshot()))
			}
		})
	}

	t.Run("limit > 100 clamps to 100", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/products?limit=250", nil)
		q, err := parseStrictQuery(req)
		if err != nil {
			t.Fatalf("parseStrictQuery: %v", err)
		}
		params, errCode := parseListProductsParams(q)
		if errCode != "" {
			t.Fatalf("unexpected errCode %q", errCode)
		}
		if params.limit != 100 {
			t.Fatalf("limit = %d, want 100", params.limit)
		}
	})

	t.Run("cursor without limit uses default page limit", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/products?cursor="+encodeProductCursor(1), nil)
		q, err := parseStrictQuery(req)
		if err != nil {
			t.Fatalf("parseStrictQuery: %v", err)
		}
		params, errCode := parseListProductsParams(q)
		if errCode != "" {
			t.Fatalf("unexpected errCode %q", errCode)
		}
		if !params.paginated || params.limit != defaultPageLimit || params.afterID != 1 {
			t.Fatalf("unexpected params: %+v", params)
		}
	})
}

func makeCatalogV1FixtureResponder() stubQueryResponder {
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)

	catPublicCols := []string{"id", "slug", "name", "description", "hero_image", "display_order", "created_at", "product_count"}
	catBatchCols := []string{"id", "slug", "name", "description", "hero_image", "display_order", "internal_notes", "created_at", "product_count"}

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
	prodWithMetaTotalCols := append(append([]string(nil), prodWithMetaCols...), "total_count")

	cardCols := []string{
		"id", "slug", "name", "category_id", "product_type",
		"origin", "roast_level", "flavor_notes", "short_description",
		"image_url", "base_price_cents", "is_featured",
		"is_subscribable", "subscription_discount_pct", "bag_count",
		"category_slug", "category_name",
		"review_count", "rating_avg",
		"variant_count", "min_price_cents", "available_grinds",
	}
	cardTotalCols := append(append([]string(nil), cardCols...), "total_count")

	varCols := []string{
		"id", "product_id", "sku", "label", "weight_grams",
		"grind_type", "price_cents", "compare_at_price_cents",
		"stock_quantity", "is_default", "created_at",
	}
	reviewCols := []string{
		"id", "product_id", "author_name", "author_city",
		"rating", "title", "body", "brew_method_used",
		"verified_purchase", "created_at",
	}

	categories := []Category{
		{ID: 1, Slug: "single-origin", Name: "Single Origin", Description: "Bright lots", HeroImage: "/cat-1.png", DisplayOrder: 1, InternalNotes: "secret-margin-note-1", CreatedAt: now},
		{ID: 2, Slug: "gear", Name: "Brew Gear", Description: "Tools", HeroImage: "/cat-2.png", DisplayOrder: 2, InternalNotes: "secret-margin-note-2", CreatedAt: now},
	}
	catByID := map[int]Category{1: categories[0], 2: categories[1]}

	products := []Product{
		{
			ID: 1, Slug: "ethiopia-yirgacheffe", Name: "Ethiopia Yirgacheffe", CategoryID: 1, ProductType: "coffee",
			Origin: "Ethiopia", Region: "Gedeb", Farm: "Worka", RoastLevel: "light", Process: "washed", Altitude: "2100m",
			FlavorNotes: json.RawMessage(`["jasmine","peach"]`), BrewMethods: json.RawMessage(`["pour_over"]`),
			ShortDescription: "Floral washed lot", Description: "Very long description omitted in card view",
			TastingStory: "Long story omitted", RoasterNotes: "Long roaster notes omitted", Metadata: json.RawMessage(`{"lot":"A1"}`),
			ImageURL: "/p1.png", GalleryURLs: json.RawMessage(`["/p1.png","/p1-alt.png"]`),
			BasePriceCents: 2100, IsFeatured: true, IsSubscribable: true, SubscriptionDiscountPct: 15, BagCount: 1, CreatedAt: now,
		},
		{
			ID: 2, Slug: "colombia-huila", Name: "Colombia Huila", CategoryID: 1, ProductType: "coffee",
			Origin: "Colombia", Region: "Huila", Farm: "El Paraiso", RoastLevel: "medium", Process: "honey", Altitude: "1850m",
			FlavorNotes: json.RawMessage(`["caramel"]`), BrewMethods: json.RawMessage(`["espresso"]`),
			ShortDescription: "Sweet honey lot", Description: "Long Colombia description",
			TastingStory: "Story 2", RoasterNotes: "Notes 2", Metadata: json.RawMessage(`{"lot":"B2"}`),
			ImageURL: "/p2.png", GalleryURLs: json.RawMessage(`["/p2.png"]`),
			BasePriceCents: 1950, IsFeatured: false, IsSubscribable: true, SubscriptionDiscountPct: 15, BagCount: 1, CreatedAt: now,
		},
		{
			ID: 3, Slug: "gooseneck-kettle", Name: "Gooseneck Kettle", CategoryID: 2, ProductType: "accessory",
			Origin: "", Region: "", Farm: "", RoastLevel: "none", Process: "", Altitude: "",
			FlavorNotes: json.RawMessage(`[]`), BrewMethods: json.RawMessage(`["pour_over"]`),
			ShortDescription: "Precision pour kettle", Description: "Long kettle description",
			TastingStory: "", RoasterNotes: "", Metadata: json.RawMessage(`{"material":"steel"}`),
			ImageURL: "/p3.png", GalleryURLs: json.RawMessage(`["/p3.png"]`),
			BasePriceCents: 8900, IsFeatured: true, IsSubscribable: false, SubscriptionDiscountPct: 0, BagCount: 0, CreatedAt: now,
		},
		{
			ID: 4, Slug: "zero-variant-gift-card", Name: "Gift Card", CategoryID: 2, ProductType: "accessory",
			Origin: "", Region: "", Farm: "", RoastLevel: "none", Process: "", Altitude: "",
			FlavorNotes: json.RawMessage(`[]`), BrewMethods: json.RawMessage(`[]`),
			ShortDescription: "Digital gift card", Description: "Zero-variant test fixture",
			TastingStory: "", RoasterNotes: "", Metadata: json.RawMessage(`{}`),
			ImageURL: "/p4.png", GalleryURLs: json.RawMessage(`[]`),
			BasePriceCents: 5000, IsFeatured: false, IsSubscribable: false, SubscriptionDiscountPct: 0, BagCount: 0, CreatedAt: now,
		},
	}

	variants := []Variant{
		{ID: 101, ProductID: 1, SKU: "ETH-250-PO", Label: "250g Pour Over", WeightGrams: 250, GrindType: "pour_over", PriceCents: 2100, CompareAtPriceCents: 2400, StockQuantity: 0, IsDefault: false, CreatedAt: now},
		{ID: 102, ProductID: 1, SKU: "ETH-250-WB", Label: "250g Whole Bean", WeightGrams: 250, GrindType: "whole_bean", PriceCents: 2050, CompareAtPriceCents: 0, StockQuantity: 6, IsDefault: true, CreatedAt: now},
		{ID: 103, ProductID: 1, SKU: "ETH-500-ES", Label: "500g Espresso", WeightGrams: 500, GrindType: "espresso", PriceCents: 3800, CompareAtPriceCents: 0, StockQuantity: 15, IsDefault: false, CreatedAt: now},
		{ID: 201, ProductID: 2, SKU: "COL-250-WB", Label: "250g Whole Bean", WeightGrams: 250, GrindType: "whole_bean", PriceCents: 1950, CompareAtPriceCents: 0, StockQuantity: 12, IsDefault: true, CreatedAt: now},
		{ID: 301, ProductID: 3, SKU: "KET-BLK", Label: "Matte Black", WeightGrams: 0, GrindType: "none", PriceCents: 8900, CompareAtPriceCents: 0, StockQuantity: 9, IsDefault: true, CreatedAt: now},
	}

	reviews := []Review{
		{ID: 1, ProductID: 1, AuthorName: "Ana", AuthorCity: "Austin", Rating: 5, Title: "Amazing", Body: "Super floral", BrewMethodUsed: "pour_over", VerifiedPurchase: true, CreatedAt: now},
		{ID: 2, ProductID: 1, AuthorName: "Leo", AuthorCity: "Seattle", Rating: 4, Title: "Great", Body: "Clean cup", BrewMethodUsed: "pour_over", VerifiedPurchase: true, CreatedAt: now},
	}

	argInt := func(v any) int {
		switch n := v.(type) {
		case int:
			return n
		case int32:
			return int(n)
		case int64:
			return int(n)
		default:
			panic("expected integer arg")
		}
	}

	reviewStatsFor := func(pid int) (int, float64) {
		cnt, sum := 0, 0
		for _, rev := range reviews {
			if rev.ProductID == pid {
				cnt++
				sum += rev.Rating
			}
		}
		if cnt == 0 {
			return 0, 0
		}
		return cnt, float64(sum) / float64(cnt)
	}

	variantSummaryFor := func(p Product) (int, int, []byte) {
		cnt := 0
		minPrice := 0
		grindSet := map[string]struct{}{}
		for _, v := range variants {
			if v.ProductID != p.ID {
				continue
			}
			cnt++
			if cnt == 1 || v.PriceCents < minPrice {
				minPrice = v.PriceCents
			}
			if v.GrindType != "" && v.GrindType != "none" {
				grindSet[v.GrindType] = struct{}{}
			}
		}
		if cnt == 0 {
			minPrice = p.BasePriceCents
		}
		grinds := make([]string, 0, len(grindSet))
		for g := range grindSet {
			grinds = append(grinds, g)
		}
		sort.Strings(grinds)
		raw, _ := json.Marshal(grinds)
		return cnt, minPrice, raw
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
		cnt, avg := reviewStatsFor(p.ID)
		return append(prodRow(p), c.Slug, c.Name, int64(cnt), avg)
	}

	cardRow := func(p Product) []driver.Value {
		c := catByID[p.CategoryID]
		rcnt, ravg := reviewStatsFor(p.ID)
		vcnt, minPrice, grindsJSON := variantSummaryFor(p)
		return []driver.Value{
			int64(p.ID), p.Slug, p.Name, int64(p.CategoryID), p.ProductType,
			p.Origin, p.RoastLevel, []byte(p.FlavorNotes), p.ShortDescription,
			p.ImageURL, int64(p.BasePriceCents), p.IsFeatured,
			p.IsSubscribable, int64(p.SubscriptionDiscountPct), int64(p.BagCount),
			c.Slug, c.Name,
			int64(rcnt), ravg,
			int64(vcnt), int64(minPrice), grindsJSON,
		}
	}

	varRow := func(v Variant) []driver.Value {
		return []driver.Value{
			int64(v.ID), int64(v.ProductID), v.SKU, v.Label, int64(v.WeightGrams),
			v.GrindType, int64(v.PriceCents), int64(v.CompareAtPriceCents),
			int64(v.StockQuantity), v.IsDefault, v.CreatedAt,
		}
	}

	filterProducts := func(norm string, args []any) ([]Product, int) {
		var matched []Product
		argOffset := 0
		switch {
		case strings.Contains(norm, "WHERE c.slug = $1"):
			slug := args[0].(string)
			argOffset = 1
			for _, p := range products {
				if catByID[p.CategoryID].Slug == slug {
					matched = append(matched, p)
				}
			}
		case strings.Contains(norm, "WHERE p.is_featured = TRUE"):
			for _, p := range products {
				if p.IsFeatured {
					matched = append(matched, p)
				}
			}
		default:
			matched = append(matched, products...)
		}
		return matched, argOffset
	}

	orderRecommendations := func(excludeID, catID int) []Product {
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
		return ordered
	}

	return func(query string, args []any) ([]string, [][]driver.Value, error) {
		norm := strings.Join(strings.Fields(query), " ")

		switch {
		// Public categories (?view=public, no internal_notes)
		case strings.Contains(norm, "FROM categories c LEFT JOIN products p") && !strings.Contains(norm, "internal_notes"):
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
					int64(c.DisplayOrder), c.CreatedAt, cnt,
				})
			}
			return catPublicCols, rows, nil

		// Batch categories (with internal_notes)
		case strings.Contains(norm, "FROM categories c LEFT JOIN products p") && strings.Contains(norm, "internal_notes"):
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

		// Fallback count query for past-end cursor
		case strings.HasPrefix(norm, "SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id"):
			matched, _ := filterProducts(norm, args)
			return []string{"count"}, [][]driver.Value{{int64(len(matched))}}, nil

		// Paginated card query (WITH matched ...)
		case strings.HasPrefix(norm, "WITH matched AS") && strings.Contains(norm, "available_grinds"):
			matched, offset := filterProducts(norm, args)
			afterID := argInt(args[offset])
			limit := argInt(args[offset+1])
			total := int64(len(matched))
			var rows [][]driver.Value
			for _, p := range matched {
				if p.ID <= afterID {
					continue
				}
				rows = append(rows, append(cardRow(p), total))
				if len(rows) >= limit {
					break
				}
			}
			return cardTotalCols, rows, nil

		// Paginated full view query (WITH matched ...)
		case strings.HasPrefix(norm, "WITH matched AS") && !strings.Contains(norm, "available_grinds"):
			matched, offset := filterProducts(norm, args)
			afterID := argInt(args[offset])
			limit := argInt(args[offset+1])
			total := int64(len(matched))
			var rows [][]driver.Value
			for _, p := range matched {
				if p.ID <= afterID {
					continue
				}
				rows = append(rows, append(prodMetaRow(p), total))
				if len(rows) >= limit {
					break
				}
			}
			return prodWithMetaTotalCols, rows, nil

		// Recommendations card view
		case strings.Contains(norm, "available_grinds") && strings.Contains(norm, "WHERE p.id != $1"):
			ordered := orderRecommendations(argInt(args[0]), argInt(args[1]))
			var rows [][]driver.Value
			for _, p := range ordered {
				rows = append(rows, cardRow(p))
			}
			return cardCols, rows, nil

		// Unpaginated card query
		case strings.Contains(norm, "available_grinds"):
			matched, _ := filterProducts(norm, args)
			var rows [][]driver.Value
			for _, p := range matched {
				rows = append(rows, cardRow(p))
			}
			return cardCols, rows, nil

		// Default variant batch (SELECT DISTINCT ON (product_id))
		case strings.Contains(norm, "SELECT DISTINCT ON (product_id)"):
			ids, ok := args[0].([]int32)
			if !ok {
				return nil, nil, errors.New("expected []int32 for default variants")
			}
			want := map[int]struct{}{}
			for _, id := range ids {
				want[int(id)] = struct{}{}
			}
			byProd := map[int][]Variant{}
			for _, v := range variants {
				if _, ok := want[v.ProductID]; ok {
					byProd[v.ProductID] = append(byProd[v.ProductID], v)
				}
			}
			var pids []int
			for pid := range byProd {
				pids = append(pids, pid)
			}
			sort.Ints(pids)
			var rows [][]driver.Value
			for _, pid := range pids {
				vs := byProd[pid]
				sort.Slice(vs, func(i, j int) bool {
					if vs[i].IsDefault != vs[j].IsDefault {
						return vs[i].IsDefault
					}
					return vs[i].ID < vs[j].ID
				})
				rows = append(rows, varRow(vs[0]))
			}
			return varCols, rows, nil

		// All variants batch (ANY($1::int[]))
		case strings.Contains(norm, "FROM product_variants WHERE product_id = ANY($1::int[])"):
			ids, ok := args[0].([]int32)
			if !ok {
				return nil, nil, errors.New("expected []int32 for batch variants")
			}
			want := map[int]struct{}{}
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

		// Single product variants for ?include=variants
		case strings.Contains(norm, "FROM product_variants WHERE product_id = $1 ORDER BY id ASC") && strings.Contains(norm, "grind_type"):
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, v := range variants {
				if v.ProductID == pid {
					rows = append(rows, varRow(v))
				}
			}
			return varCols, rows, nil

		// Inventory for ?include=inventory
		case norm == "SELECT id, sku, stock_quantity FROM product_variants WHERE product_id = $1 ORDER BY id ASC":
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, v := range variants {
				if v.ProductID == pid {
					rows = append(rows, []driver.Value{int64(v.ID), v.SKU, int64(v.StockQuantity)})
				}
			}
			return []string{"id", "sku", "stock_quantity"}, rows, nil

		// Reviews for ?include=reviews
		case strings.Contains(norm, "FROM reviews WHERE product_id = $1"):
			pid := argInt(args[0])
			var rows [][]driver.Value
			for _, rev := range reviews {
				if rev.ProductID == pid {
					rows = append(rows, []driver.Value{
						int64(rev.ID), int64(rev.ProductID), rev.AuthorName, rev.AuthorCity,
						int64(rev.Rating), rev.Title, rev.Body, rev.BrewMethodUsed,
						rev.VerifiedPurchase, rev.CreatedAt,
					})
				}
			}
			return reviewCols, rows, nil

		// GetProductBySlug with category JOIN
		case strings.Contains(norm, "JOIN categories c ON c.id = p.category_id WHERE p.slug = $1"):
			slug := args[0].(string)
			for _, p := range products {
				if p.Slug == slug {
					c := catByID[p.CategoryID]
					return prodWithCatCols, [][]driver.Value{append(prodRow(p), c.Slug, c.Name)}, nil
				}
			}
			return prodWithCatCols, nil, nil

		// Recommendations lookup category_id
		case norm == "SELECT category_id FROM products WHERE id = $1":
			pid := argInt(args[0])
			for _, p := range products {
				if p.ID == pid {
					return []string{"category_id"}, [][]driver.Value{{int64(p.CategoryID)}}, nil
				}
			}
			return []string{"category_id"}, nil, nil

		// Recommendations full product view
		case strings.Contains(norm, "COALESCE(r.rating_avg, 0)") && strings.Contains(norm, "WHERE p.id != $1"):
			ordered := orderRecommendations(argInt(args[0]), argInt(args[1]))
			var rows [][]driver.Value
			for _, p := range ordered {
				rows = append(rows, prodMetaRow(p))
			}
			return prodWithMetaCols, rows, nil

		default:
			return nil, nil, errors.New("unexpected SQL in catalog_v1 stub: " + norm)
		}
	}
}

func TestListProductsCardProjectionAndPagination(t *testing.T) {
	harness := &stubSQLHarness{responder: makeCatalogV1FixtureResponder()}
	db := harness.openDB(t)

	heavyFields := []string{
		"metadata", "tasting_story", "roaster_notes", "description",
		"gallery_urls", "region", "farm", "process", "altitude", "brew_methods", "variants",
	}

	for _, ffBatch := range []bool{false, true} {
		name := "FF_SQL_BATCH=false"
		if ffBatch {
			name = "FF_SQL_BATCH=true"
		}
		t.Run("unpaginated view=card ("+name+")", func(t *testing.T) {
			mux := http.NewServeMux()
			New(db, config.Config{FFSQLBatch: ffBatch}).RegisterRoutes(mux)

			harness.reset()
			req := httptest.NewRequest(http.MethodGet, "/api/products?view=card", nil)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
			}
			if gotQ := len(harness.snapshot()); gotQ != 2 {
				t.Fatalf("query count = %d, want 2", gotQ)
			}

			var raw map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if _, ok := raw["has_more"]; ok {
				t.Fatalf("unpaginated response must omit has_more: %s", rec.Body.String())
			}
			if _, ok := raw["next_cursor"]; ok {
				t.Fatalf("unpaginated response must omit next_cursor: %s", rec.Body.String())
			}

			items := raw["products"].([]any)
			if len(items) != 4 || int(raw["total"].(float64)) != 4 {
				t.Fatalf("got %d products / total=%v, want 4", len(items), raw["total"])
			}

			for idx, item := range items {
				obj := item.(map[string]any)
				for _, hf := range heavyFields {
					if _, exists := obj[hf]; exists {
						t.Fatalf("card[%d] unexpectedly contains heavy field %q", idx, hf)
					}
				}
			}

			// Verify product 1 summary: default_variant is ID 102 (is_default=true), min_price=2050, variant_count=3, grinds sorted
			p1 := items[0].(map[string]any)
			if int(p1["variant_count"].(float64)) != 3 {
				t.Fatalf("p1 variant_count = %v, want 3", p1["variant_count"])
			}
			if int(p1["min_price_cents"].(float64)) != 2050 {
				t.Fatalf("p1 min_price_cents = %v, want 2050", p1["min_price_cents"])
			}
			defVar := p1["default_variant"].(map[string]any)
			if int(defVar["id"].(float64)) != 102 {
				t.Fatalf("p1 default_variant.id = %v, want 102", defVar["id"])
			}
			gotGrinds := make([]string, 0)
			for _, g := range p1["available_grinds"].([]any) {
				gotGrinds = append(gotGrinds, g.(string))
			}
			wantGrinds := []string{"espresso", "pour_over", "whole_bean"}
			if !reflect.DeepEqual(gotGrinds, wantGrinds) {
				t.Fatalf("p1 available_grinds = %v, want %v", gotGrinds, wantGrinds)
			}

			// Accessory with grind_type="none" must serialize available_grinds as [] (not null)
			p3 := items[2].(map[string]any)
			grinds3, ok := p3["available_grinds"].([]any)
			if !ok || len(grinds3) != 0 {
				t.Fatalf("accessory available_grinds = %#v, want empty JSON array []", p3["available_grinds"])
			}
		})
	}

	t.Run("cursor pagination across view=card pages and past-end cursor", func(t *testing.T) {
		mux := http.NewServeMux()
		New(db, config.Config{FFSQLBatch: false}).RegisterRoutes(mux)

		// Page 1: limit=2 -> 2 items, total=3, has_more=true, next_cursor=id:2
		harness.reset()
		rec1 := httptest.NewRecorder()
		mux.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/products?view=card&limit=2", nil))
		if rec1.Code != http.StatusOK {
			t.Fatalf("page 1 status = %d, body=%s", rec1.Code, rec1.Body.String())
		}
		if len(harness.snapshot()) != 2 {
			t.Fatalf("page 1 query count = %d, want 2", len(harness.snapshot()))
		}

		var page1 struct {
			Products   []ProductCard `json:"products"`
			Total      int           `json:"total"`
			HasMore    bool          `json:"has_more"`
			NextCursor string        `json:"next_cursor"`
		}
		if err := json.Unmarshal(rec1.Body.Bytes(), &page1); err != nil {
			t.Fatalf("unmarshal page1: %v", err)
		}
		if len(page1.Products) != 2 || page1.Total != 4 || !page1.HasMore || page1.NextCursor != encodeProductCursor(2) {
			t.Fatalf("unexpected page1: len=%d total=%d has_more=%v next_cursor=%q", len(page1.Products), page1.Total, page1.HasMore, page1.NextCursor)
		}

		// Page 2: limit=2&cursor=id:2 -> 2 items, total=4, has_more=false, no next_cursor
		harness.reset()
		rec2 := httptest.NewRecorder()
		mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/products?view=card&limit=2&cursor="+page1.NextCursor, nil))
		if rec2.Code != http.StatusOK {
			t.Fatalf("page 2 status = %d, body=%s", rec2.Code, rec2.Body.String())
		}
		if len(harness.snapshot()) != 2 {
			t.Fatalf("page 2 query count = %d, want 2", len(harness.snapshot()))
		}
		var page2Raw map[string]any
		_ = json.Unmarshal(rec2.Body.Bytes(), &page2Raw)
		if _, hasCursor := page2Raw["next_cursor"]; hasCursor {
			t.Fatalf("last page must omit next_cursor: %s", rec2.Body.String())
		}
		if int(page2Raw["total"].(float64)) != 4 || page2Raw["has_more"].(bool) {
			t.Fatalf("unexpected page2 metadata: %s", rec2.Body.String())
		}
		if len(page2Raw["products"].([]any)) != 2 {
			t.Fatalf("page2 products len = %d, want 2", len(page2Raw["products"].([]any)))
		}

		// Past-end cursor: empty products, total still 4, has_more=false, <= 2 queries
		harness.reset()
		rec3 := httptest.NewRecorder()
		mux.ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/api/products?view=card&limit=2&cursor="+encodeProductCursor(999), nil))
		if rec3.Code != http.StatusOK {
			t.Fatalf("past-end status = %d, body=%s", rec3.Code, rec3.Body.String())
		}
		if len(harness.snapshot()) != 2 {
			t.Fatalf("past-end query count = %d, want 2 (1 CTE + 1 count fallback, 0 variant queries)", len(harness.snapshot()))
		}
		var page3Raw map[string]any
		_ = json.Unmarshal(rec3.Body.Bytes(), &page3Raw)
		if len(page3Raw["products"].([]any)) != 0 || int(page3Raw["total"].(float64)) != 4 || page3Raw["has_more"].(bool) {
			t.Fatalf("unexpected past-end response: %s", rec3.Body.String())
		}
	})

	t.Run("unknown category paginated runs 1 query and returns empty list", func(t *testing.T) {
		mux := http.NewServeMux()
		New(db, config.Config{FFSQLBatch: true}).RegisterRoutes(mux)

		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products?view=card&category=unknown&limit=10", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if len(harness.snapshot()) != 1 {
			t.Fatalf("query count = %d, want 1", len(harness.snapshot()))
		}
		var raw map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &raw)
		if len(raw["products"].([]any)) != 0 || int(raw["total"].(float64)) != 0 || raw["has_more"].(bool) {
			t.Fatalf("unexpected unknown category response: %s", rec.Body.String())
		}
	})

	t.Run("default full view supports cursor pagination in 2 queries", func(t *testing.T) {
		mux := http.NewServeMux()
		New(db, config.Config{FFSQLBatch: false}).RegisterRoutes(mux)

		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products?limit=2", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		if len(harness.snapshot()) != 2 {
			t.Fatalf("query count = %d, want 2", len(harness.snapshot()))
		}
		var page struct {
			Products   []Product `json:"products"`
			Total      int       `json:"total"`
			HasMore    bool      `json:"has_more"`
			NextCursor string    `json:"next_cursor"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if len(page.Products) != 2 || page.Total != 4 || !page.HasMore || page.NextCursor == "" {
			t.Fatalf("unexpected full paginated page: %+v", page)
		}
		if len(page.Products[0].Variants) != 3 {
			t.Fatalf("expected full Product variants to be hydrated, got %d", len(page.Products[0].Variants))
		}
	})
}

func TestRecommendationsCardView(t *testing.T) {
	harness := &stubSQLHarness{responder: makeCatalogV1FixtureResponder()}
	db := harness.openDB(t)

	mux := http.NewServeMux()
	New(db, config.Config{FFSQLBatch: false}).RegisterRoutes(mux)

	harness.reset()
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/1/recommendations?view=card", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	if len(harness.snapshot()) != 3 {
		t.Fatalf("query count = %d, want 3", len(harness.snapshot()))
	}

	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	recs := raw["recommendations"].([]any)
	if len(recs) != 3 {
		t.Fatalf("recommendations len = %d, want 3", len(recs))
	}
	first := recs[0].(map[string]any)
	if _, hasMeta := first["metadata"]; hasMeta {
		t.Fatalf("card recommendation should omit metadata")
	}
	if first["default_variant"] == nil {
		t.Fatalf("card recommendation missing default_variant")
	}

	// Missing product still returns 404 in 1 query
	harness.reset()
	rec404 := httptest.NewRecorder()
	mux.ServeHTTP(rec404, httptest.NewRequest(http.MethodGet, "/api/products/999/recommendations?view=card", nil))
	if rec404.Code != http.StatusNotFound || len(harness.snapshot()) != 1 {
		t.Fatalf("404 status=%d queries=%d, want 404 and 1", rec404.Code, len(harness.snapshot()))
	}
}

func TestGetProductBySlugInclude(t *testing.T) {
	harness := &stubSQLHarness{responder: makeCatalogV1FixtureResponder()}
	db := harness.openDB(t)

	mux := http.NewServeMux()
	New(db, config.Config{FFSQLBatch: false}).RegisterRoutes(mux)

	t.Run("include=variants populates product.variants in 2 queries", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe?include=variants", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		if len(harness.snapshot()) != 2 {
			t.Fatalf("query count = %d, want 2", len(harness.snapshot()))
		}

		var raw map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &raw)
		for _, unexpected := range []string{"inventory", "reviews", "recommendations"} {
			if _, ok := raw[unexpected]; ok {
				t.Fatalf("did not expect top-level %q when only include=variants", unexpected)
			}
		}
		prod := raw["product"].(map[string]any)
		vs := prod["variants"].([]any)
		if len(vs) != 3 {
			t.Fatalf("product.variants len = %d, want 3", len(vs))
		}
	})

	t.Run("include=variants,inventory,reviews,recommendations returns full composite payload", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe?include=variants,inventory,reviews,recommendations", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}

		var raw map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}

		inv := raw["inventory"].(map[string]any)
		if int(inv["product_id"].(float64)) != 1 || len(inv["inventory"].([]any)) != 3 || inv["checked_at"] == "" {
			t.Fatalf("unexpected inventory payload: %#v", inv)
		}

		revs := raw["reviews"].(map[string]any)
		if int(revs["review_count"].(float64)) != 2 || revs["rating_avg"].(float64) != 4.5 || len(revs["reviews"].([]any)) != 2 {
			t.Fatalf("unexpected reviews payload: %#v", revs)
		}

		recs := raw["recommendations"].([]any)
		if len(recs) != 3 {
			t.Fatalf("recommendations len = %d, want 3", len(recs))
		}
		// Full product recommendations include variants
		firstRec := recs[0].(map[string]any)
		if firstRec["variants"] == nil {
			t.Fatalf("expected hydrated variants in default include=recommendations")
		}
	})

	t.Run("include=variants,recommendations&view=card returns card recommendations", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/ethiopia-yirgacheffe?include=variants,recommendations&view=card", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		var raw map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &raw)
		firstRec := raw["recommendations"].([]any)[0].(map[string]any)
		if _, hasMeta := firstRec["metadata"]; hasMeta {
			t.Fatalf("expected view=card recommendations to omit metadata")
		}
		if firstRec["default_variant"] == nil {
			t.Fatalf("expected view=card recommendations to include default_variant")
		}
	})

	t.Run("include=variants explicitly serializes empty array [] for 0-variant product", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/zero-variant-gift-card?include=variants", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		var raw map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		prod := raw["product"].(map[string]any)
		variantsVal, exists := prod["variants"]
		if !exists {
			t.Fatalf("expected product.variants key to be present when include=variants, got %s", rec.Body.String())
		}
		vs, ok := variantsVal.([]any)
		if !ok || len(vs) != 0 {
			t.Fatalf("expected product.variants to be [], got %#v", variantsVal)
		}
	})

	t.Run("missing slug with include returns 404 in 1 query", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/products/does-not-exist?include=variants", nil))
		if rec.Code != http.StatusNotFound || len(harness.snapshot()) != 1 {
			t.Fatalf("status=%d queries=%d, want 404 and 1", rec.Code, len(harness.snapshot()))
		}
	})
}

func TestListCategoriesPublicView(t *testing.T) {
	harness := &stubSQLHarness{responder: makeCatalogV1FixtureResponder()}
	db := harness.openDB(t)

	mux := http.NewServeMux()
	New(db, config.Config{FFSQLBatch: true}).RegisterRoutes(mux)

	t.Run("view=public omits internal_notes from SQL and JSON in 1 query", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/categories?view=public", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		qs := harness.snapshot()
		if len(qs) != 1 {
			t.Fatalf("query count = %d, want 1", len(qs))
		}
		if strings.Contains(strings.ToLower(qs[0].sql), "internal_notes") {
			t.Fatalf("public categories SQL should not select internal_notes: %s", qs[0].sql)
		}
		if strings.Contains(rec.Body.String(), "internal_notes") {
			t.Fatalf("public categories JSON must omit internal_notes: %s", rec.Body.String())
		}
		var raw map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &raw)
		cats := raw["categories"].([]any)
		if len(cats) != 2 || int(cats[0].(map[string]any)["product_count"].(float64)) != 2 {
			t.Fatalf("unexpected public categories payload: %s", rec.Body.String())
		}
	})

	t.Run("default categories endpoint keeps internal_notes for v0 compatibility", func(t *testing.T) {
		harness.reset()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/categories", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `"internal_notes":"secret-margin-note-1"`) {
			t.Fatalf("default categories JSON must retain internal_notes for v0 parity: %s", rec.Body.String())
		}
	})
}
