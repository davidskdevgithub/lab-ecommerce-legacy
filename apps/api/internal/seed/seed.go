package seed

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strings"
)

type categorySeed struct {
	Slug          string
	Name          string
	Description   string
	HeroImage     string
	DisplayOrder  int
	InternalNotes string
}

type productSeed struct {
	Slug             string
	Name             string
	CategorySlug     string
	ProductType      string
	Origin           string
	Region           string
	Farm             string
	RoastLevel       string
	Process          string
	Altitude         string
	FlavorNotes      []string
	BrewMethods      []string
	ShortDescription string
	Description      string
	TastingStory     string
	RoasterNotes     string
	ImageURL         string
	BasePriceCents   int
	IsFeatured       bool
	IsSubscribable   bool
	BagCount         int
	AccessoryVars    []accessoryVariantSeed
}

type accessoryVariantSeed struct {
	SKU        string
	Label      string
	PriceCents int
	Stock      int
}

func Run(ctx context.Context, db *sql.DB) error {
	if err := seedCategories(ctx, db); err != nil {
		return err
	}
	if err := seedBanners(ctx, db); err != nil {
		return err
	}
	if err := seedPromoCodes(ctx, db); err != nil {
		return err
	}

	var existingProducts int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM products`).Scan(&existingProducts); err != nil {
		return fmt.Errorf("count products: %w", err)
	}
	if existingProducts > 0 {
		log.Printf("catalog already seeded (%d products), skipping", existingProducts)
		return nil
	}

	catIDs := make(map[string]int)
	rows, err := db.QueryContext(ctx, `SELECT id, slug FROM categories`)
	if err != nil {
		return fmt.Errorf("load categories: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int
		var slug string
		if err := rows.Scan(&id, &slug); err != nil {
			return err
		}
		catIDs[slug] = id
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin seed tx: %w", err)
	}
	defer tx.Rollback()

	products := catalogProducts()
	totalVariants := 0
	totalReviews := 0

	for idx, p := range products {
		catID, ok := catIDs[p.CategorySlug]
		if !ok {
			return fmt.Errorf("unknown category slug %q for product %q", p.CategorySlug, p.Slug)
		}

		flavorJSON, _ := json.Marshal(p.FlavorNotes)
		brewJSON, _ := json.Marshal(p.BrewMethods)
		galleryJSON, _ := json.Marshal([]string{
			p.ImageURL,
			"/images/roastery-beans.jpg",
			"/images/roastery-pour.jpg",
		})
		metadataJSON := buildBloatedLegacyMetadata(p, idx+1)

		var productID int
		err := tx.QueryRowContext(ctx, `
			INSERT INTO products (
				slug, name, category_id, product_type, origin, region, farm,
				roast_level, process, altitude, flavor_notes, brew_methods,
				short_description, description, tasting_story, roaster_notes,
				metadata, image_url, gallery_urls, base_price_cents,
				is_featured, is_subscribable, subscription_discount_pct, bag_count
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7,
				$8, $9, $10, $11, $12,
				$13, $14, $15, $16,
				$17, $18, $19, $20,
				$21, $22, 15, $23
			) RETURNING id`,
			p.Slug, p.Name, catID, p.ProductType, p.Origin, p.Region, p.Farm,
			p.RoastLevel, p.Process, p.Altitude, flavorJSON, brewJSON,
			p.ShortDescription, p.Description, p.TastingStory, p.RoasterNotes,
			metadataJSON, p.ImageURL, galleryJSON, p.BasePriceCents,
			p.IsFeatured, p.IsSubscribable, p.BagCount,
		).Scan(&productID)
		if err != nil {
			return fmt.Errorf("insert product %q: %w", p.Slug, err)
		}

		vCount, err := insertVariantsForProduct(ctx, tx, productID, p)
		if err != nil {
			return err
		}
		totalVariants += vCount

		rCount, err := insertReviewsForProduct(ctx, tx, productID, p, idx)
		if err != nil {
			return err
		}
		totalReviews += rCount
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit seed tx: %w", err)
	}

	log.Printf("auto-seed complete: %d products, %d variants, %d reviews", len(products), totalVariants, totalReviews)
	return nil
}

func seedCategories(ctx context.Context, db *sql.DB) error {
	cats := []categorySeed{
		{
			Slug:          "single-origin",
			Name:          "Single Origin",
			Description:   "Traceable seasonal micro-lots roasted to express terroir, elevation, and fermentation clarity.",
			HeroImage:     "/images/coffee-single-origin.jpg",
			DisplayOrder:  1,
			InternalNotes: "Legacy ERP category code CAT-SO-001; synced nightly from roastery spreadsheet.",
		},
		{
			Slug:          "blends",
			Name:          "Signature Blends",
			Description:   "Balanced year-round blends engineered for repeatable sweetness across filter and milk drinks.",
			HeroImage:     "/images/coffee-blend.jpg",
			DisplayOrder:  2,
			InternalNotes: "Legacy ERP category code CAT-BL-002; high repeat subscription cohort.",
		},
		{
			Slug:          "espresso",
			Name:          "Espresso",
			Description:   "Developed roasts dialed for syrupy extraction, clean crema, and structure with or without milk.",
			HeroImage:     "/images/coffee-espresso.jpg",
			DisplayOrder:  3,
			InternalNotes: "Legacy ERP category code CAT-ES-003; primary wholesale + DTC crossover.",
		},
		{
			Slug:          "decaf",
			Name:          "Decaf",
			Description:   "Ethyl acetate sugarcane and mountain water decaffeinated lots roasted with full specialty care.",
			HeroImage:     "/images/coffee-decaf.jpg",
			DisplayOrder:  4,
			InternalNotes: "Legacy ERP category code CAT-DC-004; evening subscription favorite.",
		},
		{
			Slug:          "accessories",
			Name:          "Brew Gear",
			Description:   "Precision grinders, drippers, kettles, scales, and filters for consistent daily extraction.",
			HeroImage:     "/images/accessory-grinder.jpg",
			DisplayOrder:  5,
			InternalNotes: "Legacy ERP category code CAT-AC-005; third-party warehouse fulfillment SKU group.",
		},
		{
			Slug:          "bundles",
			Name:          "Bundles & Kits",
			Description:   "Curated tasting flights and home-barista starter sets with built-in multi-bag savings.",
			HeroImage:     "/images/bundle-trio.jpg",
			DisplayOrder:  6,
			InternalNotes: "Legacy ERP category code CAT-BN-006; bundled pricing tracked separately in legacy JS.",
		},
	}

	for _, c := range cats {
		if _, err := db.ExecContext(ctx, `
			INSERT INTO categories (slug, name, description, hero_image, display_order, internal_notes)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (slug) DO NOTHING`,
			c.Slug, c.Name, c.Description, c.HeroImage, c.DisplayOrder, c.InternalNotes,
		); err != nil {
			return fmt.Errorf("seed category %q: %w", c.Slug, err)
		}
	}
	return nil
}

func seedBanners(ctx context.Context, db *sql.DB) error {
	banners := []struct {
		Slug, Placement, Title, Subtitle, CTAText, CTAHref, PromoCode string
		Priority                                                      int
	}{
		{
			Slug:      "top-promo-bar",
			Placement: "top_bar",
			Title:     "Save 15% on recurring deliveries + free standard shipping over $50",
			Subtitle:  "Use code FIRST10 for 10% off your first order or stack 3+ bags for an automatic 10% bundle discount.",
			CTAText:   "Shop Fresh Lots",
			CTAHref:   "/shop",
			PromoCode: "FIRST10",
			Priority:  1,
		},
		{
			Slug:      "hero-seasonal-harvest",
			Placement: "hero",
			Title:     "Small-batch specialty coffee, roasted to order.",
			Subtitle:  "Fresh East African and Latin American micro-lots dispatched within 48 hours of roasting.",
			CTAText:   "Explore Single Origins",
			CTAHref:   "/shop/single-origin",
			PromoCode: "",
			Priority:  2,
		},
		{
			Slug:      "inline-subscription-banner",
			Placement: "inline",
			Title:     "Never run out of fresh beans",
			Subtitle:  "Choose delivery every 2, 4, or 6 weeks and save 15% on every bag. Pause or swap origins anytime.",
			CTAText:   "Build Your Rotation",
			CTAHref:   "/shop/blends",
			PromoCode: "ROAST15",
			Priority:  3,
		},
	}

	for _, b := range banners {
		if _, err := db.ExecContext(ctx, `
			INSERT INTO banners (slug, placement, title, subtitle, cta_text, cta_href, promo_code, active, priority)
			VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8)
			ON CONFLICT (slug) DO NOTHING`,
			b.Slug, b.Placement, b.Title, b.Subtitle, b.CTAText, b.CTAHref, b.PromoCode, b.Priority,
		); err != nil {
			return fmt.Errorf("seed banner %q: %w", b.Slug, err)
		}
	}
	return nil
}

func seedPromoCodes(ctx context.Context, db *sql.DB) error {
	codes := []struct {
		Code, Description, DiscountType string
		Value, MinSubtotal              int
		Active                          bool
	}{
		{"FIRST10", "10% off any order", "percent", 10, 0, true},
		{"ROAST15", "15% off orders of $40 or more", "percent", 15, 4000, true},
		{"FREESHIP", "Free standard shipping on any order", "free_shipping", 0, 0, true},
		{"VIPLEGACY", "Retired legacy VIP campaign (expired)", "percent", 20, 0, false},
	}
	for _, c := range codes {
		if _, err := db.ExecContext(ctx, `
			INSERT INTO promo_codes (code, description, discount_type, discount_value, min_subtotal_cents, active)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (code) DO NOTHING`,
			c.Code, c.Description, c.DiscountType, c.Value, c.MinSubtotal, c.Active,
		); err != nil {
			return fmt.Errorf("seed promo code %q: %w", c.Code, err)
		}
	}
	if _, err := db.ExecContext(ctx, `
		UPDATE promo_codes SET active = FALSE WHERE code = 'VIPLEGACY' AND active = TRUE`,
	); err != nil {
		return fmt.Errorf("deactivate legacy promo code VIPLEGACY: %w", err)
	}
	return nil
}

func insertVariantsForProduct(ctx context.Context, tx *sql.Tx, productID int, p productSeed) (int, error) {
	prefix := strings.ToUpper(strings.ReplaceAll(p.Slug, "-", ""))
	if len(prefix) > 6 {
		prefix = prefix[:6]
	}

	if p.ProductType == "coffee" {
		weights := []struct {
			Grams      int
			Label      string
			Multiplier float64
			ComparePct float64
		}{
			{250, "250g", 1.0, 0},
			{500, "500g", 1.85, 1.08},
			{1000, "1kg", 3.40, 1.15},
		}
		grinds := []struct {
			Code  string
			Label string
		}{
			{"whole_bean", "Whole Bean"},
			{"espresso", "Espresso"},
			{"pour_over", "Pour-Over (V60 / Chemex)"},
			{"french_press", "French Press"},
			{"aeropress", "AeroPress"},
		}

		count := 0
		for wi, w := range weights {
			price := int(float64(p.BasePriceCents)*w.Multiplier/50.0+0.5) * 50
			compareAt := 0
			if w.ComparePct > 0 {
				compareAt = int(float64(price)*w.ComparePct/50.0+0.5) * 50
			}
			for gi, g := range grinds {
				sku := fmt.Sprintf("P%02d-%s-%dG-%s", productID, prefix, w.Grams, strings.ToUpper(g.Code[:3]))
				label := fmt.Sprintf("%s / %s", w.Label, g.Label)
				stock := 32 - ((wi*5 + gi*3) % 18)
				isDefault := wi == 0 && gi == 0
				if _, err := tx.ExecContext(ctx, `
					INSERT INTO product_variants (
						product_id, sku, label, weight_grams, grind_type,
						price_cents, compare_at_price_cents, stock_quantity, is_default
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
					productID, sku, label, w.Grams, g.Code,
					price, compareAt, stock, isDefault,
				); err != nil {
					return count, fmt.Errorf("insert coffee variant %s: %w", sku, err)
				}
				count++
			}
		}
		return count, nil
	}

	if p.ProductType == "bundle" {
		grinds := []struct {
			Code  string
			Label string
		}{
			{"whole_bean", "Whole Bean"},
			{"espresso", "Espresso Grind"},
			{"pour_over", "Pour-Over Grind"},
		}
		count := 0
		for gi, g := range grinds {
			sku := fmt.Sprintf("P%02d-%s-BND-%s", productID, prefix, strings.ToUpper(g.Code[:3]))
			compareAt := int(float64(p.BasePriceCents) * 1.12)
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO product_variants (
					product_id, sku, label, weight_grams, grind_type,
					price_cents, compare_at_price_cents, stock_quantity, is_default
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
				productID, sku, g.Label, p.BagCount*250, g.Code,
				p.BasePriceCents, compareAt, 24-gi*3, gi == 0,
			); err != nil {
				return count, fmt.Errorf("insert bundle variant %s: %w", sku, err)
			}
			count++
		}
		return count, nil
	}

	// Accessory variants
	count := 0
	for i, v := range p.AccessoryVars {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_variants (
				product_id, sku, label, weight_grams, grind_type,
				price_cents, compare_at_price_cents, stock_quantity, is_default
			) VALUES ($1, $2, $3, 0, 'none', $4, 0, $5, $6)`,
			productID, v.SKU, v.Label, v.PriceCents, v.Stock, i == 0,
		); err != nil {
			return count, fmt.Errorf("insert accessory variant %s: %w", v.SKU, err)
		}
		count++
	}
	return count, nil
}

func insertReviewsForProduct(ctx context.Context, tx *sql.Tx, productID int, p productSeed, seedIdx int) (int, error) {
	templates := []struct {
		Author string
		City   string
		Rating int
		Title  string
		Body   string
		Method string
	}{
		{
			Author: "Clara M.",
			City:   "Portland, OR",
			Rating: 5,
			Title:  "Clean sweetness right out of the bag",
			Body:   "Dialed in effortlessly on my second brew. Noticeable clarity as the cup cools with zero bitterness in the finish.",
			Method: "V60 Pour-Over",
		},
		{
			Author: "Julian R.",
			City:   "Austin, TX",
			Rating: 5,
			Title:  "Consistent roast every delivery",
			Body:   "Been on the 4-week rotation for three months now. Roast date is always within a couple days of shipping and the aroma is unreal.",
			Method: "Espresso",
		},
		{
			Author: "Hannah K.",
			City:   "Chicago, IL",
			Rating: 4,
			Title:  "Great daily cup, shines slightly finer",
			Body:   "Took one adjustment to tighten the grind size, then the sweetness opened right up. Would happily reorder a 500g bag.",
			Method: "AeroPress",
		},
		{
			Author: "Mateo S.",
			City:   "Brooklyn, NY",
			Rating: 5,
			Title:  "Balanced and expressive",
			Body:   "Exactly the kind of restrained, thoughtful roasting I look for. Holds up well both black and with a splash of oat milk.",
			Method: "Chemex",
		},
	}

	count := 3 + (seedIdx % 2)
	for i := 0; i < count; i++ {
		t := templates[(seedIdx+i)%len(templates)]
		method := t.Method
		if p.ProductType == "accessory" {
			method = "Daily Home Bar"
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reviews (product_id, author_name, author_city, rating, title, body, brew_method_used, verified_purchase)
			VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)`,
			productID, t.Author, t.City, t.Rating, t.Title, t.Body, method,
		); err != nil {
			return i, fmt.Errorf("insert review for %q: %w", p.Slug, err)
		}
	}
	return count, nil
}

