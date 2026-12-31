package handlers

import (
	"net/http/httptest"
	"testing"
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
