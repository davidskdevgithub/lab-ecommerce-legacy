package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lab-ecommerce-legacy/api/internal/pricing"
)

func intPtr(v int) *int { return &v }

func TestValidatePurchaseType(t *testing.T) {
	tests := []struct {
		name         string
		purchaseType string
		interval     *int
		wantErr      bool
	}{
		{name: "one_time without interval", purchaseType: "one_time", interval: nil, wantErr: false},
		{name: "subscription 2 weeks", purchaseType: "subscription", interval: intPtr(2), wantErr: false},
		{name: "subscription 4 weeks", purchaseType: "subscription", interval: intPtr(4), wantErr: false},
		{name: "subscription 6 weeks", purchaseType: "subscription", interval: intPtr(6), wantErr: false},
		{name: "subscription missing interval", purchaseType: "subscription", interval: nil, wantErr: true},
		{name: "subscription unsupported interval", purchaseType: "subscription", interval: intPtr(3), wantErr: true},
		{name: "unknown purchase type", purchaseType: "gift", interval: nil, wantErr: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validatePurchaseType(tc.purchaseType, tc.interval)
			if (err != nil) != tc.wantErr {
				t.Fatalf("validatePurchaseType(%q, %v) err = %v, wantErr = %v", tc.purchaseType, tc.interval, err, tc.wantErr)
			}
		})
	}
}

func TestExtractCartSession(t *testing.T) {
	t.Run("prefers trimmed x-cart-session header over query param", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/cart?session_id=query-sess", nil)
		req.Header.Set("x-cart-session", "  header-sess  ")
		if got := extractCartSession(req); got != "header-sess" {
			t.Fatalf("got %q, want %q", got, "header-sess")
		}
	})

	t.Run("falls back to trimmed session_id query param", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/cart?session_id=%20query-sess%20", nil)
		if got := extractCartSession(req); got != "query-sess" {
			t.Fatalf("got %q, want %q", got, "query-sess")
		}
	})

	t.Run("returns empty string when neither header nor query is present", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/cart", nil)
		if got := extractCartSession(req); got != "" {
			t.Fatalf("got %q, want empty string", got)
		}
	})
}

func TestEvaluatePromoLookup(t *testing.T) {
	tests := []struct {
		name       string
		promo      *pricing.PromoRule
		err        error
		wantNil    bool
		wantStatus int
		wantCode   string
	}{
		{
			name:    "active FIRST10 succeeds",
			promo:   &pricing.PromoRule{Code: "FIRST10", DiscountType: "percent", DiscountValue: 10, Active: true},
			wantNil: true,
		},
		{
			name:    "active ROAST15 succeeds",
			promo:   &pricing.PromoRule{Code: "ROAST15", DiscountType: "percent", DiscountValue: 15, MinSubtotalCents: 4000, Active: true},
			wantNil: true,
		},
		{
			name:    "active FREESHIP succeeds",
			promo:   &pricing.PromoRule{Code: "FREESHIP", DiscountType: "free_shipping", Active: true},
			wantNil: true,
		},
		{
			name:       "inactive VIPLEGACY returns 422 promo_expired (never 500)",
			promo:      &pricing.PromoRule{Code: "VIPLEGACY", DiscountType: "percent", DiscountValue: 20, Active: false},
			wantStatus: http.StatusUnprocessableEntity,
			wantCode:   promoCodeExpired,
		},
		{
			name:       "unknown code (sql.ErrNoRows) returns 400 promo_invalid",
			err:        sql.ErrNoRows,
			wantStatus: http.StatusBadRequest,
			wantCode:   promoCodeInvalid,
		},
		{
			name:       "nil promo without error returns 400 promo_invalid",
			promo:      nil,
			wantStatus: http.StatusBadRequest,
			wantCode:   promoCodeInvalid,
		},
		{
			name:       "unexpected DB error returns 500 promo_lookup_failed",
			err:        errors.New("connection reset"),
			wantStatus: http.StatusInternalServerError,
			wantCode:   promoCodeLookupFailed,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := evaluatePromoLookup(tc.promo, tc.err)
			if tc.wantNil {
				if got != nil {
					t.Fatalf("expected nil failure, got %+v", got)
				}
				return
			}
			if got == nil {
				t.Fatalf("expected failure status=%d code=%q, got nil", tc.wantStatus, tc.wantCode)
			}
			if got.Status != tc.wantStatus || got.Code != tc.wantCode {
				t.Fatalf("got status=%d code=%q, want status=%d code=%q", got.Status, got.Code, tc.wantStatus, tc.wantCode)
			}
			if got.Message == "" {
				t.Fatalf("expected non-empty error message")
			}
		})
	}
}