// buildBloatedLegacyMetadata intentionally attaches verbose legacy ERP / roastery
// fields so SELECT * returns realistic, oversized unpaginated payloads.
func buildBloatedLegacyMetadata(p productSeed, index int) []byte {
	payload := map[string]any{
		"legacy_erp_id":       fmt.Sprintf("ERP-ROAST-%05d", 10000+index),
		"warehouse_zone":      fmt.Sprintf("WH-WEST-AISLE-%02d", (index%6)+1),
		"harvest_lot_code":    fmt.Sprintf("LOT-2026-%03d-%s", index, strings.ToUpper(p.ProductType[:3])),
		"roast_machine":       "Loring S15 Falcon",
		"packaging_spec":      "Matte kraft gusset pouch, one-way degassing valve, recyclable PE liner",
		"customs_hs_code":     "0901.21.00",
		"qa_cupping_score":    86.5 + float64(index%5)*0.5,
		"qa_moisture_pct":     10.8,
		"qa_density_g_l":      712,
		"roast_profile_curve": []int{198, 172, 148, 134, 145, 162, 179, 193, 201, 206},
		"erp_sync_history": []map[string]any{
			{"synced_at": "2026-10-01T04:00:00Z", "source": "legacy-csv-importer", "status": "ok", "checksum": fmt.Sprintf("sha256:legacy%06da", index)},
			{"synced_at": "2026-11-01T04:00:00Z", "source": "legacy-csv-importer", "status": "ok", "checksum": fmt.Sprintf("sha256:legacy%06db", index)},
			{"synced_at": "2026-12-01T04:00:00Z", "source": "legacy-csv-importer", "status": "ok", "checksum": fmt.Sprintf("sha256:legacy%06dc", index)},
		},
		"internal_merchandising_flags": map[string]any{
			"legacy_template_v1":     true,
			"enable_old_badge":       index%2 == 0,
			"manual_sort_weight":     100 - index,
			"seo_legacy_breadcrumbs": []string{"Home", "Catalog", p.CategorySlug, p.Slug},
		},
		"supplier_traceability_notes": fmt.Sprintf(
			"Direct-trade green lot sourced via regional washing station cooperative for %s. Archived cupping sheet attached in legacy backoffice ERP.",
			p.Name,
		),
	}
	raw, _ := json.Marshal(payload)
	return raw
}

