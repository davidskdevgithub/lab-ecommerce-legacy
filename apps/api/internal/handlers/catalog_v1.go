package handlers

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	defaultPageLimit = 24
	maxPageLimit     = 100

	productCardSelectColumns = `p.id, p.slug, p.name, p.category_id, p.product_type,
		p.origin, p.roast_level, p.flavor_notes, p.short_description,
		p.image_url, p.base_price_cents, p.is_featured,
		p.is_subscribable, p.subscription_discount_pct, p.bag_count`

	reviewLateralJoin = `LEFT JOIN LATERAL (
		SELECT COUNT(*) AS review_count,
			COALESCE(AVG(rating), 0)::double precision AS rating_avg
		FROM reviews rev
		WHERE rev.product_id = p.id
	) r ON TRUE`

	variantSummaryLateralJoin = `LEFT JOIN LATERAL (
		SELECT COUNT(*)::int AS variant_count,
			COALESCE(MIN(pv.price_cents), p.base_price_cents)::int AS min_price_cents,
			COALESCE(
				json_agg(DISTINCT pv.grind_type ORDER BY pv.grind_type)
					FILTER (WHERE pv.grind_type IS NOT NULL AND pv.grind_type <> '' AND pv.grind_type <> 'none'),
				'[]'::json
			) AS available_grinds
		FROM product_variants pv
		WHERE pv.product_id = p.id
	) vs ON TRUE`

	productCardBaseQuery = `SELECT ` + productCardSelectColumns + `,
		c.slug, c.name,
		COALESCE(r.review_count, 0),
		COALESCE(r.rating_avg, 0),
		COALESCE(vs.variant_count, 0),
		COALESCE(vs.min_price_cents, p.base_price_cents),
		COALESCE(vs.available_grinds, '[]'::json)
	FROM products p
	JOIN categories c ON c.id = p.category_id
	` + reviewLateralJoin + `
	` + variantSummaryLateralJoin
)

