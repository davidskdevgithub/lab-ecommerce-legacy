package pricing

import "testing"

func intPtr(v int) *int { return &v }

func TestCalculate(t *testing.T) {
	first10 := &PromoRule{
		Code:             "FIRST10",
		DiscountType:     "percent",
		DiscountValue:    10,
		MinSubtotalCents: 0,
		Active:           true,
	}
	roast15 := &PromoRule{
		Code:             "ROAST15",
		DiscountType:     "percent",
		DiscountValue:    15,
		MinSubtotalCents: 4000,
		Active:           true,
	}
	freeShip := &PromoRule{
		Code:             "FREESHIP",
		DiscountType:     "free_shipping",
		DiscountValue:    0,
		MinSubtotalCents: 0,
		Active:           true,
	}

	tests := []struct {
		name           string
		items          []LineItem
		shippingMethod string
		promo          *PromoRule
		want           Breakdown
	}{
		{
			name:           "empty cart defaults to standard shipping and zero total",
			items:          nil,
			shippingMethod: "",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:         0,
				ShippingCents:         0,
				TotalCents:            0,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: FreeShippingThreshold,
			},
		},
		{
			name: "one-time single bag under $50 pays standard shipping",
			items: []LineItem{
				{UnitPriceCents: 2200, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:         2200,
				ShippingCents:         StandardShippingCents,
				TotalCents:            2895,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 2800,
			},
		},
		{
			name: "one-time order at exact $50 threshold unlocks free standard shipping",
			items: []LineItem{
				{UnitPriceCents: 2500, Quantity: 2, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:         5000,
				ShippingCents:         0,
				TotalCents:            5000,
				TotalCoffeeBags:       2,
				FreeShippingUnlocked:  true,
				FreeShippingRemaining: 0,
			},
		},
		{
			name: "express shipping still charges $14.95 even when free shipping is unlocked",
			items: []LineItem{
				{UnitPriceCents: 3000, Quantity: 2, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "express",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:         6000,
				ShippingCents:         ExpressShippingCents,
				TotalCents:            7495,
				TotalCoffeeBags:       2,
				FreeShippingUnlocked:  true,
				FreeShippingRemaining: 0,
			},
		},
		{
			name: "subscription uses default 15% discount when pct is zero and rounds halves",
			items: []LineItem{
				{
					UnitPriceCents:            1950,
					Quantity:                  1,
					PurchaseType:              "subscription",
					SubscriptionIntervalWeeks: intPtr(4),
					SubscriptionDiscountPct:   0,
					BagCount:                  1,
				},
			},
			shippingMethod: "standard",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:             1950,
				SubscriptionDiscountCents: 293, // round(1950 * 0.15 = 292.5) = 293
				ShippingCents:             StandardShippingCents,
				TotalCents:                2352, // 1657 + 695
				TotalCoffeeBags:           1,
				FreeShippingUnlocked:      false,
				FreeShippingRemaining:     3343,
			},
		},
		{
			name: "subscription honors explicit custom discount percentage",
			items: []LineItem{
				{
					UnitPriceCents:            2000,
					Quantity:                  2,
					PurchaseType:              "subscription",
					SubscriptionIntervalWeeks: intPtr(2),
					SubscriptionDiscountPct:   20,
					BagCount:                  1,
				},
			},
			shippingMethod: "standard",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:             4000,
				SubscriptionDiscountCents: 800,
				ShippingCents:             StandardShippingCents,
				TotalCents:                3895, // 3200 + 695
				TotalCoffeeBags:           2,
				FreeShippingUnlocked:      false,
				FreeShippingRemaining:     1800,
			},
		},
		{
			name: "bundle 3+ coffee bags applies 10% to coffee post-subscription only and excludes accessories",
			items: []LineItem{
				{UnitPriceCents: 2000, Quantity: 2, PurchaseType: "subscription", SubscriptionDiscountPct: 15, BagCount: 1}, // 4000 - 600 = 3400 (2 bags)
				{UnitPriceCents: 2200, Quantity: 1, PurchaseType: "one_time", BagCount: 1},                                // 2200 (1 bag) -> coffeePostSub = 5600
				{UnitPriceCents: 4500, Quantity: 1, PurchaseType: "one_time", BagCount: 0},                                // accessory, excluded from bundle
			},
			shippingMethod: "standard",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:             10700,
				SubscriptionDiscountCents: 600,
				BundleDiscountCents:       560, // 10% of 5600 (not 10100)
				ShippingCents:             0,
				TotalCents:                9540, // 10700 - 600 - 560
				TotalCoffeeBags:           3,
				BundleUnlocked:            true,
				FreeShippingUnlocked:      true,
				FreeShippingRemaining:     0,
			},
		},
		{
			name: "multi-bag bundle SKU (bag_count=3, qty=1) unlocks 3+ bundle discount",
			items: []LineItem{
				{UnitPriceCents: 5500, Quantity: 1, PurchaseType: "one_time", BagCount: 3},
			},
			shippingMethod: "standard",
			promo:          nil,
			want: Breakdown{
				SubtotalCents:         5500,
				BundleDiscountCents:   550,
				ShippingCents:         StandardShippingCents, // post-bundle merchandise is 4950 < 5000
				TotalCents:            5645,
				TotalCoffeeBags:       3,
				BundleUnlocked:        true,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 50,
			},
		},
		{
			name: "CRITICAL $50 threshold pre- vs post-promo drift guard (FIRST10 drops $54 subtotal to $48.60 -> charges $6.95)",
			items: []LineItem{
				{UnitPriceCents: 2700, Quantity: 2, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          first10,
			want: Breakdown{
				SubtotalCents:         5400,
				PromoDiscountCents:    540,
				ShippingCents:         StandardShippingCents, // 5400 - 540 = 4860 < 5000
				TotalCents:            5555,                  // 4860 + 695
				TotalCoffeeBags:       2,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 140,
				AppliedPromoCode:      "FIRST10",
			},
		},
		{
			name: "CRITICAL $50 threshold post-promo unlocks free shipping when merchandise >= $50 ($56 with FIRST10 -> $50.40)",
			items: []LineItem{
				{UnitPriceCents: 2800, Quantity: 2, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          first10,
			want: Breakdown{
				SubtotalCents:         5600,
				PromoDiscountCents:    560,
				ShippingCents:         0,    // 5600 - 560 = 5040 >= 5000
				TotalCents:            5040,
				TotalCoffeeBags:       2,
				FreeShippingUnlocked:  true,
				FreeShippingRemaining: 0,
				AppliedPromoCode:      "FIRST10",
			},
		},
		{
			name: "ROAST15 rejected when subtotal is below $40 minimum",
			items: []LineItem{
				{UnitPriceCents: 1999, Quantity: 2, PurchaseType: "one_time", BagCount: 1}, // 3998 < 4000
			},
			shippingMethod: "standard",
			promo:          roast15,
			want: Breakdown{
				SubtotalCents:         3998,
				ShippingCents:         StandardShippingCents,
				TotalCents:            4693,
				TotalCoffeeBags:       2,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 1002,
				PromoError:            "Order does not meet minimum subtotal for promo code",
			},
		},
		{
			name: "ROAST15 checks minimum against raw subtotal and applies 15% after subscription and bundle discounts",
			items: []LineItem{
				// Raw subtotal: 3 * 1500 = 4500 (>= 4000 min for ROAST15)
				// Subscription 15%: round(4500 * 0.15) = 675 -> coffeePostSub = 3825
				// Bundle 10% (3 bags): round(3825 * 0.10) = 383 -> afterCore = 3442
				// ROAST15 15%: round(3442 * 0.15 = 516.3) = 516 -> merchandise = 2926
				{UnitPriceCents: 1500, Quantity: 3, PurchaseType: "subscription", SubscriptionDiscountPct: 15, BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          roast15,
			want: Breakdown{
				SubtotalCents:             4500,
				SubscriptionDiscountCents: 675,
				BundleDiscountCents:       383,
				PromoDiscountCents:        516,
				ShippingCents:             StandardShippingCents,
				TotalCents:                3621, // 2926 + 695
				TotalCoffeeBags:           3,
				BundleUnlocked:            true,
				FreeShippingUnlocked:      false,
				FreeShippingRemaining:     2074,
				AppliedPromoCode:          "ROAST15",
			},
		},
		{
			name: "FREESHIP unlocks free standard shipping below $50",
			items: []LineItem{
				{UnitPriceCents: 1800, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          freeShip,
			want: Breakdown{
				SubtotalCents:         1800,
				ShippingCents:         0,
				TotalCents:            1800,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  true,
				FreeShippingRemaining: 0,
				AppliedPromoCode:      "FREESHIP",
			},
		},
		{
			name: "FREESHIP does not waive express shipping fee",
			items: []LineItem{
				{UnitPriceCents: 1800, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "express",
			promo:          freeShip,
			want: Breakdown{
				SubtotalCents:         1800,
				ShippingCents:         ExpressShippingCents,
				TotalCents:            3295,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  true,
				FreeShippingRemaining: 0,
				AppliedPromoCode:      "FREESHIP",
			},
		},
		{
			name: "lowercase promo code is normalized to uppercase",
			items: []LineItem{
				{UnitPriceCents: 2000, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo: &PromoRule{
				Code:             "first10",
				DiscountType:     "percent",
				DiscountValue:    10,
				MinSubtotalCents: 0,
				Active:           true,
			},
			want: Breakdown{
				SubtotalCents:         2000,
				PromoDiscountCents:    200,
				ShippingCents:         StandardShippingCents,
				TotalCents:            2495,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 3200,
				AppliedPromoCode:      "FIRST10",
			},
		},
		{
			name: "inactive promo sets PromoError and grants no discount",
			items: []LineItem{
				{UnitPriceCents: 2500, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo: &PromoRule{
				Code:             "EXPIRED20",
				DiscountType:     "percent",
				DiscountValue:    20,
				MinSubtotalCents: 0,
				Active:           false,
			},
			want: Breakdown{
				SubtotalCents:         2500,
				ShippingCents:         StandardShippingCents,
				TotalCents:            3195,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: 2500,
				PromoError:            "Promo code is no longer active",
			},
		},
		{
			name: "full stack: subscription + bundle 3+ + accessory + FIRST10 + express shipping",
			items: []LineItem{
				{UnitPriceCents: 2200, Quantity: 2, PurchaseType: "subscription", SubscriptionDiscountPct: 15, BagCount: 1}, // 4400 - 660 = 3740 (2 bags)
				{UnitPriceCents: 2400, Quantity: 1, PurchaseType: "one_time", BagCount: 1},                                // 2400 (1 bag) -> coffeePostSub = 6140
				{UnitPriceCents: 3000, Quantity: 1, PurchaseType: "one_time", BagCount: 0},                                // accessory 3000
			},
			// Subtotal: 9800; Sub: 660; Bundle: round(6140*0.10)=614; afterCore: 8526
			// FIRST10: round(8526*0.10=852.6)=853; merchandise: 7673 (>= 5000 -> FreeShippingUnlocked=true)
			// Express shipping: 1495 -> Total: 9168
			shippingMethod: "express",
			promo:          first10,
			want: Breakdown{
				SubtotalCents:             9800,
				SubscriptionDiscountCents: 660,
				BundleDiscountCents:       614,
				PromoDiscountCents:        853,
				ShippingCents:             ExpressShippingCents,
				TotalCents:                9168,
				TotalCoffeeBags:           3,
				BundleUnlocked:            true,
				FreeShippingUnlocked:      true,
				FreeShippingRemaining:     0,
				AppliedPromoCode:          "FIRST10",
			},
		},
		{
			name: "clamps afterCoreDiscounts to zero when discounts exceed subtotal",
			items: []LineItem{
				{UnitPriceCents: 1000, Quantity: 1, PurchaseType: "subscription", SubscriptionDiscountPct: 120, BagCount: 1},
			},
			shippingMethod: "standard",
			promo:          first10,
			want: Breakdown{
				SubtotalCents:             1000,
				SubscriptionDiscountCents: 1200,
				PromoDiscountCents:        0,
				ShippingCents:             StandardShippingCents,
				TotalCents:                StandardShippingCents,
				TotalCoffeeBags:           1,
				FreeShippingUnlocked:      false,
				FreeShippingRemaining:     FreeShippingThreshold,
				AppliedPromoCode:          "FIRST10",
			},
		},
		{
			name: "clamps merchandiseTotal to zero when promo exceeds afterCoreDiscounts",
			items: []LineItem{
				{UnitPriceCents: 1000, Quantity: 1, PurchaseType: "one_time", BagCount: 1},
			},
			shippingMethod: "standard",
			promo: &PromoRule{
				Code:             "OVER100",
				DiscountType:     "percent",
				DiscountValue:    150,
				MinSubtotalCents: 0,
				Active:           true,
			},
			want: Breakdown{
				SubtotalCents:         1000,
				PromoDiscountCents:    1500,
				ShippingCents:         StandardShippingCents,
				TotalCents:            StandardShippingCents,
				TotalCoffeeBags:       1,
				FreeShippingUnlocked:  false,
				FreeShippingRemaining: FreeShippingThreshold,
				AppliedPromoCode:      "OVER100",
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := Calculate(tc.items, tc.shippingMethod, tc.promo)
			if got != tc.want {
				t.Fatalf("Calculate() mismatch:\n got:  %+v\n want: %+v", got, tc.want)
			}
		})
	}
}