func catalogProducts() []productSeed {
	return []productSeed{
		// --- Single Origins (10) ---
		{
			Slug:             "ethiopia-yirgacheffe-kochere",
			Name:             "Ethiopia Yirgacheffe Kochere",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Ethiopia",
			Region:           "Yirgacheffe, Kochere",
			Farm:             "Chelelektu Washing Station",
			RoastLevel:       "light",
			Process:          "Washed",
			Altitude:         "1,950–2,150 masl",
			FlavorNotes:      []string{"Bergamot", "Jasmine", "White Peach"},
			BrewMethods:      []string{"V60", "Chemex", "AeroPress"},
			ShortDescription: "Floral washed highland lot with sparkling citrus aromatics and tea-like clarity.",
			Description:      "Grown by smallholder farmers around the Kochere district and washed in mountain spring water, this classic Yirgacheffe delivers lifted jasmine aromatics, bergamot zest, and silky stone-fruit sweetness.",
			TastingStory:     "Harvested at peak ripeness above 2,000 meters and dried slowly on raised African beds for 14 days to preserve delicate floral aromatics.",
			RoasterNotes:     "Dropped 55 seconds after first crack at 13.8% development time to keep the cup crystalline and fragrant.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2100,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "colombia-huila-el-paraiso",
			Name:             "Colombia Huila El Paraíso",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Colombia",
			Region:           "Huila, Pitalito",
			Farm:             "Finca El Paraíso",
			RoastLevel:       "medium",
			Process:          "Washed Pink Bourbon",
			Altitude:         "1,800 masl",
			FlavorNotes:      []string{"Blood Orange", "Panela", "Milk Chocolate"},
			BrewMethods:      []string{"V60", "Espresso", "French Press"},
			ShortDescription: "Juicy Pink Bourbon micro-lot balancing bright citrus with raw cane sugar sweetness.",
			Description:      "Cultivated in volcanic soils of southern Huila, this Pink Bourbon lot bridges vibrant blood-orange acidity with comforting panela and cocoa depth, shining as either filter or modern espresso.",
			TastingStory:     "Fermented in ceramic tanks for 36 hours before gentle parabolic solar drying.",
			RoasterNotes:     "Medium-light curve developed for versatile extraction across drip and espresso.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2000,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "guatemala-antigua-volcan",
			Name:             "Guatemala Antigua Volcán",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Guatemala",
			Region:           "Sacatepéquez, Antigua",
			Farm:             "Finca Medina",
			RoastLevel:       "medium",
			Process:          "Washed Bourbon & Caturra",
			Altitude:         "1,550–1,700 masl",
			FlavorNotes:      []string{"Roasted Almond", "Dark Cocoa", "Red Apple"},
			BrewMethods:      []string{"Drip", "French Press", "Espresso"},
			ShortDescription: "Structured volcanic-soil classic with crisp apple acidity and velvety chocolate body.",
			Description:      "Mineral-rich pumice soil and cool highland nights give Antigua coffees their unmistakable structure. Expect a clean, dependable cup anchored by toasted almond and dark chocolate.",
			TastingStory:     "Shade-grown beneath gravilea canopy and patio-dried in the dry Antigua valley breeze.",
			RoasterNotes:     "Steady Maillard progression emphasizes caramel sweetness without masking fruit brightness.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   1900,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "kenya-nyeri-aa",
			Name:             "Kenya Nyeri AA",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Kenya",
			Region:           "Nyeri, Mount Kenya",
			Farm:             "Karimikui Factory",
			RoastLevel:       "light",
			Process:          "Double Washed SL28 & SL34",
			Altitude:         "1,750–1,900 masl",
			FlavorNotes:      []string{"Blackcurrant", "Ruby Grapefruit", "Hibiscus"},
			BrewMethods:      []string{"V60", "Chemex", "AeroPress"},
			ShortDescription: "Electric SL28/SL34 lot bursting with juicy blackcurrant and bright grapefruit snap.",
			Description:      "Double-fermented in cold glacier-fed river water, our Nyeri AA offers signature Kenyan vibrancy: intense cassis sweetness, tart hibiscus aromatics, and a syrupy lingering finish.",
			TastingStory:     "Screen-18 AA grade beans selected from smallholder lots on the slopes of Mount Kenya.",
			RoasterNotes:     "High initial charge temperature followed by gentle taper through first crack.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2250,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "costa-rica-tarrazu-honey",
			Name:             "Costa Rica Tarrazú Honey",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Costa Rica",
			Region:           "Tarrazú, San Marcos",
			Farm:             "Beneficio La Minita",
			RoastLevel:       "medium",
			Process:          "Yellow Honey",
			Altitude:         "1,650 masl",
			FlavorNotes:      []string{"Apricot", "Wildflower Honey", "Toasted Hazelnut"},
			BrewMethods:      []string{"V60", "AeroPress", "Drip"},
			ShortDescription: "Silky yellow-honey micro-lot with ripe stone fruit and round honeyed sweetness.",
			Description:      "Depulped with a measured layer of mucilage left intact on the parchment, this Tarrazú honey process delivers plush texture, ripe apricot sweetness, and a clean nutty finish.",
			TastingStory:     "Turned hourly on raised drying tables by family-run micro-mill producers.",
			RoasterNotes:     "Gentle heat transfer protects natural sugars in honey-processed parchment.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2050,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "brazil-cerrado-mineiro",
			Name:             "Brazil Cerrado Mineiro",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Brazil",
			Region:           "Minas Gerais, Cerrado",
			Farm:             "Fazenda São Silvestre",
			RoastLevel:       "medium",
			Process:          "Natural Yellow Bourbon",
			Altitude:         "1,150 masl",
			FlavorNotes:      []string{"Hazelnut Praline", "Milk Chocolate", "Caramel"},
			BrewMethods:      []string{"Espresso", "French Press", "Moka Pot"},
			ShortDescription: "Low-acid, creamy natural Brazilian coffee crafted for comforting daily brews.",
			Description:      "Sun-dried inside the cherry on expansive Cerrado patios, this Yellow Bourbon lot yields heavy syrupy body, roasted hazelnut warmth, and rich milk-chocolate sweetness.",
			TastingStory:     "Distinct wet-dry plateau climate allows uniform tree ripening and clean natural drying.",
			RoasterNotes:     "Developed slightly past medium for effortless crema and round sweetness.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   1750,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "rwanda-nyamasheke-bourbon",
			Name:             "Rwanda Nyamasheke Bourbon",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Rwanda",
			Region:           "Western Province, Lake Kivu",
			Farm:             "Gasharu Washing Station",
			RoastLevel:       "light",
			Process:          "Washed Red Bourbon",
			Altitude:         "1,850 masl",
			FlavorNotes:      []string{"Red Plum", "Black Tea", "Baking Spice"},
			BrewMethods:      []string{"V60", "Chemex", "AeroPress"},
			ShortDescription: "Silky Lake Kivu Red Bourbon with juicy plum sweetness and aromatic spice.",
			Description:      "Overlooking Lake Kivu, Gasharu produces remarkably clean Red Bourbon lots. Expect spiced plum juiciness, fragrant Ceylon tea elegance, and a brown-sugar finish.",
			TastingStory:     "Hand-sorted twice at cherry intake and once more during dry milling.",
			RoasterNotes:     "Light Nordic-leaning profile highlighting delicate red-fruit aromatics.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2150,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "peru-cajamarca-organic",
			Name:             "Peru Cajamarca Organic",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Peru",
			Region:           "Cajamarca, Jaén",
			Farm:             "Cooperativa Sol y Café",
			RoastLevel:       "medium",
			Process:          "Washed Organic Typica",
			Altitude:         "1,750 masl",
			FlavorNotes:      []string{"Tangerine", "Nougat", "Cocoa Nib"},
			BrewMethods:      []string{"Drip", "V60", "French Press"},
			ShortDescription: "Certified organic Andean cooperative lot with gentle citrus and creamy nougat.",
			Description:      "An approachable, sweet northern Peruvian coffee grown organically in high-elevation Andean valleys. Balanced tangerine acidity meets soft nougat and cocoa nibs.",
			TastingStory:     "Produced by 45 smallholder families investing premiums into community soil regeneration.",
			RoasterNotes:     "Clean medium roast designed to satisfy both purists and everyday drip drinkers.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   1850,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "el-salvador-santa-ana-pacamara",
			Name:             "El Salvador Santa Ana Pacamara",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "El Salvador",
			Region:           "Santa Ana Volcano",
			Farm:             "Finca La Divina",
			RoastLevel:       "light",
			Process:          "Natural Pacamara",
			Altitude:         "1,600 masl",
			FlavorNotes:      []string{"Blueberry Jam", "Dark Cherry", "Marzipan"},
			BrewMethods:      []string{"V60", "AeroPress", "Espresso"},
			ShortDescription: "Oversized Pacamara beans with lush berry compote sweetness and velvety body.",
			Description:      "El Salvador's celebrated giant-bean cultivar thrives on the slopes of Santa Ana. Natural processing amplifies ripe blueberry and cherry aromatics wrapped in soft marzipan.",
			TastingStory:     "Slowly dried for 24 days in shaded mesh beds to avoid over-fermentation.",
			RoasterNotes:     "Gentle drum airflow keeps large Pacamara seeds evenly developed core-to-surface.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   2300,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "panama-boquete-geisha-reserve",
			Name:             "Panama Boquete Geisha Reserve",
			CategorySlug:     "single-origin",
			ProductType:      "coffee",
			Origin:           "Panama",
			Region:           "Chiriquí, Boquete",
			Farm:             "Finca Alto Quiel",
			RoastLevel:       "light",
			Process:          "Washed Geisha",
			Altitude:         "1,850 masl",
			FlavorNotes:      []string{"Orange Blossom", "Mandarin", "Honeydew"},
			BrewMethods:      []string{"V60", "Chemex"},
			ShortDescription: "Rare competition-grade Boquete Geisha with perfumed florals and silky citrus.",
			Description:      "Our flagship seasonal micro-lot. Perfumed orange blossom gives way to sweet mandarin and honeydew with an extraordinarily clean, lingering finish.",
			TastingStory:     "Limited 120 kg harvest hand-picked from high-altitude mist-cooled slopes near Volcán Barú.",
			RoasterNotes:     "Ultra-clean light roast tailored strictly for filter immersion and pour-over.",
			ImageURL:         "/images/coffee-single-origin.jpg",
			BasePriceCents:   3400,
			IsFeatured:       true,
			IsSubscribable:   false,
			BagCount:         1,
		},

		// --- Blends & Espresso (4) ---
		{
			Slug:             "house-espresso-blend",
			Name:             "House Espresso Blend",
			CategorySlug:     "espresso",
			ProductType:      "coffee",
			Origin:           "Brazil & Colombia",
			Region:           "Cerrado / Huila",
			Farm:             "Partner Cooperatives",
			RoastLevel:       "medium",
			Process:          "Natural & Washed",
			Altitude:         "1,150–1,800 masl",
			FlavorNotes:      []string{"Bittersweet Chocolate", "Toasted Almond", "Caramel"},
			BrewMethods:      []string{"Espresso", "Moka Pot", "AeroPress"},
			ShortDescription: "Our flagship syrupy espresso built for rich crema and effortless milk pairing.",
			Description:      "Combining 60% natural Brazilian Cerrado for velvety texture with 40% washed Colombian Huila for lifted sweetness, House Espresso extracts predictably from 1:2 to 1:2.2.",
			TastingStory:     "Rebalanced each quarter with fresh-crop lots to maintain identical flavor year-round.",
			RoasterNotes:     "Post-roast blended so each component reaches its ideal solubility.",
			ImageURL:         "/images/coffee-espresso.jpg",
			BasePriceCents:   1800,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "morning-filter-blend",
			Name:             "Morning Filter Blend",
			CategorySlug:     "blends",
			ProductType:      "coffee",
			Origin:           "Guatemala & Ethiopia",
			Region:           "Antigua / Sidama",
			Farm:             "Partner Washing Stations",
			RoastLevel:       "medium",
			Process:          "Washed",
			Altitude:         "1,600–2,000 masl",
			FlavorNotes:      []string{"Sweet Clementine", "Brown Sugar", "Milk Chocolate"},
			BrewMethods:      []string{"Drip", "V60", "Chemex", "French Press"},
			ShortDescription: "Bright yet grounding everyday filter blend designed for batch brewers and pour-overs.",
			Description:      "Crafted to satisfy both adventurous filter drinkers and classic morning routines. Guatemalan cocoa depth meets a lively Ethiopian citrus spark.",
			TastingStory:     "Our most-subscribed house filter coffee for home offices and weekend mornings.",
			RoasterNotes:     "Clean medium roast with 15% development for easy solubility in automatic brewers.",
			ImageURL:         "/images/coffee-blend.jpg",
			BasePriceCents:   1800,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "velvet-dark-roast",
			Name:             "Velvet Dark Roast",
			CategorySlug:     "espresso",
			ProductType:      "coffee",
			Origin:           "Sumatra & Brazil",
			Region:           "Aceh / Minas Gerais",
			Farm:             "Partner Estates",
			RoastLevel:       "dark",
			Process:          "Wet-Hulled & Natural",
			Altitude:         "1,150–1,500 masl",
			FlavorNotes:      []string{"Dark Chocolate", "Molasses", "Smoked Cedar"},
			BrewMethods:      []string{"Espresso", "French Press", "Moka Pot"},
			ShortDescription: "Full-bodied dark roast with deep cocoa richness and zero burnt ashiness.",
			Description:      "We roast dark with specialty restraint—stopping right at the verge of second crack so rich dark chocolate, molasses, and comforting spice stay sweet and smooth.",
			TastingStory:     "Built for French press loyalists and traditional Italian-style milk espresso.",
			RoasterNotes:     "Carefully controlled exit temp prevents surface oils while maximizing body.",
			ImageURL:         "/images/coffee-espresso.jpg",
			BasePriceCents:   1850,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "seasonal-cold-brew-blend",
			Name:             "Seasonal Cold Brew Blend",
			CategorySlug:     "blends",
			ProductType:      "coffee",
			Origin:           "Colombia & Brazil",
			Region:           "Cauca / Mogiana",
			Farm:             "Partner Estates",
			RoastLevel:       "medium",
			Process:          "Natural & Washed",
			Altitude:         "1,200–1,750 masl",
			FlavorNotes:      []string{"Fudge Brownie", "Sweet Cherry", "Vanilla"},
			BrewMethods:      []string{"Cold Brew", "French Press", "Japanese Iced"},
			ShortDescription: "Sweet, ultra-smooth blend formulated specifically for 14-hour cold immersion.",
			Description:      "Engineered to stay chocolaty and aromatic when steeped cold and served over ice. Sweet cherry brightness prevents the flat, chalky finish common in generic cold brews.",
			TastingStory:     "Tested across 1:6 concentrate and 1:10 ready-to-drink cold steep ratios.",
			RoasterNotes:     "High solubility profile tailored for cold water extraction.",
			ImageURL:         "/images/coffee-blend.jpg",
			BasePriceCents:   1850,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},

		// --- Decaf (2) ---
		{
			Slug:             "colombia-sugarcane-ea-decaf",
			Name:             "Colombia Sugarcane EA Decaf",
			CategorySlug:     "decaf",
			ProductType:      "coffee",
			Origin:           "Colombia",
			Region:           "Tolima",
			Farm:             "Asociación de Productores Tolima",
			RoastLevel:       "medium",
			Process:          "Sugarcane Ethyl Acetate Decaf",
			Altitude:         "1,700 masl",
			FlavorNotes:      []string{"Caramelized Sugar", "Baked Apple", "Milk Chocolate"},
			BrewMethods:      []string{"Espresso", "V60", "Drip", "French Press"},
			ShortDescription: "Naturally decaffeinated with fermented sugarcane so it tastes like real specialty coffee.",
			Description:      "Decaffeinated locally in Colombia using naturally derived ethyl acetate from fermented sugarcane, retaining crisp baked-apple acidity and rich caramel sweetness.",
			TastingStory:     "So sweet and clean that blind tasters routinely mistake it for our regular Huila lot.",
			RoasterNotes:     "Lower charge temperature accommodates more porous decaffeinated green beans.",
			ImageURL:         "/images/coffee-decaf.jpg",
			BasePriceCents:   1950,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         1,
		},
		{
			Slug:             "mexico-mountain-water-decaf",
			Name:             "Mexico Mountain Water Decaf",
			CategorySlug:     "decaf",
			ProductType:      "coffee",
			Origin:           "Mexico",
			Region:           "Chiapas",
			Farm:             "Smallholder Producers Chiapas",
			RoastLevel:       "medium",
			Process:          "Mountain Water Process",
			Altitude:         "1,450 masl",
			FlavorNotes:      []string{"Toasted Walnut", "Cocoa Powder", "Honey"},
			BrewMethods:      []string{"Drip", "French Press", "Espresso"},
			ShortDescription: "Chemical-free glacial water decaf with nutty warmth and gentle cocoa sweetness.",
			Description:      "Decaffeinated with pure glacial water from Pico de Orizaba, removing 99.9% of caffeine while preserving smooth nutty balance for late-night cups.",
			TastingStory:     "Organic-grown Chiapas lots processed through Descamex Mountain Water facility.",
			RoasterNotes:     "Gentle medium roast delivering comforting sweetness with low acidity.",
			ImageURL:         "/images/coffee-decaf.jpg",
			BasePriceCents:   1900,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         1,
		},

		// --- Accessories (5) ---
		{
			Slug:             "precision-burr-hand-grinder",
			Name:             "Precision Burr Hand Grinder",
			CategorySlug:     "accessories",
			ProductType:      "accessory",
			Origin:           "Taiwan",
			RoastLevel:       "none",
			FlavorNotes:      []string{},
			BrewMethods:      []string{"V60", "Espresso", "AeroPress", "French Press"},
			ShortDescription: "CNC-milled 48mm stainless steel heptagonal burrs with 60 stepped click adjustments.",
			Description:      "Machined from a single block of matte-anodized aluminum with dual-bearing shaft stabilization for remarkably uniform particle distribution from fine espresso to coarse immersion.",
			TastingStory:     "Includes travel pouch, cleaning brush, and magnetic catch cup.",
			RoasterNotes:     "Our baristas recommend clicks 18–24 for V60 and 8–12 for espresso.",
			ImageURL:         "/images/accessory-grinder.jpg",
			BasePriceCents:   12900,
			IsFeatured:       true,
			IsSubscribable:   false,
			BagCount:         0,
			AccessoryVars: []accessoryVariantSeed{
				{SKU: "ACC-GRND-BLK", Label: "Matte Charcoal", PriceCents: 12900, Stock: 18},
				{SKU: "ACC-GRND-SLV", Label: "Brushed Silver", PriceCents: 12900, Stock: 14},
			},
		},
		{
			Slug:             "ceramic-pour-over-dripper-02",
			Name:             "Ceramic Pour-Over Dripper 02",
			CategorySlug:     "accessories",
			ProductType:      "accessory",
			Origin:           "Japan",
			RoastLevel:       "none",
			FlavorNotes:      []string{},
			BrewMethods:      []string{"V60", "Pour-Over"},
			ShortDescription: "High-heat-retention kiln-fired ceramic 60-degree cone dripper for 1–4 cups.",
			Description:      "Spiral internal ribs lift the paper filter away from the wall for clean air escape and consistent drawdown times. Hand-glazed stoneware retains slurry temperature throughout extraction.",
			TastingStory:     "Compatible with standard 02 conical paper filters.",
			RoasterNotes:     "Pre-wet filter with 100ml hot water to warm the ceramic body before dosing.",
			ImageURL:         "/images/accessory-dripper.jpg",
			BasePriceCents:   3400,
			IsFeatured:       false,
			IsSubscribable:   false,
			BagCount:         0,
			AccessoryVars: []accessoryVariantSeed{
				{SKU: "ACC-DRIP-SND", Label: "Warm Sand", PriceCents: 3400, Stock: 28},
				{SKU: "ACC-DRIP-ESP", Label: "Espresso Matte", PriceCents: 3400, Stock: 22},
			},
		},
		{
			Slug:             "gooseneck-stovetop-kettle",
			Name:             "Gooseneck Pour Kettle (900ml)",
			CategorySlug:     "accessories",
			ProductType:      "accessory",
			Origin:           "Japan",
			RoastLevel:       "none",
			FlavorNotes:      []string{},
			BrewMethods:      []string{"V60", "Chemex", "AeroPress"},
			ShortDescription: "Counterbalanced stainless gooseneck spout for slow, laminar pour-over control.",
			Description:      "Engineered for effortless flow-rate precision without wrist fatigue. Matte powder-coated stainless steel body works on induction, gas, and electric ranges.",
			TastingStory:     "900ml working capacity with integrated steam-vent lid.",
			RoasterNotes:     "Precision flow restrictor prevents channeling on delicate washed Ethiopians.",
			ImageURL:         "/images/accessory-kettle.jpg",
			BasePriceCents:   7800,
			IsFeatured:       false,
			IsSubscribable:   false,
			BagCount:         0,
			AccessoryVars: []accessoryVariantSeed{
				{SKU: "ACC-KETL-BLK", Label: "Matte Black (900ml)", PriceCents: 7800, Stock: 19},
			},
		},
		{
			Slug:             "digital-brew-scale",
			Name:             "Digital Brew Scale (0.1g)",
			CategorySlug:     "accessories",
			ProductType:      "accessory",
			Origin:           "China",
			RoastLevel:       "none",
			FlavorNotes:      []string{},
			BrewMethods:      []string{"V60", "Espresso", "AeroPress", "French Press"},
			ShortDescription: "Fast-response 0.1g precision scale with auto-tare timer and USB-C rechargeable battery.",
			Description:      "Water-resistant silicone mat, crisp hidden LED readout, and built-in shot timer make repeatable brewing effortless on both pour-over stands and espresso drip trays.",
			TastingStory:     "Max capacity 2,000g with 20-hour USB-C battery life.",
			RoasterNotes:     "The single highest-ROI upgrade for consistent home coffee.",
			ImageURL:         "/images/accessory-scale.jpg",
			BasePriceCents:   4900,
			IsFeatured:       false,
			IsSubscribable:   false,
			BagCount:         0,
			AccessoryVars: []accessoryVariantSeed{
				{SKU: "ACC-SCAL-BLK", Label: "Matte Black", PriceCents: 4900, Stock: 30},
			},
		},
		{
			Slug:             "unbleached-paper-filters-100ct",
			Name:             "Conical Paper Filters 02 (100ct)",
			CategorySlug:     "accessories",
			ProductType:      "accessory",
			Origin:           "Japan",
			RoastLevel:       "none",
			FlavorNotes:      []string{},
			BrewMethods:      []string{"V60", "Pour-Over"},
			ShortDescription: "Oxygen-cleansed Japanese virgin pulp filters for clean, sediment-free drawdown.",
			Description:      "Crisp, fast-draining 02 conical filters manufactured in Japan without chlorine bleach. Produces bright clarity and zero papery aftertaste when rinsed.",
			TastingStory:     "100 filters per pack — roughly three months of daily morning brews.",
			RoasterNotes:     "Fits all standard 02 ceramic, glass, and plastic conical drippers.",
			ImageURL:         "/images/accessory-dripper.jpg",
			BasePriceCents:   950,
			IsFeatured:       false,
			IsSubscribable:   true,
			BagCount:         0,
			AccessoryVars: []accessoryVariantSeed{
				{SKU: "ACC-FILT-100", Label: "Size 02 / 100 Pack", PriceCents: 950, Stock: 90},
				{SKU: "ACC-FILT-300", Label: "Size 02 / 300 Pack", PriceCents: 2500, Stock: 45},
			},
		},

		// --- Bundles (3) ---
		{
			Slug:             "single-origin-discovery-trio",
			Name:             "Single Origin Discovery Trio (3 × 250g)",
			CategorySlug:     "bundles",
			ProductType:      "bundle",
			Origin:           "Ethiopia, Colombia & Kenya",
			Region:           "Multi-Origin Flight",
			Farm:             "Curated Seasonal Selection",
			RoastLevel:       "light",
			Process:          "Washed Flight",
			Altitude:         "1,750–2,150 masl",
			FlavorNotes:      []string{"Bergamot", "Blood Orange", "Blackcurrant"},
			BrewMethods:      []string{"V60", "Chemex", "AeroPress"},
			ShortDescription: "Three 250g single-origin micro-lots roasted together for side-by-side tasting.",
			Description:      "Experience how elevation and terroir transform the cup. Includes Ethiopia Yirgacheffe Kochere, Colombia Huila El Paraíso, and Kenya Nyeri AA with printed tasting cards.",
			TastingStory:     "Counts as 3 coffee bags toward our automatic 3+ bag bundle discount and free shipping.",
			RoasterNotes:     "Roasted on the same morning so all three bags degas on the same schedule.",
			ImageURL:         "/images/bundle-trio.jpg",
			BasePriceCents:   5700,
			IsFeatured:       true,
			IsSubscribable:   true,
			BagCount:         3,
		},
		{
			Slug:             "home-espresso-barista-kit",
			Name:             "Home Espresso Barista Kit",
			CategorySlug:     "bundles",
			ProductType:      "bundle",
			Origin:           "Brazil, Colombia & Sumatra",
			Region:           "Espresso Collection",
			Farm:             "Partner Estates",
			RoastLevel:       "medium",
			Process:          "Natural & Washed",
			Altitude:         "1,150–1,800 masl",
			FlavorNotes:      []string{"Bittersweet Chocolate", "Caramel", "Baked Apple"},
			BrewMethods:      []string{"Espresso", "Moka Pot"},
			ShortDescription: "Three 250g espresso-ready coffees (House Espresso, Velvet Dark, Sugarcane Decaf) + Digital Scale.",
			Description:      "Everything needed to dial in morning lattes and evening decaf cortados. Pairs three complementary 250g roasts with our 0.1g digital brew scale.",
			TastingStory:     "Save compared to buying each bag and accessory separately.",
			RoasterNotes:     "Ideal for home espresso machines and stovetop moka brewers.",
			ImageURL:         "/images/bundle-trio.jpg",
			BasePriceCents:   9600,
			IsFeatured:       false,
			IsSubscribable:   false,
			BagCount:         3,
		},
		{
			Slug:             "pour-over-starter-bundle",
			Name:             "Pour-Over Starter Bundle",
			CategorySlug:     "bundles",
			ProductType:      "bundle",
			Origin:           "Ethiopia & Guatemala",
			Region:           "Filter Pairing",
			Farm:             "Partner Washing Stations",
			RoastLevel:       "light",
			Process:          "Washed",
			Altitude:         "1,600–2,150 masl",
			FlavorNotes:      []string{"Jasmine", "Red Apple", "Roasted Almond"},
			BrewMethods:      []string{"V60", "Pour-Over"},
			ShortDescription: "Ceramic 02 Dripper, 100 paper filters, plus two contrasting 250g single-origin coffees.",
			Description:      "Start brewing cafe-caliber filter coffee at home. Includes our kiln-fired Ceramic Dripper 02, 100 Japanese paper filters, Ethiopia Yirgacheffe, and Guatemala Antigua.",
			TastingStory:     "Comes with a printed 1:16 pour-over recipe card.",
			RoasterNotes:     "Pairs a floral East African lot with a chocolate-forward Central American classic.",
			ImageURL:         "/images/bundle-trio.jpg",
			BasePriceCents:   7600,
			IsFeatured:       false,
			IsSubscribable:   false,
			BagCount:         2,
		},
	}
}
