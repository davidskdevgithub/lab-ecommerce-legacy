package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/lab-ecommerce-legacy/api/internal/middleware"
	"github.com/lab-ecommerce-legacy/api/internal/pricing"
)

type CartItemView struct {
	ID                        int    `json:"id"`
	ProductID                 int    `json:"product_id"`
	ProductSlug               string `json:"product_slug"`
	ProductName               string `json:"product_name"`
	ProductType               string `json:"product_type"`
	ImageURL                  string `json:"image_url"`
	IsSubscribable            bool   `json:"is_subscribable"`
	SubscriptionDiscountPct   int    `json:"subscription_discount_pct"`
	BagCount                  int    `json:"bag_count"`
	VariantID                 int    `json:"variant_id"`
	VariantLabel              string `json:"variant_label"`
	SKU                       string `json:"sku"`
	UnitPriceCents            int    `json:"unit_price_cents"`
	StockQuantity             int    `json:"stock_quantity"`
	Quantity                  int    `json:"quantity"`
	PurchaseType              string `json:"purchase_type"`
	SubscriptionIntervalWeeks *int   `json:"subscription_interval_weeks,omitempty"`
	LineSubtotalCents         int    `json:"line_subtotal_cents"`
}

type CartResponse struct {
	CartID    int               `json:"cart_id"`
	SessionID string            `json:"session_id"`
	PromoCode string            `json:"promo_code"`
	Synthetic bool              `json:"synthetic"`
	ItemCount int               `json:"item_count"`
	Items     []CartItemView    `json:"items"`
	Pricing   pricing.Breakdown `json:"pricing"`
}

func (h *Handler) GetCart(w http.ResponseWriter, r *http.Request) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header or session_id query param is required")
		return
	}

	shippingMethod := r.URL.Query().Get("shipping_method")
	cartResp, err := h.loadOrCreateCartResponse(r.Context(), sessionID, shippingMethod, middleware.IsSynthetic(r.Context()))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load cart")
		return
	}

	writeJSON(w, http.StatusOK, cartResp)
}

type addCartItemRequest struct {
	ProductID                 int    `json:"product_id"`
	VariantID                 int    `json:"variant_id"`
	Quantity                  int    `json:"quantity"`
	PurchaseType              string `json:"purchase_type"`
	SubscriptionIntervalWeeks *int   `json:"subscription_interval_weeks"`
}

func (h *Handler) AddCartItem(w http.ResponseWriter, r *http.Request) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header is required")
		return
	}

	var req addCartItemRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.Quantity <= 0 {
		req.Quantity = 1
	}
	if req.PurchaseType == "" {
		req.PurchaseType = "one_time"
	}

	if err := validatePurchaseType(req.PurchaseType, req.SubscriptionIntervalWeeks); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	var dbProductID int
	var isSubscribable bool
	var stockQty int
	err := h.DB.QueryRowContext(r.Context(), `
		SELECT p.id, p.is_subscribable, v.stock_quantity
		FROM product_variants v
		JOIN products p ON p.id = v.product_id
		WHERE v.id = $1`,
		req.VariantID,
	).Scan(&dbProductID, &isSubscribable, &stockQty)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "variant not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to verify variant")
		return
	}
	if req.ProductID != 0 && req.ProductID != dbProductID {
		writeError(w, http.StatusBadRequest, "variant does not belong to product")
		return
	}
	if req.PurchaseType == "subscription" && !isSubscribable {
		writeError(w, http.StatusBadRequest, "this product is not eligible for subscription")
		return
	}
	if stockQty < req.Quantity {
		writeError(w, http.StatusConflict, "insufficient stock for requested quantity")
		return
	}

	isSynthetic := middleware.IsSynthetic(r.Context())
	cartID, err := h.ensureCart(r.Context(), sessionID, isSynthetic)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create cart")
		return
	}

	var existingID int
	var existingQty int
	if req.SubscriptionIntervalWeeks == nil {
		err = h.DB.QueryRowContext(r.Context(), `
			SELECT id, quantity FROM cart_items
			WHERE cart_id = $1 AND variant_id = $2 AND purchase_type = $3 AND subscription_interval_weeks IS NULL`,
			cartID, req.VariantID, req.PurchaseType,
		).Scan(&existingID, &existingQty)
	} else {
		err = h.DB.QueryRowContext(r.Context(), `
			SELECT id, quantity FROM cart_items
			WHERE cart_id = $1 AND variant_id = $2 AND purchase_type = $3 AND subscription_interval_weeks = $4`,
			cartID, req.VariantID, req.PurchaseType, *req.SubscriptionIntervalWeeks,
		).Scan(&existingID, &existingQty)
	}

	if errors.Is(err, sql.ErrNoRows) {
		_, err = h.DB.ExecContext(r.Context(), `
			INSERT INTO cart_items (cart_id, product_id, variant_id, quantity, purchase_type, subscription_interval_weeks)
			VALUES ($1, $2, $3, $4, $5, $6)`,
			cartID, dbProductID, req.VariantID, req.Quantity, req.PurchaseType, req.SubscriptionIntervalWeeks,
		)
	} else if err == nil {
		newQty := existingQty + req.Quantity
		if newQty > stockQty {
			writeError(w, http.StatusConflict, "requested total quantity exceeds available stock")
			return
		}
		_, err = h.DB.ExecContext(r.Context(), `UPDATE cart_items SET quantity = $1 WHERE id = $2`, newQty, existingID)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update cart item")
		return
	}

	_, _ = h.DB.ExecContext(r.Context(), `UPDATE carts SET updated_at = NOW(), synthetic = (synthetic OR $1) WHERE id = $2`, isSynthetic, cartID)

	cartResp, err := h.loadOrCreateCartResponse(r.Context(), sessionID, "", isSynthetic)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload cart")
		return
	}
	writeJSON(w, http.StatusOK, cartResp)
}

