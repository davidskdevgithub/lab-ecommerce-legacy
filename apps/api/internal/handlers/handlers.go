package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/lab-ecommerce-legacy/api/internal/config"
	"github.com/lab-ecommerce-legacy/api/internal/middleware"
)

type Handler struct {
	DB  *sql.DB
	Cfg config.Config
}

func New(db *sql.DB, cfg config.Config) *Handler {
	return &Handler{DB: db, Cfg: cfg}
}

func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /", h.Root)
	mux.HandleFunc("GET /health", h.Health)

	mux.HandleFunc("GET /api/banners", h.ListBanners)
	mux.HandleFunc("GET /api/categories", h.ListCategories)
	mux.HandleFunc("GET /api/products", h.ListProducts)
	mux.HandleFunc("GET /api/products/{slug}", h.GetProductBySlug)
	mux.HandleFunc("GET /api/products/{id}/variants", h.GetProductVariants)
	mux.HandleFunc("GET /api/products/{id}/inventory", h.GetProductInventory)
	mux.HandleFunc("GET /api/products/{id}/reviews", h.GetProductReviews)
	mux.HandleFunc("GET /api/products/{id}/recommendations", h.GetProductRecommendations)
	mux.HandleFunc("GET /api/search", h.SearchProducts)

	mux.HandleFunc("GET /api/cart", h.GetCart)
	mux.HandleFunc("POST /api/cart/items", h.AddCartItem)
	mux.HandleFunc("PATCH /api/cart/items/{itemId}", h.UpdateCartItem)
	mux.HandleFunc("DELETE /api/cart/items/{itemId}", h.DeleteCartItem)
	mux.HandleFunc("POST /api/cart/promo", h.ApplyCartPromo)

	mux.HandleFunc("POST /api/checkout", h.Checkout)

	mux.HandleFunc("DELETE /api/synthetic/cleanup", h.CleanupSynthetic)
	mux.HandleFunc("POST /api/synthetic/cleanup", h.CleanupSynthetic)
}