func TestHandleApplyCartPromo(t *testing.T) {
	seededPromos := map[string]*pricing.PromoRule{
		"FIRST10":   {Code: "FIRST10", DiscountType: "percent", DiscountValue: 10, Active: true},
		"ROAST15":   {Code: "ROAST15", DiscountType: "percent", DiscountValue: 15, MinSubtotalCents: 4000, Active: true},
		"FREESHIP":  {Code: "FREESHIP", DiscountType: "free_shipping", Active: true},
		"VIPLEGACY": {Code: "VIPLEGACY", DiscountType: "percent", DiscountValue: 20, Active: false},
	}

	stubLookup := func(_ context.Context, code string) (*pricing.PromoRule, error) {
		p, ok := seededPromos[code]
		if !ok {
			return nil, sql.ErrNoRows
		}
		return p, nil
	}

	t.Run("VIPLEGACY returns 422 promo_expired instead of 500", func(t *testing.T) {
		persistCalled := false
		req := httptest.NewRequest(http.MethodPost, "/api/cart/promo", strings.NewReader(`{"code":" viplegacy "}`))
		req.Header.Set("x-cart-session", "sess-test-1")
		rec := httptest.NewRecorder()

		handleApplyCartPromo(rec, req, stubLookup, func(context.Context, string, string, string, bool) (CartResponse, error) {
			persistCalled = true
			return CartResponse{}, nil
		})

		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want %d (body: %s)", rec.Code, http.StatusUnprocessableEntity, rec.Body.String())
		}
		if persistCalled {
			t.Fatalf("persist should not be called for expired promo")
		}
		var payload map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("invalid JSON response: %v", err)
		}
		if payload["code"] != promoCodeExpired {
			t.Fatalf("code = %q, want %q", payload["code"], promoCodeExpired)
		}
		if payload["error"] == "" {
			t.Fatalf("expected non-empty user-facing error message")
		}
	})

	t.Run("INVALID99 returns 400 promo_invalid", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/cart/promo", strings.NewReader(`{"code":"INVALID99"}`))
		req.Header.Set("x-cart-session", "sess-test-2")
		rec := httptest.NewRecorder()

		handleApplyCartPromo(rec, req, stubLookup, func(context.Context, string, string, string, bool) (CartResponse, error) {
			t.Fatalf("persist should not be called for invalid promo")
			return CartResponse{}, nil
		})

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
		}
		var payload map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("invalid JSON response: %v", err)
		}
		if payload["code"] != promoCodeInvalid {
			t.Fatalf("code = %q, want %q", payload["code"], promoCodeInvalid)
		}
	})

	for _, validCode := range []string{"FIRST10", "ROAST15", "FREESHIP"} {
		t.Run("valid promo "+validCode+" returns 200 and persists normalized code", func(t *testing.T) {
			var gotCode, gotShipping string
			req := httptest.NewRequest(
				http.MethodPost,
				"/api/cart/promo?shipping_method=express",
				strings.NewReader(`{"code":" `+strings.ToLower(validCode)+` "}`),
			)
			req.Header.Set("x-cart-session", "sess-valid")
			rec := httptest.NewRecorder()

			handleApplyCartPromo(rec, req, stubLookup, func(_ context.Context, sessionID, code, shippingMethod string, _ bool) (CartResponse, error) {
				gotCode = code
				gotShipping = shippingMethod
				return CartResponse{
					SessionID: sessionID,
					PromoCode: code,
				}, nil
			})

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d (body: %s)", rec.Code, http.StatusOK, rec.Body.String())
			}
			if gotCode != validCode {
				t.Fatalf("persisted code = %q, want %q", gotCode, validCode)
			}
			if gotShipping != "express" {
				t.Fatalf("shippingMethod = %q, want %q", gotShipping, "express")
			}
		})
	}

	t.Run("empty promo clears cart promo without lookup", func(t *testing.T) {
		lookupCalled := false
		var savedCode string
		req := httptest.NewRequest(http.MethodPost, "/api/cart/promo", strings.NewReader(`{"code":"   "}`))
		req.Header.Set("x-cart-session", "sess-clear")
		rec := httptest.NewRecorder()

		handleApplyCartPromo(rec, req, func(context.Context, string) (*pricing.PromoRule, error) {
			lookupCalled = true
			return nil, nil
		}, func(_ context.Context, sessionID, code, _ string, _ bool) (CartResponse, error) {
			savedCode = code
			return CartResponse{SessionID: sessionID, PromoCode: code}, nil
		})

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if lookupCalled {
			t.Fatalf("lookup should not be called when clearing promo")
		}
		if savedCode != "" {
			t.Fatalf("savedCode = %q, want empty", savedCode)
		}
	})

	t.Run("missing cart session returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/cart/promo", strings.NewReader(`{"code":"FIRST10"}`))
		rec := httptest.NewRecorder()
		handleApplyCartPromo(rec, req, stubLookup, nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
		}
	})

	t.Run("invalid JSON returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/cart/promo", strings.NewReader(`{bad`))
		req.Header.Set("x-cart-session", "sess-bad-json")
		rec := httptest.NewRecorder()
		handleApplyCartPromo(rec, req, stubLookup, nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
		}
	})
}