type updateCartItemRequest struct {
	Quantity                  *int    `json:"quantity"`
	PurchaseType              *string `json:"purchase_type"`
	SubscriptionIntervalWeeks *int    `json:"subscription_interval_weeks"`
}

func (h *Handler) UpdateCartItem(w http.ResponseWriter, r *http.Request) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header is required")
		return
	}
	itemID, err := strconv.Atoi(r.PathValue("itemId"))
	if err != nil || itemID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid item id")
		return
	}

	var req updateCartItemRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	var cartID int
	var curQty int
	var curType string
	var curInterval sql.NullInt32
	var isSubscribable bool
	var stockQty int

	err = h.DB.QueryRowContext(r.Context(), `
		SELECT ci.cart_id, ci.quantity, ci.purchase_type, ci.subscription_interval_weeks, p.is_subscribable, v.stock_quantity
		FROM cart_items ci
		JOIN carts c ON c.id = ci.cart_id
		JOIN products p ON p.id = ci.product_id
		JOIN product_variants v ON v.id = ci.variant_id
		WHERE ci.id = $1 AND c.session_id = $2`,
		itemID, sessionID,
	).Scan(&cartID, &curQty, &curType, &curInterval, &isSubscribable, &stockQty)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "cart item not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load cart item")
		return
	}

	newQty := curQty
	if req.Quantity != nil {
		newQty = *req.Quantity
	}
	if newQty <= 0 {
		_, _ = h.DB.ExecContext(r.Context(), `DELETE FROM cart_items WHERE id = $1`, itemID)
		cartResp, err := h.loadOrCreateCartResponse(r.Context(), sessionID, "", middleware.IsSynthetic(r.Context()))
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to reload cart")
			return
		}
		writeJSON(w, http.StatusOK, cartResp)
		return
	}
	if newQty > stockQty {
		writeError(w, http.StatusConflict, "requested quantity exceeds available stock")
		return
	}

	newType := curType
	if req.PurchaseType != nil {
		newType = *req.PurchaseType
	}
	var newInterval *int
	if curInterval.Valid {
		v := int(curInterval.Int32)
		newInterval = &v
	}
	if req.SubscriptionIntervalWeeks != nil {
		v := *req.SubscriptionIntervalWeeks
		newInterval = &v
	}
	if newType == "one_time" {
		newInterval = nil
	} else if newType == "subscription" && newInterval == nil {
		defaultWeeks := 4
		newInterval = &defaultWeeks
	}

	if err := validatePurchaseType(newType, newInterval); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if newType == "subscription" && !isSubscribable {
		writeError(w, http.StatusBadRequest, "this product is not eligible for subscription")
		return
	}

	if _, err := h.DB.ExecContext(r.Context(), `
		UPDATE cart_items
		SET quantity = $1, purchase_type = $2, subscription_interval_weeks = $3
		WHERE id = $4`,
		newQty, newType, newInterval, itemID,
	); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update cart item")
		return
	}

	_, _ = h.DB.ExecContext(r.Context(), `UPDATE carts SET updated_at = NOW() WHERE id = $1`, cartID)

	cartResp, err := h.loadOrCreateCartResponse(r.Context(), sessionID, "", middleware.IsSynthetic(r.Context()))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload cart")
		return
	}
	writeJSON(w, http.StatusOK, cartResp)
}