type Category struct {
	ID            int       `json:"id"`
	Slug          string    `json:"slug"`
	Name          string    `json:"name"`
	Description   string    `json:"description"`
	HeroImage     string    `json:"hero_image"`
	DisplayOrder  int       `json:"display_order"`
	InternalNotes string    `json:"internal_notes"`
	ProductCount  int       `json:"product_count,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}

type Variant struct {
	ID                  int       `json:"id"`
	ProductID           int       `json:"product_id"`
	SKU                 string    `json:"sku"`
	Label               string    `json:"label"`
	WeightGrams         int       `json:"weight_grams"`
	GrindType           string    `json:"grind_type"`
	PriceCents          int       `json:"price_cents"`
	CompareAtPriceCents int       `json:"compare_at_price_cents"`
	StockQuantity       int       `json:"stock_quantity"`
	IsDefault           bool      `json:"is_default"`
	CreatedAt           time.Time `json:"created_at"`
}

type Product struct {
	ID                      int             `json:"id"`
	Slug                    string          `json:"slug"`
	Name                    string          `json:"name"`
	CategoryID              int             `json:"category_id"`
	CategorySlug            string          `json:"category_slug,omitempty"`
	CategoryName            string          `json:"category_name,omitempty"`
	ProductType             string          `json:"product_type"`
	Origin                  string          `json:"origin"`
	Region                  string          `json:"region"`
	Farm                    string          `json:"farm"`
	RoastLevel              string          `json:"roast_level"`
	Process                 string          `json:"process"`
	Altitude                string          `json:"altitude"`
	FlavorNotes             json.RawMessage `json:"flavor_notes"`
	BrewMethods             json.RawMessage `json:"brew_methods"`
	ShortDescription        string          `json:"short_description"`
	Description             string          `json:"description"`
	TastingStory            string          `json:"tasting_story"`
	RoasterNotes            string          `json:"roaster_notes"`
	Metadata                json.RawMessage `json:"metadata"`
	ImageURL                string          `json:"image_url"`
	GalleryURLs             json.RawMessage `json:"gallery_urls"`
	BasePriceCents          int             `json:"base_price_cents"`
	IsFeatured              bool            `json:"is_featured"`
	IsSubscribable          bool            `json:"is_subscribable"`
	SubscriptionDiscountPct int             `json:"subscription_discount_pct"`
	BagCount                int             `json:"bag_count"`
	RatingAvg               float64         `json:"rating_avg,omitempty"`
	ReviewCount             int             `json:"review_count,omitempty"`
	Variants                []Variant       `json:"variants,omitempty"`
	CreatedAt               time.Time       `json:"created_at"`
}

type Review struct {
	ID               int       `json:"id"`
	ProductID        int       `json:"product_id"`
	AuthorName       string    `json:"author_name"`
	AuthorCity       string    `json:"author_city"`
	Rating           int       `json:"rating"`
	Title            string    `json:"title"`
	Body             string    `json:"body"`
	BrewMethodUsed   string    `json:"brew_method_used"`
	VerifiedPurchase bool      `json:"verified_purchase"`
	CreatedAt        time.Time `json:"created_at"`
}

type Banner struct {
	ID        int       `json:"id"`
	Slug      string    `json:"slug"`
	Placement string    `json:"placement"`
	Title     string    `json:"title"`
	Subtitle  string    `json:"subtitle"`
	CTAText   string    `json:"cta_text"`
	CTAHref   string    `json:"cta_href"`
	PromoCode string    `json:"promo_code"`
	Active    bool      `json:"active"`
	Priority  int       `json:"priority"`
	CreatedAt time.Time `json:"created_at"`
}

func (h *Handler) Root(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service": "lab-ecommerce-legacy-api",
		"version": "0.2.0",
		"status":  "running",
	})
}

func (h *Handler) Health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()

	if err := h.DB.PingContext(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status":    "degraded",
			"service":   "lab-ecommerce-legacy-api",
			"database":  "disconnected",
			"error":     err.Error(),
			"timestamp": time.Now().UTC().Format(time.RFC3339),
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"service":   "lab-ecommerce-legacy-api",
		"version":   "0.2.0",
		"database":  "connected",
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	})
}

func (h *Handler) ListBanners(w http.ResponseWriter, r *http.Request) {
	// Deliberate legacy SELECT * with no Cache-Control
	rows, err := h.DB.QueryContext(r.Context(), `SELECT * FROM banners WHERE active = TRUE ORDER BY priority ASC`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load banners")
		return
	}
	defer rows.Close()

	banners := make([]Banner, 0)
	for rows.Next() {
		var b Banner
		if err := rows.Scan(
			&b.ID, &b.Slug, &b.Placement, &b.Title, &b.Subtitle,
			&b.CTAText, &b.CTAHref, &b.PromoCode, &b.Active, &b.Priority, &b.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan banner")
			return
		}
		banners = append(banners, b)
	}

	writeJSON(w, http.StatusOK, map[string]any{"banners": banners})
}

func (h *Handler) ListCategories(w http.ResponseWriter, r *http.Request) {
	rows, err := h.DB.QueryContext(r.Context(), `SELECT * FROM categories ORDER BY display_order ASC`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load categories")
		return
	}
	defer rows.Close()

	categories := make([]Category, 0)
	for rows.Next() {
		var c Category
		if err := rows.Scan(
			&c.ID, &c.Slug, &c.Name, &c.Description, &c.HeroImage,
			&c.DisplayOrder, &c.InternalNotes, &c.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan category")
			return
		}
		categories = append(categories, c)
	}

	// Deliberate N+1 query counting products per category
	for i := range categories {
		_ = h.DB.QueryRowContext(
			r.Context(),
			`SELECT COUNT(*) FROM products WHERE category_id = $1`,
			categories[i].ID,
		).Scan(&categories[i].ProductCount)
	}

	writeJSON(w, http.StatusOK, map[string]any{"categories": categories})
}

func (h *Handler) ListProducts(w http.ResponseWriter, r *http.Request) {
	categorySlug := strings.TrimSpace(r.URL.Query().Get("category"))
	featuredOnly := r.URL.Query().Get("featured") == "true"

	var rows *sql.Rows
	var err error

	// Deliberate legacy antipattern: SELECT *, unpaginated catalog dump
	switch {
	case categorySlug != "":
		var catID int
		err = h.DB.QueryRowContext(r.Context(), `SELECT id FROM categories WHERE slug = $1`, categorySlug).Scan(&catID)
		if errors.Is(err, sql.ErrNoRows) {
			writeJSON(w, http.StatusOK, map[string]any{"products": []Product{}, "total": 0})
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to lookup category")
			return
		}
		rows, err = h.DB.QueryContext(r.Context(), `SELECT * FROM products WHERE category_id = $1 ORDER BY id ASC`, catID)
	case featuredOnly:
		rows, err = h.DB.QueryContext(r.Context(), `SELECT * FROM products WHERE is_featured = TRUE ORDER BY id ASC`)
	default:
		rows, err = h.DB.QueryContext(r.Context(), `SELECT * FROM products ORDER BY id ASC`)
	}

	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load products")
		return
	}
	defer rows.Close()

	products, err := scanProducts(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan products")
		return
	}

	// Deliberate N+1 queries per product: category + all variants + review stats
	h.hydrateProductsNPlusOne(r.Context(), products, true)

	writeJSON(w, http.StatusOK, map[string]any{
		"products": products,
		"total":    len(products),
	})
}

// GetProductBySlug intentionally returns ONLY base product details without
// variants, inventory, reviews, or recommendations so PDP must waterfall 5 calls.
func (h *Handler) GetProductBySlug(w http.ResponseWriter, r *http.Request) {
	slug := strings.TrimSpace(r.PathValue("slug"))
	if slug == "" {
		writeError(w, http.StatusBadRequest, "missing product slug")
		return
	}

	row := h.DB.QueryRowContext(r.Context(), `SELECT * FROM products WHERE slug = $1`, slug)
	p, err := scanSingleProduct(row)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "product not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load product")
		return
	}

	_ = h.DB.QueryRowContext(
		r.Context(),
		`SELECT slug, name FROM categories WHERE id = $1`,
		p.CategoryID,
	).Scan(&p.CategorySlug, &p.CategoryName)

	writeJSON(w, http.StatusOK, map[string]any{"product": p})
}

func (h *Handler) GetProductVariants(w http.ResponseWriter, r *http.Request) {
	productID, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || productID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid product id")
		return
	}

	rows, err := h.DB.QueryContext(r.Context(), `SELECT * FROM product_variants WHERE product_id = $1 ORDER BY id ASC`, productID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load variants")
		return
	}
	defer rows.Close()

	variants, err := scanVariants(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan variants")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"product_id":        productID,
		"variants":          variants,
		"inventory_checked": false,
	})
}

func (h *Handler) GetProductInventory(w http.ResponseWriter, r *http.Request) {
	productID, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || productID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid product id")
		return
	}

	rows, err := h.DB.QueryContext(r.Context(), `SELECT id, sku FROM product_variants WHERE product_id = $1 ORDER BY id ASC`, productID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load inventory")
		return
	}
	defer rows.Close()

	type variantRef struct {
		ID  int
		SKU string
	}
	var refs []variantRef
	for rows.Next() {
		var ref variantRef
		if err := rows.Scan(&ref.ID, &ref.SKU); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan variant ref")
			return
		}
		refs = append(refs, ref)
	}

	// Deliberate N+1 per variant checking live warehouse stock
	inventory := make([]map[string]any, 0, len(refs))
	for _, ref := range refs {
		var qty int
		if err := h.DB.QueryRowContext(
			r.Context(),
			`SELECT stock_quantity FROM product_variants WHERE id = $1`,
			ref.ID,
		).Scan(&qty); err != nil {
			continue
		}
		status := "in_stock"
		if qty <= 0 {
			status = "out_of_stock"
		} else if qty <= 8 {
			status = "low_stock"
		}
		inventory = append(inventory, map[string]any{
			"variant_id":     ref.ID,
			"sku":            ref.SKU,
			"stock_quantity": qty,
			"status":         status,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"product_id": productID,
		"inventory":  inventory,
		"checked_at": time.Now().UTC().Format(time.RFC3339),
	})
}

func (h *Handler) GetProductReviews(w http.ResponseWriter, r *http.Request) {
	productID, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || productID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid product id")
		return
	}

	rows, err := h.DB.QueryContext(r.Context(), `SELECT * FROM reviews WHERE product_id = $1 ORDER BY created_at DESC, id DESC`, productID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load reviews")
		return
	}
	defer rows.Close()

	reviews := make([]Review, 0)
	ratingSum := 0
	for rows.Next() {
		var rev Review
		if err := rows.Scan(
			&rev.ID, &rev.ProductID, &rev.AuthorName, &rev.AuthorCity,
			&rev.Rating, &rev.Title, &rev.Body, &rev.BrewMethodUsed,
			&rev.VerifiedPurchase, &rev.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan review")
			return
		}
		ratingSum += rev.Rating
		reviews = append(reviews, rev)
	}

	avg := 0.0
	if len(reviews) > 0 {
		avg = math.Round(float64(ratingSum)/float64(len(reviews))*10) / 10
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"product_id":   productID,
		"review_count": len(reviews),
		"rating_avg":   avg,
		"reviews":      reviews,
	})
}

func (h *Handler) GetProductRecommendations(w http.ResponseWriter, r *http.Request) {
	productID, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || productID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid product id")
		return
	}

	var categoryID int
	if err := h.DB.QueryRowContext(r.Context(), `SELECT category_id FROM products WHERE id = $1`, productID).Scan(&categoryID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "product not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to lookup product")
		return
	}

	rows, err := h.DB.QueryContext(r.Context(), `
		SELECT * FROM products
		WHERE id != $1
		ORDER BY (category_id = $2) DESC, is_featured DESC, id ASC
		LIMIT 4`,
		productID, categoryID,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load recommendations")
		return
	}
	defer rows.Close()

	recs, err := scanProducts(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan recommendations")
		return
	}

	// Deliberate N+1 loading category, variants, and review summary for each recommendation
	h.hydrateProductsNPlusOne(r.Context(), recs, true)

	writeJSON(w, http.StatusOK, map[string]any{
		"product_id":      productID,
		"recommendations": recs,
	})
}

// SearchProducts implements deliberate naive substring matching (ILIKE on name/description only,
// ignoring flavor_notes/brew_methods/typos) with inverse-length jitter to expose client race conditions.
func (h *Handler) SearchProducts(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"query":    "",
			"products": []Product{},
			"total":    0,
		})
		return
	}

	// Deliberate latency quirk: shorter queries scan broader matches and return slower,
	// reproducing real out-of-order overwrites when storefront lacks debounce & AbortController.
	if h.Cfg.SimulatedLatencyMS > 0 {
		var extraMS int
		switch {
		case len(query) <= 3:
			extraMS = 220 + rand.IntN(120)
		case len(query) <= 5:
			extraMS = 90 + rand.IntN(60)
		default:
			extraMS = rand.IntN(25)
		}
		if extraMS > 0 {
			select {
			case <-time.After(time.Duration(extraMS) * time.Millisecond):
			case <-r.Context().Done():
				return
			}
		}
	}

	// Deliberate naive substring query: misses typos, flavor_notes, brew_methods, and roast_level
	rows, err := h.DB.QueryContext(r.Context(), `
		SELECT * FROM products
		WHERE name ILIKE '%' || $1 || '%'
		   OR description ILIKE '%' || $1 || '%'
		ORDER BY id ASC`,
		query,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "search query failed")
		return
	}
	defer rows.Close()

	products, err := scanProducts(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan search results")
		return
	}

	h.hydrateProductsNPlusOne(r.Context(), products, true)

	writeJSON(w, http.StatusOK, map[string]any{
		"query":    query,
		"products": products,
		"total":    len(products),
	})
}

func (h *Handler) CleanupSynthetic(w http.ResponseWriter, r *http.Request) {
	if !middleware.IsSynthetic(r.Context()) {
		writeError(w, http.StatusUnauthorized, "valid x-synthetic-traffic-key header is required")
		return
	}

	orderRes, err := h.DB.ExecContext(r.Context(), `DELETE FROM orders WHERE synthetic = TRUE`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete synthetic orders")
		return
	}
	deletedOrders, _ := orderRes.RowsAffected()

	cartRes, err := h.DB.ExecContext(r.Context(), `DELETE FROM carts WHERE synthetic = TRUE`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete synthetic carts")
		return
	}
	deletedCarts, _ := cartRes.RowsAffected()

	writeJSON(w, http.StatusOK, map[string]any{
		"status":         "ok",
		"deleted_orders": deletedOrders,
		"deleted_carts":  deletedCarts,
	})
}

func (h *Handler) hydrateProductsNPlusOne(ctx context.Context, products []Product, includeVariants bool) {
	for i := range products {
		_ = h.DB.QueryRowContext(
			ctx,
			`SELECT slug, name FROM categories WHERE id = $1`,
			products[i].CategoryID,
		).Scan(&products[i].CategorySlug, &products[i].CategoryName)

		var reviewCount int
		var ratingAvg float64
		_ = h.DB.QueryRowContext(
			ctx,
			`SELECT COUNT(*), COALESCE(AVG(rating), 0) FROM reviews WHERE product_id = $1`,
			products[i].ID,
		).Scan(&reviewCount, &ratingAvg)
		products[i].ReviewCount = reviewCount
		products[i].RatingAvg = math.Round(ratingAvg*10) / 10

		if includeVariants {
			vRows, err := h.DB.QueryContext(ctx, `SELECT * FROM product_variants WHERE product_id = $1 ORDER BY id ASC`, products[i].ID)
			if err == nil {
				variants, scanErr := scanVariants(vRows)
				vRows.Close()
				if scanErr == nil {
					products[i].Variants = variants
				}
			}
		}
	}
}

func scanProducts(rows *sql.Rows) ([]Product, error) {
	products := make([]Product, 0)
	for rows.Next() {
		var p Product
		if err := rows.Scan(
			&p.ID, &p.Slug, &p.Name, &p.CategoryID, &p.ProductType,
			&p.Origin, &p.Region, &p.Farm, &p.RoastLevel, &p.Process,
			&p.Altitude, &p.FlavorNotes, &p.BrewMethods, &p.ShortDescription,
			&p.Description, &p.TastingStory, &p.RoasterNotes, &p.Metadata,
			&p.ImageURL, &p.GalleryURLs, &p.BasePriceCents, &p.IsFeatured,
			&p.IsSubscribable, &p.SubscriptionDiscountPct, &p.BagCount, &p.CreatedAt,
		); err != nil {
			return nil, err
		}
		products = append(products, p)
	}
	return products, rows.Err()
}

func scanSingleProduct(row *sql.Row) (Product, error) {
	var p Product
	err := row.Scan(
		&p.ID, &p.Slug, &p.Name, &p.CategoryID, &p.ProductType,
		&p.Origin, &p.Region, &p.Farm, &p.RoastLevel, &p.Process,
		&p.Altitude, &p.FlavorNotes, &p.BrewMethods, &p.ShortDescription,
		&p.Description, &p.TastingStory, &p.RoasterNotes, &p.Metadata,
		&p.ImageURL, &p.GalleryURLs, &p.BasePriceCents, &p.IsFeatured,
		&p.IsSubscribable, &p.SubscriptionDiscountPct, &p.BagCount, &p.CreatedAt,
	)
	return p, err
}

func scanVariants(rows *sql.Rows) ([]Variant, error) {
	variants := make([]Variant, 0)
	for rows.Next() {
		var v Variant
		if err := rows.Scan(
			&v.ID, &v.ProductID, &v.SKU, &v.Label, &v.WeightGrams,
			&v.GrindType, &v.PriceCents, &v.CompareAtPriceCents,
			&v.StockQuantity, &v.IsDefault, &v.CreatedAt,
		); err != nil {
			return nil, err
		}
		variants = append(variants, v)
	}
	return variants, rows.Err()
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{
		"error": message,
	})
}
