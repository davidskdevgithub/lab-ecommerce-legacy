package pricing

import (
	"math"
	"strings"
)

const (
	StandardShippingCents  = 695
	ExpressShippingCents   = 1495
	FreeShippingThreshold  = 5000 // $50.00
	BundleBagThreshold     = 3
	BundleDiscountPct      = 10
	DefaultSubscriptionPct = 15
)

type LineItem struct {
	UnitPriceCents            int
	Quantity                  int
	PurchaseType              string // one_time | subscription
	SubscriptionIntervalWeeks *int
	SubscriptionDiscountPct   int
	BagCount                  int
}

type PromoRule struct {
	Code             string
	DiscountType     string // percent | free_shipping
	DiscountValue    int
	MinSubtotalCents int
	Active           bool
}

type Breakdown struct {
	SubtotalCents             int    `json:"subtotal_cents"`
	SubscriptionDiscountCents int    `json:"subscription_discount_cents"`
	BundleDiscountCents       int    `json:"bundle_discount_cents"`
	PromoDiscountCents        int    `json:"promo_discount_cents"`
	ShippingCents             int    `json:"shipping_cents"`
	TotalCents                int    `json:"total_cents"`
	TotalCoffeeBags           int    `json:"total_coffee_bags"`
	FreeShippingUnlocked      bool   `json:"free_shipping_unlocked"`
	FreeShippingRemaining     int    `json:"free_shipping_remaining_cents"`
	BundleUnlocked            bool   `json:"bundle_unlocked"`
	AppliedPromoCode          string `json:"applied_promo_code,omitempty"`
	PromoError                string `json:"promo_error,omitempty"`
}

func Calculate(items []LineItem, shippingMethod string, promo *PromoRule) Breakdown {
	var b Breakdown
	if shippingMethod == "" {
		shippingMethod = "standard"
	}

	coffeePostSubCents := 0

	for _, item := range items {
		lineSub := item.UnitPriceCents * item.Quantity
		b.SubtotalCents += lineSub

		lineSubDiscount := 0
		if item.PurchaseType == "subscription" {
			pct := item.SubscriptionDiscountPct
			if pct <= 0 {
				pct = DefaultSubscriptionPct
			}
			lineSubDiscount = int(math.Round(float64(lineSub) * float64(pct) / 100.0))
			b.SubscriptionDiscountCents += lineSubDiscount
		}

		if item.BagCount > 0 {
			b.TotalCoffeeBags += item.BagCount * item.Quantity
			coffeePostSubCents += lineSub - lineSubDiscount
		}
	}

	if b.TotalCoffeeBags >= BundleBagThreshold {
		b.BundleUnlocked = true
		b.BundleDiscountCents = int(math.Round(float64(coffeePostSubCents) * float64(BundleDiscountPct) / 100.0))
	}

	afterCoreDiscounts := b.SubtotalCents - b.SubscriptionDiscountCents - b.BundleDiscountCents
	if afterCoreDiscounts < 0 {
		afterCoreDiscounts = 0
	}

	freeShipFromPromo := false
	if promo != nil && promo.Code != "" {
		if !promo.Active {
			b.PromoError = "Promo code is no longer active"
		} else if b.SubtotalCents < promo.MinSubtotalCents {
			b.PromoError = "Order does not meet minimum subtotal for promo code"
		} else {
			b.AppliedPromoCode = strings.ToUpper(promo.Code)
			switch promo.DiscountType {
			case "percent":
				b.PromoDiscountCents = int(math.Round(float64(afterCoreDiscounts) * float64(promo.DiscountValue) / 100.0))
			case "free_shipping":
				freeShipFromPromo = true
			}
		}
	}

	merchandiseTotal := afterCoreDiscounts - b.PromoDiscountCents
	if merchandiseTotal < 0 {
		merchandiseTotal = 0
	}

	if b.SubtotalCents == 0 {
		b.ShippingCents = 0
		b.FreeShippingRemaining = FreeShippingThreshold
		b.TotalCents = 0
		return b
	}

	if merchandiseTotal >= FreeShippingThreshold || freeShipFromPromo {
		b.FreeShippingUnlocked = true
		b.FreeShippingRemaining = 0
	} else {
		b.FreeShippingRemaining = FreeShippingThreshold - merchandiseTotal
	}

	switch shippingMethod {
	case "express":
		b.ShippingCents = ExpressShippingCents
	default:
		if b.FreeShippingUnlocked {
			b.ShippingCents = 0
		} else {
			b.ShippingCents = StandardShippingCents
		}
	}

	b.TotalCents = merchandiseTotal + b.ShippingCents
	return b
}