func (h *Handler) DeleteCartItem(w http.ResponseWriter, r *http.Request) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header is required")
		return
	}
	itemID, err := strconv.Atoi(r.PathValue("itemId"))
	if err != nil || itemID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid item id")
		return
	}

	_, err = h.DB.ExecContext(r.Context(), `
		DELETE FROM cart_items ci
		USING carts c
		WHERE ci.cart_id = c.id AND ci.id = $1 AND c.session_id = $2`,
		itemID, sessionID,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete cart item")
		return
	}

	cartResp, err := h.loadOrCreateCartResponse(r.Context(), sessionID, "", middleware.IsSynthetic(r.Context()))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload cart")
		return
	}
	writeJSON(w, http.StatusOK, cartResp)
}

const (
	promoCodeInvalid      = "promo_invalid"
	promoCodeExpired      = "promo_expired"
	promoCodeLookupFailed = "promo_lookup_failed"
)

type promoValidationFailure struct {
	Status  int
	Code    string
	Message string
}

func evaluatePromoLookup(promo *pricing.PromoRule, err error) *promoValidationFailure {
	if errors.Is(err, sql.ErrNoRows) {
		return &promoValidationFailure{
			Status:  http.StatusBadRequest,
			Code:    promoCodeInvalid,
			Message: "Invalid promo code. Please check the code and try again.",
		}
	}
	if err != nil {
		return &promoValidationFailure{
			Status:  http.StatusInternalServerError,
			Code:    promoCodeLookupFailed,
			Message: "failed to validate promo code",
		}
	}
	if promo == nil {
		return &promoValidationFailure{
			Status:  http.StatusBadRequest,
			Code:    promoCodeInvalid,
			Message: "Invalid promo code. Please check the code and try again.",
		}
	}
	if !promo.Active {
		return &promoValidationFailure{
			Status:  http.StatusUnprocessableEntity,
			Code:    promoCodeExpired,
			Message: "This promo code has expired and is no longer active.",
		}
	}
	return nil
}

func writeCodedError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": message,
		"code":  code,
	})
}

type applyPromoRequest struct {
	Code string `json:"code"`
}

type promoLookupFunc func(ctx context.Context, code string) (*pricing.PromoRule, error)
type promoPersistFunc func(ctx context.Context, sessionID, code, shippingMethod string, synthetic bool) (CartResponse, error)

func (h *Handler) ApplyCartPromo(w http.ResponseWriter, r *http.Request) {
	handleApplyCartPromo(w, r, h.lookupPromo, h.saveCartPromoAndLoad)
}

func (h *Handler) saveCartPromoAndLoad(ctx context.Context, sessionID, code, shippingMethod string, synthetic bool) (CartResponse, error) {
	cartID, err := h.ensureCart(ctx, sessionID, synthetic)
	if err != nil {
		return CartResponse{}, fmt.Errorf("failed to load cart: %w", err)
	}
	if _, err := h.DB.ExecContext(ctx, `UPDATE carts SET promo_code = $1, updated_at = NOW() WHERE id = $2`, code, cartID); err != nil {
		return CartResponse{}, fmt.Errorf("failed to save promo code: %w", err)
	}
	cartResp, err := h.loadOrCreateCartResponse(ctx, sessionID, shippingMethod, synthetic)
	if err != nil {
		return CartResponse{}, fmt.Errorf("failed to reload cart: %w", err)
	}
	return cartResp, nil
}