// PublicCategory omits internal_notes for opt-in ?view=public requests (ADR 0004 §3).
type PublicCategory struct {
	ID           int       `json:"id"`
	Slug         string    `json:"slug"`
	Name         string    `json:"name"`
	Description  string    `json:"description"`
	HeroImage    string    `json:"hero_image"`
	DisplayOrder int       `json:"display_order"`
	ProductCount int       `json:"product_count,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// ProductCard is the slim opt-in ?view=card projection for catalog grids and recommendations.
type ProductCard struct {
	ID                      int             `json:"id"`
	Slug                    string          `json:"slug"`
	Name                    string          `json:"name"`
	CategoryID              int             `json:"category_id"`
	CategorySlug            string          `json:"category_slug,omitempty"`
	CategoryName            string          `json:"category_name,omitempty"`
	ProductType             string          `json:"product_type"`
	Origin                  string          `json:"origin"`
	RoastLevel              string          `json:"roast_level"`
	FlavorNotes             json.RawMessage `json:"flavor_notes"`
	ShortDescription        string          `json:"short_description"`
	ImageURL                string          `json:"image_url"`
	BasePriceCents          int             `json:"base_price_cents"`
	IsFeatured              bool            `json:"is_featured"`
	IsSubscribable          bool            `json:"is_subscribable"`
	SubscriptionDiscountPct int             `json:"subscription_discount_pct"`
	BagCount                int             `json:"bag_count"`
	RatingAvg               float64         `json:"rating_avg,omitempty"`
	ReviewCount             int             `json:"review_count,omitempty"`
	DefaultVariant          *Variant        `json:"default_variant,omitempty"`
	VariantCount            int             `json:"variant_count"`
	MinPriceCents           int             `json:"min_price_cents"`
	AvailableGrinds         []string        `json:"available_grinds"`
}

type listProductsParams struct {
	categorySlug string
	featuredOnly bool
	view         string
	paginated    bool
	limit        int
	afterID      int
}

type productIncludeSet struct {
	variants        bool
	inventory       bool
	reviews         bool
	recommendations bool
}

func encodeProductCursor(id int) string {
	return base64.RawURLEncoding.EncodeToString([]byte("id:" + strconv.Itoa(id)))
}

func decodeProductCursor(raw string) (int, error) {
	if raw == "" {
		return 0, errors.New("empty cursor")
	}
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return 0, err
	}
	s := string(decoded)
	if !strings.HasPrefix(s, "id:") {
		return 0, errors.New("invalid cursor prefix")
	}
	numStr := s[len("id:"):]
	id, err := strconv.Atoi(numStr)
	if err != nil || id <= 0 || strconv.Itoa(id) != numStr {
		return 0, errors.New("invalid cursor id")
	}
	return id, nil
}

func parseStrictQuery(r *http.Request) (url.Values, error) {
	return url.ParseQuery(r.URL.RawQuery)
}

func parseProductViewParam(q url.Values) (string, bool) {
	if !q.Has("view") {
		return "", true
	}
	view := strings.TrimSpace(q.Get("view"))
	if view == "" || view == "card" {
		return view, true
	}
	return "", false
}

func parseCategoryViewParam(q url.Values) (string, bool) {
	if !q.Has("view") {
		return "", true
	}
	view := strings.TrimSpace(q.Get("view"))
	if view == "" || view == "public" {
		return view, true
	}
	return "", false
}

func parseIncludeParam(rawValues []string) (productIncludeSet, bool) {
	var set productIncludeSet
	if len(rawValues) == 0 {
		return set, false
	}

	foundAny := false
	for _, raw := range rawValues {
		parts := strings.Split(raw, ",")
		for _, part := range parts {
			tok := strings.ToLower(strings.TrimSpace(part))
			if tok == "" {
				return productIncludeSet{}, false
			}
			switch tok {
			case "variants":
				set.variants = true
			case "inventory":
				set.inventory = true
			case "reviews":
				set.reviews = true
			case "recommendations":
				set.recommendations = true
			default:
				return productIncludeSet{}, false
			}
			foundAny = true
		}
	}
	return set, foundAny
}

func parseListProductsParams(q url.Values) (listProductsParams, string) {
	p := listProductsParams{
		categorySlug: strings.TrimSpace(q.Get("category")),
		featuredOnly: q.Get("featured") == "true",
	}

	view, ok := parseProductViewParam(q)
	if !ok {
		return listProductsParams{}, "invalid_view"
	}
	p.view = view

	hasLimit := q.Has("limit")
	hasCursor := q.Has("cursor")
	p.paginated = hasLimit || hasCursor

	if hasLimit {
		rawLimit := strings.TrimSpace(q.Get("limit"))
		limit, err := strconv.Atoi(rawLimit)
		if err != nil || limit <= 0 {
			return listProductsParams{}, "invalid_limit"
		}
		if limit > maxPageLimit {
			limit = maxPageLimit
		}
		p.limit = limit
	} else if p.paginated {
		p.limit = defaultPageLimit
	}

	if hasCursor {
		afterID, err := decodeProductCursor(strings.TrimSpace(q.Get("cursor")))
		if err != nil {
			return listProductsParams{}, "invalid_cursor"
		}
		p.afterID = afterID
	}

	return p, ""
}

func productFilterClause(categorySlug string, featuredOnly bool) (string, []any) {
	switch {
	case categorySlug != "":
		return "WHERE c.slug = $1", []any{categorySlug}
	case featuredOnly:
		return "WHERE p.is_featured = TRUE", nil
	default:
		return "", nil
	}
}

func (h *Handler) countFilteredProducts(ctx context.Context, categorySlug string, featuredOnly bool) (int, error) {
	whereClause, args := productFilterClause(categorySlug, featuredOnly)
	var total int
	err := h.DB.QueryRowContext(
		ctx,
		`SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id `+whereClause,
		args...,
	).Scan(&total)
	return total, err
}

func (h *Handler) listCategoriesPublic(w http.ResponseWriter, r *http.Request) {
	rows, err := h.DB.QueryContext(r.Context(), `
		SELECT c.id, c.slug, c.name, c.description, c.hero_image,
		       c.display_order, c.created_at,
		       COUNT(p.id) AS product_count
		FROM categories c
		LEFT JOIN products p ON p.category_id = c.id
		GROUP BY c.id
		ORDER BY c.display_order ASC`,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load categories")
		return
	}
	defer rows.Close()

	categories := make([]PublicCategory, 0)
	for rows.Next() {
		var c PublicCategory
		if err := rows.Scan(
			&c.ID, &c.Slug, &c.Name, &c.Description, &c.HeroImage,
			&c.DisplayOrder, &c.CreatedAt, &c.ProductCount,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan category")
			return
		}
		categories = append(categories, c)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to iterate categories")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"categories": categories})
}

func (h *Handler) listProductsCards(w http.ResponseWriter, r *http.Request, params listProductsParams) {
	ctx := r.Context()

	if !params.paginated {
		whereClause, args := productFilterClause(params.categorySlug, params.featuredOnly)
		query := productCardBaseQuery + " " + whereClause + " ORDER BY p.id ASC"
		rows, err := h.DB.QueryContext(ctx, query, args...)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load products")
			return
		}
		defer rows.Close()

		cards, err := scanProductCards(rows)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan products")
			return
		}
		if err := h.attachDefaultVariantsBatch(ctx, cards); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load default variants")
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"products": cards,
			"total":    len(cards),
		})
		return
	}

	whereClause, filterArgs := productFilterClause(params.categorySlug, params.featuredOnly)
	afterIdx := len(filterArgs) + 1
	limitIdx := len(filterArgs) + 2
	queryArgs := append(append([]any(nil), filterArgs...), params.afterID, params.limit+1)

	query := fmt.Sprintf(`WITH matched AS (
		SELECT p.id
		FROM products p
		JOIN categories c ON c.id = p.category_id
		%s
	),
	matched_count AS (
		SELECT COUNT(*) AS total_count FROM matched
	)
	SELECT %s,
		c.slug, c.name,
		COALESCE(r.review_count, 0),
		COALESCE(r.rating_avg, 0),
		COALESCE(vs.variant_count, 0),
		COALESCE(vs.min_price_cents, p.base_price_cents),
		COALESCE(vs.available_grinds, '[]'::json),
		mc.total_count
	FROM matched m
	CROSS JOIN matched_count mc
	JOIN products p ON p.id = m.id
	JOIN categories c ON c.id = p.category_id
	%s
	%s
	WHERE p.id > $%d
	ORDER BY p.id ASC
	LIMIT $%d`,
		whereClause,
		productCardSelectColumns,
		reviewLateralJoin,
		variantSummaryLateralJoin,
		afterIdx,
		limitIdx,
	)

	rows, err := h.DB.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load products")
		return
	}
	defer rows.Close()

	cards, totalCount, err := scanProductCardsWithTotal(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan products")
		return
	}

	if len(cards) == 0 && params.afterID > 0 {
		totalCount, err = h.countFilteredProducts(ctx, params.categorySlug, params.featuredOnly)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to count products")
			return
		}
	}

	hasMore := len(cards) > params.limit
	if hasMore {
		cards = cards[:params.limit]
	}

	if err := h.attachDefaultVariantsBatch(ctx, cards); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load default variants")
		return
	}

	resp := map[string]any{
		"products": cards,
		"total":    totalCount,
		"has_more": hasMore,
	}
	if hasMore && len(cards) > 0 {
		resp["next_cursor"] = encodeProductCursor(cards[len(cards)-1].ID)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) listProductsPaginatedFull(w http.ResponseWriter, r *http.Request, params listProductsParams) {
	ctx := r.Context()

	whereClause, filterArgs := productFilterClause(params.categorySlug, params.featuredOnly)
	afterIdx := len(filterArgs) + 1
	limitIdx := len(filterArgs) + 2
	queryArgs := append(append([]any(nil), filterArgs...), params.afterID, params.limit+1)

	query := fmt.Sprintf(`WITH matched AS (
		SELECT p.id
		FROM products p
		JOIN categories c ON c.id = p.category_id
		%s
	),
	matched_count AS (
		SELECT COUNT(*) AS total_count FROM matched
	)
	SELECT %s,
		c.slug, c.name,
		COALESCE(r.review_count, 0),
		COALESCE(r.rating_avg, 0),
		mc.total_count
	FROM matched m
	CROSS JOIN matched_count mc
	JOIN products p ON p.id = m.id
	JOIN categories c ON c.id = p.category_id
	%s
	WHERE p.id > $%d
	ORDER BY p.id ASC
	LIMIT $%d`,
		whereClause,
		productSelectColumns,
		reviewLateralJoin,
		afterIdx,
		limitIdx,
	)

	rows, err := h.DB.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load products")
		return
	}
	defer rows.Close()

	products, totalCount, err := scanProductsWithMetaAndTotal(rows)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to scan products")
		return
	}

	if len(products) == 0 && params.afterID > 0 {
		totalCount, err = h.countFilteredProducts(ctx, params.categorySlug, params.featuredOnly)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to count products")
			return
		}
	}

	hasMore := len(products) > params.limit
	if hasMore {
		products = products[:params.limit]
	}

	if err := h.attachVariantsBatch(ctx, products); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load product variants")
		return
	}

	resp := map[string]any{
		"products": products,
		"total":    totalCount,
		"has_more": hasMore,
	}
	if hasMore && len(products) > 0 {
		resp["next_cursor"] = encodeProductCursor(products[len(products)-1].ID)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) getProductRecommendationsCards(w http.ResponseWriter, r *http.Request, productID int) {
	ctx := r.Context()

	var categoryID int
	if err := h.DB.QueryRowContext(ctx, `SELECT category_id FROM products WHERE id = $1`, productID).Scan(&categoryID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "product not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to lookup product")
		return
	}

	cards, err := h.fetchRecommendationCards(ctx, productID, categoryID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load recommendations")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"product_id":      productID,
		"recommendations": cards,
	})
}

func (h *Handler) getProductBySlugWithInclude(w http.ResponseWriter, r *http.Request, slug string, includes productIncludeSet, view string) {
	ctx := r.Context()

	row := h.DB.QueryRowContext(
		ctx,
		`SELECT `+productSelectColumns+`, c.slug, c.name
		 FROM products p
		 JOIN categories c ON c.id = p.category_id
		 WHERE p.slug = $1`,
		slug,
	)

	var p Product
	err := row.Scan(
		&p.ID, &p.Slug, &p.Name, &p.CategoryID, &p.ProductType,
		&p.Origin, &p.Region, &p.Farm, &p.RoastLevel, &p.Process,
		&p.Altitude, &p.FlavorNotes, &p.BrewMethods, &p.ShortDescription,
		&p.Description, &p.TastingStory, &p.RoasterNotes, &p.Metadata,
		&p.ImageURL, &p.GalleryURLs, &p.BasePriceCents, &p.IsFeatured,
		&p.IsSubscribable, &p.SubscriptionDiscountPct, &p.BagCount, &p.CreatedAt,
		&p.CategorySlug, &p.CategoryName,
	)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "product not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load product")
		return
	}

	if includes.variants {
		vRows, err := h.DB.QueryContext(
			ctx,
			`SELECT `+variantSelectColumns+` FROM product_variants WHERE product_id = $1 ORDER BY id ASC`,
			p.ID,
		)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load variants")
			return
		}
		variants, scanErr := scanVariants(vRows)
		vRows.Close()
		if scanErr != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan variants")
			return
		}
		p.Variants = variants
	}

	resp := map[string]any{
		"product": p,
	}
	if includes.variants {
		if p.Variants == nil {
			p.Variants = make([]Variant, 0)
		}
		resp["product"] = struct {
			Product
			Variants []Variant `json:"variants"`
		}{
			Product:  p,
			Variants: p.Variants,
		}
	}

	if includes.inventory {
		inventory, err := h.fetchProductInventory(ctx, p.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load inventory")
			return
		}
		resp["inventory"] = map[string]any{
			"product_id": p.ID,
			"inventory":  inventory,
			"checked_at": time.Now().UTC().Format(time.RFC3339),
		}
	}

	if includes.reviews {
		reviews, avg, err := h.fetchProductReviews(ctx, p.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load reviews")
			return
		}
		resp["reviews"] = map[string]any{
			"product_id":   p.ID,
			"review_count": len(reviews),
			"rating_avg":   avg,
			"reviews":      reviews,
		}
	}

	if includes.recommendations {
		if view == "card" {
			cards, err := h.fetchRecommendationCards(ctx, p.ID, p.CategoryID)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to load recommendations")
				return
			}
			resp["recommendations"] = cards
		} else {
			recs, err := h.fetchRecommendationProducts(ctx, p.ID, p.CategoryID)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to load recommendations")
				return
			}
			resp["recommendations"] = recs
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) fetchProductInventory(ctx context.Context, productID int) ([]map[string]any, error) {
	rows, err := h.DB.QueryContext(
		ctx,
		`SELECT id, sku, stock_quantity FROM product_variants WHERE product_id = $1 ORDER BY id ASC`,
		productID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	inventory := make([]map[string]any, 0)
	for rows.Next() {
		var id, qty int
		var sku string
		if err := rows.Scan(&id, &sku, &qty); err != nil {
			return nil, err
		}
		inventory = append(inventory, map[string]any{
			"variant_id":     id,
			"sku":            sku,
			"stock_quantity": qty,
			"status":         inventoryStatus(qty),
		})
	}
	return inventory, rows.Err()
}

func (h *Handler) fetchProductReviews(ctx context.Context, productID int) ([]Review, float64, error) {
	rows, err := h.DB.QueryContext(
		ctx,
		`SELECT id, product_id, author_name, author_city, rating, title, body, brew_method_used, verified_purchase, created_at
		 FROM reviews
		 WHERE product_id = $1
		 ORDER BY created_at DESC, id DESC`,
		productID,
	)
	if err != nil {
		return nil, 0, err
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
			return nil, 0, err
		}
		ratingSum += rev.Rating
		reviews = append(reviews, rev)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	avg := 0.0
	if len(reviews) > 0 {
		avg = roundRatingAvg(float64(ratingSum) / float64(len(reviews)))
	}
	return reviews, avg, nil
}

func (h *Handler) fetchRecommendationCards(ctx context.Context, productID, categoryID int) ([]ProductCard, error) {
	rows, err := h.DB.QueryContext(
		ctx,
		productCardBaseQuery+`
		WHERE p.id != $1
		ORDER BY (p.category_id = $2) DESC, p.is_featured DESC, p.id ASC
		LIMIT 4`,
		productID, categoryID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	cards, err := scanProductCards(rows)
	if err != nil {
		return nil, err
	}
	if err := h.attachDefaultVariantsBatch(ctx, cards); err != nil {
		return nil, err
	}
	return cards, nil
}

func (h *Handler) fetchRecommendationProducts(ctx context.Context, productID, categoryID int) ([]Product, error) {
	rows, err := h.DB.QueryContext(
		ctx,
		productWithMetaBaseQuery+`
		WHERE p.id != $1
		ORDER BY (p.category_id = $2) DESC, p.is_featured DESC, p.id ASC
		LIMIT 4`,
		productID, categoryID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	recs, err := scanProductsWithMeta(rows)
	if err != nil {
		return nil, err
	}
	if err := h.attachVariantsBatch(ctx, recs); err != nil {
		return nil, err
	}
	return recs, nil
}

func decodeGrindsJSON(raw []byte) ([]string, error) {
	grinds := make([]string, 0)
	if len(raw) == 0 {
		return grinds, nil
	}
	if err := json.Unmarshal(raw, &grinds); err != nil {
		return nil, err
	}
	if grinds == nil {
		grinds = make([]string, 0)
	}
	return grinds, nil
}

func scanProductCards(rows *sql.Rows) ([]ProductCard, error) {
	cards := make([]ProductCard, 0)
	for rows.Next() {
		var c ProductCard
		var ratingAvg float64
		var grindsRaw []byte
		if err := rows.Scan(
			&c.ID, &c.Slug, &c.Name, &c.CategoryID, &c.ProductType,
			&c.Origin, &c.RoastLevel, &c.FlavorNotes, &c.ShortDescription,
			&c.ImageURL, &c.BasePriceCents, &c.IsFeatured,
			&c.IsSubscribable, &c.SubscriptionDiscountPct, &c.BagCount,
			&c.CategorySlug, &c.CategoryName,
			&c.ReviewCount, &ratingAvg,
			&c.VariantCount, &c.MinPriceCents, &grindsRaw,
		); err != nil {
			return nil, err
		}
		grinds, err := decodeGrindsJSON(grindsRaw)
		if err != nil {
			return nil, err
		}
		c.RatingAvg = roundRatingAvg(ratingAvg)
		c.AvailableGrinds = grinds
		cards = append(cards, c)
	}
	return cards, rows.Err()
}

func scanProductCardsWithTotal(rows *sql.Rows) ([]ProductCard, int, error) {
	cards := make([]ProductCard, 0)
	total := 0
	for rows.Next() {
		var c ProductCard
		var ratingAvg float64
		var grindsRaw []byte
		var rowTotal int
		if err := rows.Scan(
			&c.ID, &c.Slug, &c.Name, &c.CategoryID, &c.ProductType,
			&c.Origin, &c.RoastLevel, &c.FlavorNotes, &c.ShortDescription,
			&c.ImageURL, &c.BasePriceCents, &c.IsFeatured,
			&c.IsSubscribable, &c.SubscriptionDiscountPct, &c.BagCount,
			&c.CategorySlug, &c.CategoryName,
			&c.ReviewCount, &ratingAvg,
			&c.VariantCount, &c.MinPriceCents, &grindsRaw,
			&rowTotal,
		); err != nil {
			return nil, 0, err
		}
		grinds, err := decodeGrindsJSON(grindsRaw)
		if err != nil {
			return nil, 0, err
		}
		c.RatingAvg = roundRatingAvg(ratingAvg)
		c.AvailableGrinds = grinds
		total = rowTotal
		cards = append(cards, c)
	}
	return cards, total, rows.Err()
}

func scanProductsWithMetaAndTotal(rows *sql.Rows) ([]Product, int, error) {
	products := make([]Product, 0)
	total := 0
	for rows.Next() {
		var p Product
		var ratingAvg float64
		var rowTotal int
		if err := rows.Scan(
			&p.ID, &p.Slug, &p.Name, &p.CategoryID, &p.ProductType,
			&p.Origin, &p.Region, &p.Farm, &p.RoastLevel, &p.Process,
			&p.Altitude, &p.FlavorNotes, &p.BrewMethods, &p.ShortDescription,
			&p.Description, &p.TastingStory, &p.RoasterNotes, &p.Metadata,
			&p.ImageURL, &p.GalleryURLs, &p.BasePriceCents, &p.IsFeatured,
			&p.IsSubscribable, &p.SubscriptionDiscountPct, &p.BagCount, &p.CreatedAt,
			&p.CategorySlug, &p.CategoryName,
			&p.ReviewCount, &ratingAvg,
			&rowTotal,
		); err != nil {
			return nil, 0, err
		}
		p.RatingAvg = roundRatingAvg(ratingAvg)
		total = rowTotal
		products = append(products, p)
	}
	return products, total, rows.Err()
}

func (h *Handler) attachDefaultVariantsBatch(ctx context.Context, cards []ProductCard) error {
	if len(cards) == 0 {
		return nil
	}

	productIDs := make([]int32, len(cards))
	for i := range cards {
		productIDs[i] = int32(cards[i].ID)
	}

	rows, err := h.DB.QueryContext(
		ctx,
		`SELECT DISTINCT ON (product_id) `+variantSelectColumns+`
		 FROM product_variants
		 WHERE product_id = ANY($1::int[])
		 ORDER BY product_id ASC, is_default DESC, id ASC`,
		productIDs,
	)
	if err != nil {
		return err
	}
	defer rows.Close()

	variants, err := scanVariants(rows)
	if err != nil {
		return err
	}

	byProduct := make(map[int]Variant, len(variants))
	for _, v := range variants {
		byProduct[v.ProductID] = v
	}
	for i := range cards {
		if v, ok := byProduct[cards[i].ID]; ok {
			vCopy := v
			cards[i].DefaultVariant = &vCopy
		}
	}
	return nil
}