func handleApplyCartPromo(w http.ResponseWriter, r *http.Request, lookup promoLookupFunc, persist promoPersistFunc) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header is required")
		return
	}

	var req applyPromoRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	code := strings.ToUpper(strings.TrimSpace(req.Code))
	shippingMethod := strings.TrimSpace(r.URL.Query().Get("shipping_method"))
	isSynthetic := middleware.IsSynthetic(r.Context())

	if code != "" {
		promo, err := lookup(r.Context(), code)
		if fail := evaluatePromoLookup(promo, err); fail != nil {
			writeCodedError(w, fail.Status, fail.Code, fail.Message)
			return
		}
	}

	cartResp, err := persist(r.Context(), sessionID, code, shippingMethod, isSynthetic)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update promo code on cart")
		return
	}
	writeJSON(w, http.StatusOK, cartResp)
}

type checkoutRequest struct {
	CustomerEmail   string          `json:"customer_email"`
	CustomerName    string          `json:"customer_name"`
	ShippingAddress shippingAddress `json:"shipping_address"`
	ShippingMethod  string          `json:"shipping_method"`
	PromoCode       string          `json:"promo_code"`
}

type shippingAddress struct {
	Line1      string `json:"line1"`
	Line2      string `json:"line2,omitempty"`
	City       string `json:"city"`
	State      string `json:"state"`
	PostalCode string `json:"postal_code"`
	Country    string `json:"country"`
}

func (h *Handler) Checkout(w http.ResponseWriter, r *http.Request) {
	sessionID := extractCartSession(r)
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "x-cart-session header is required")
		return
	}

	var req checkoutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	req.CustomerEmail = strings.TrimSpace(req.CustomerEmail)
	req.CustomerName = strings.TrimSpace(req.CustomerName)
	if req.CustomerEmail == "" || !strings.Contains(req.CustomerEmail, "@") {
		writeError(w, http.StatusBadRequest, "valid customer_email is required")
		return
	}
	if req.CustomerName == "" {
		writeError(w, http.StatusBadRequest, "customer_name is required")
		return
	}
	if strings.TrimSpace(req.ShippingAddress.Line1) == "" || strings.TrimSpace(req.ShippingAddress.City) == "" {
		writeError(w, http.StatusBadRequest, "shipping_address line1 and city are required")
		return
	}
	if req.ShippingAddress.Country == "" {
		req.ShippingAddress.Country = "US"
	}
	if req.ShippingMethod == "" {
		req.ShippingMethod = "standard"
	}
	if req.ShippingMethod != "standard" && req.ShippingMethod != "express" {
		writeError(w, http.StatusBadRequest, "shipping_method must be standard or express")
		return
	}

	isSynthetic := middleware.IsSynthetic(r.Context())

	tx, err := h.DB.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start checkout transaction")
		return
	}
	defer tx.Rollback()

	var cartID int
	var cartPromo string
	err = tx.QueryRowContext(r.Context(), `SELECT id, promo_code FROM carts WHERE session_id = $1 FOR UPDATE`, sessionID).Scan(&cartID, &cartPromo)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusBadRequest, "cart is empty")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to lock cart")
		return
	}

	items, err := loadCartItemsTx(r.Context(), tx, cartID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load cart items")
		return
	}
	if len(items) == 0 {
		writeError(w, http.StatusBadRequest, "cart is empty")
		return
	}

	// Validate stock for every line item; decrement only on non-synthetic orders
	// so repeated synthetic traffic runs never exhaust catalog inventory.
	pricingLines := make([]pricing.LineItem, 0, len(items))
	for _, item := range items {
		var stock int
		if err := tx.QueryRowContext(r.Context(), `SELECT stock_quantity FROM product_variants WHERE id = $1 FOR UPDATE`, item.VariantID).Scan(&stock); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to verify stock")
			return
		}
		if stock < item.Quantity {
			writeError(w, http.StatusConflict, fmt.Sprintf("insufficient stock for %s (%s)", item.ProductName, item.VariantLabel))
			return
		}
		if !isSynthetic {
			if _, err := tx.ExecContext(r.Context(), `UPDATE product_variants SET stock_quantity = stock_quantity - $1 WHERE id = $2`, item.Quantity, item.VariantID); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to reserve stock")
				return
			}
		}

		pricingLines = append(pricingLines, pricing.LineItem{
			UnitPriceCents:            item.UnitPriceCents,
			Quantity:                  item.Quantity,
			PurchaseType:              item.PurchaseType,
			SubscriptionIntervalWeeks: item.SubscriptionIntervalWeeks,
			SubscriptionDiscountPct:   item.SubscriptionDiscountPct,
			BagCount:                  item.BagCount,
		})
	}

	promoCode := strings.ToUpper(strings.TrimSpace(req.PromoCode))
	if promoCode == "" {
		promoCode = strings.ToUpper(strings.TrimSpace(cartPromo))
	}

	var promoRule *pricing.PromoRule
	if promoCode != "" {
		promoRule, err = h.lookupPromo(r.Context(), promoCode)
		if fail := evaluatePromoLookup(promoRule, err); fail != nil {
			writeCodedError(w, fail.Status, fail.Code, fail.Message)
			return
		}
	}

	breakdown := pricing.Calculate(pricingLines, req.ShippingMethod, promoRule)
	orderNumber := fmt.Sprintf("RC-%s-%04d", time.Now().UTC().Format("20060102"), 1000+rand.IntN(9000))
	addrJSON, _ := json.Marshal(req.ShippingAddress)

	var orderID int
	var createdAt time.Time
	err = tx.QueryRowContext(r.Context(), `
		INSERT INTO orders (
			order_number, session_id, customer_email, customer_name,
			shipping_address, shipping_method,
			subtotal_cents, subscription_discount_cents, bundle_discount_cents,
			promo_discount_cents, shipping_cents, total_cents,
			promo_code, status, synthetic
		) VALUES (
			$1, $2, $3, $4,
			$5, $6,
			$7, $8, $9,
			$10, $11, $12,
			$13, 'confirmed', $14
		) RETURNING id, created_at`,
		orderNumber, sessionID, req.CustomerEmail, req.CustomerName,
		addrJSON, req.ShippingMethod,
		breakdown.SubtotalCents, breakdown.SubscriptionDiscountCents, breakdown.BundleDiscountCents,
		breakdown.PromoDiscountCents, breakdown.ShippingCents, breakdown.TotalCents,
		breakdown.AppliedPromoCode, isSynthetic,
	).Scan(&orderID, &createdAt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create order")
		return
	}

	for _, item := range items {
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO order_items (
				order_id, product_id, variant_id, product_name, variant_label, sku,
				quantity, purchase_type, subscription_interval_weeks,
				unit_price_cents, line_total_cents
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			orderID, item.ProductID, item.VariantID, item.ProductName, item.VariantLabel, item.SKU,
			item.Quantity, item.PurchaseType, item.SubscriptionIntervalWeeks,
			item.UnitPriceCents, item.LineSubtotalCents,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create order items")
			return
		}
	}

	if _, err := tx.ExecContext(r.Context(), `DELETE FROM cart_items WHERE cart_id = $1`, cartID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to clear cart")
		return
	}
	if _, err := tx.ExecContext(r.Context(), `UPDATE carts SET promo_code = '', updated_at = NOW(), synthetic = (synthetic OR $1) WHERE id = $2`, isSynthetic, cartID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reset cart")
		return
	}

	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit checkout")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"order": map[string]any{
			"id":               orderID,
			"order_number":     orderNumber,
			"status":           "confirmed",
			"synthetic":        isSynthetic,
			"customer_email":   req.CustomerEmail,
			"customer_name":    req.CustomerName,
			"shipping_method":  req.ShippingMethod,
			"shipping_address": req.ShippingAddress,
			"items":            items,
			"pricing":          breakdown,
			"created_at":       createdAt,
		},
	})
}

func (h *Handler) ensureCart(ctx context.Context, sessionID string, synthetic bool) (int, error) {
	var cartID int
	err := h.DB.QueryRowContext(ctx, `
		INSERT INTO carts (session_id, synthetic)
		VALUES ($1, $2)
		ON CONFLICT (session_id) DO UPDATE SET updated_at = NOW()
		RETURNING id`,
		sessionID, synthetic,
	).Scan(&cartID)
	return cartID, err
}

func (h *Handler) loadOrCreateCartResponse(ctx context.Context, sessionID, shippingMethod string, synthetic bool) (CartResponse, error) {
	cartID, err := h.ensureCart(ctx, sessionID, synthetic)
	if err != nil {
		return CartResponse{}, err
	}

	var promoCode string
	var isSynth bool
	if err := h.DB.QueryRowContext(ctx, `SELECT promo_code, synthetic FROM carts WHERE id = $1`, cartID).Scan(&promoCode, &isSynth); err != nil {
		return CartResponse{}, err
	}

	items, err := loadCartItems(ctx, h.DB, cartID)
	if err != nil {
		return CartResponse{}, err
	}

	pricingLines := make([]pricing.LineItem, 0, len(items))
	totalQty := 0
	for _, it := range items {
		totalQty += it.Quantity
		pricingLines = append(pricingLines, pricing.LineItem{
			UnitPriceCents:            it.UnitPriceCents,
			Quantity:                  it.Quantity,
			PurchaseType:              it.PurchaseType,
			SubscriptionIntervalWeeks: it.SubscriptionIntervalWeeks,
			SubscriptionDiscountPct:   it.SubscriptionDiscountPct,
			BagCount:                  it.BagCount,
		})
	}

	var promoRule *pricing.PromoRule
	if promoCode != "" {
		promoRule, _ = h.lookupPromo(ctx, promoCode)
	}

	return CartResponse{
		CartID:    cartID,
		SessionID: sessionID,
		PromoCode: promoCode,
		Synthetic: isSynth,
		ItemCount: totalQty,
		Items:     items,
		Pricing:   pricing.Calculate(pricingLines, shippingMethod, promoRule),
	}, nil
}

func (h *Handler) lookupPromo(ctx context.Context, code string) (*pricing.PromoRule, error) {
	var p pricing.PromoRule
	err := h.DB.QueryRowContext(ctx, `
		SELECT code, discount_type, discount_value, min_subtotal_cents, active
		FROM promo_codes
		WHERE code = $1`,
		strings.ToUpper(strings.TrimSpace(code)),
	).Scan(&p.Code, &p.DiscountType, &p.DiscountValue, &p.MinSubtotalCents, &p.Active)
	if err != nil {
		return nil, err
	}
	return &p, nil
}

type queryRower interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func loadCartItems(ctx context.Context, db *sql.DB, cartID int) ([]CartItemView, error) {
	return queryCartItems(ctx, db, cartID)
}

func loadCartItemsTx(ctx context.Context, tx *sql.Tx, cartID int) ([]CartItemView, error) {
	return queryCartItems(ctx, tx, cartID)
}

func queryCartItems(ctx context.Context, q queryRower, cartID int) ([]CartItemView, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT
			ci.id, ci.product_id, p.slug, p.name, p.product_type, p.image_url,
			p.is_subscribable, p.subscription_discount_pct, p.bag_count,
			ci.variant_id, v.label, v.sku, v.price_cents, v.stock_quantity,
			ci.quantity, ci.purchase_type, ci.subscription_interval_weeks
		FROM cart_items ci
		JOIN products p ON p.id = ci.product_id
		JOIN product_variants v ON v.id = ci.variant_id
		WHERE ci.cart_id = $1
		ORDER BY ci.id ASC`,
		cartID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]CartItemView, 0)
	for rows.Next() {
		var it CartItemView
		var interval sql.NullInt32
		if err := rows.Scan(
			&it.ID, &it.ProductID, &it.ProductSlug, &it.ProductName, &it.ProductType, &it.ImageURL,
			&it.IsSubscribable, &it.SubscriptionDiscountPct, &it.BagCount,
			&it.VariantID, &it.VariantLabel, &it.SKU, &it.UnitPriceCents, &it.StockQuantity,
			&it.Quantity, &it.PurchaseType, &interval,
		); err != nil {
			return nil, err
		}
		if interval.Valid {
			v := int(interval.Int32)
			it.SubscriptionIntervalWeeks = &v
		}
		it.LineSubtotalCents = it.UnitPriceCents * it.Quantity
		items = append(items, it)
	}
	return items, rows.Err()
}

func extractCartSession(r *http.Request) string {
	if s := strings.TrimSpace(r.Header.Get("x-cart-session")); s != "" {
		return s
	}
	return strings.TrimSpace(r.URL.Query().Get("session_id"))
}

func validatePurchaseType(purchaseType string, intervalWeeks *int) error {
	switch purchaseType {
	case "one_time":
		return nil
	case "subscription":
		if intervalWeeks == nil {
			return errors.New("subscription_interval_weeks (2, 4, or 6) is required for subscriptions")
		}
		switch *intervalWeeks {
		case 2, 4, 6:
			return nil
		default:
			return errors.New("subscription_interval_weeks must be 2, 4, or 6")
		}
	default:
		return errors.New("purchase_type must be one_time or subscription")
	}
}
