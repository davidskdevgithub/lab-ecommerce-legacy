package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lab-ecommerce-legacy/api/internal/config"
	"github.com/lab-ecommerce-legacy/api/internal/db"
	"github.com/lab-ecommerce-legacy/api/internal/handlers"
	"github.com/lab-ecommerce-legacy/api/internal/middleware"
	"github.com/lab-ecommerce-legacy/api/internal/seed"
	"github.com/lab-ecommerce-legacy/api/internal/telemetry"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "run HTTP healthcheck against local server and exit")
	flag.Parse()

	cfg := config.Load()

	if *healthcheck {
		if err := runHealthcheck(cfg.Port); err != nil {
			log.Printf("healthcheck failed: %v", err)
			os.Exit(1)
		}
		os.Exit(0)
	}

	if cfg.DatabaseURL == "" {
		log.Fatal("DATABASE_URL is required")
	}

	otelProviders, err := telemetry.Init(context.Background(), cfg)
	if err != nil {
		log.Printf("warning: opentelemetry initialization failed (continuing without OTLP): %v", err)
	}
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := otelProviders.Shutdown(sctx); err != nil {
			log.Printf("telemetry shutdown error: %v", err)
		}
	}()

	conn, err := db.Open(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	defer conn.Close()

	startupCtx, cancelStartup := context.WithTimeout(context.Background(), 30*time.Second)
	if err := db.Migrate(startupCtx, conn); err != nil {
		cancelStartup()
		log.Fatalf("database migration failed: %v", err)
	}
	if err := seed.Run(startupCtx, conn); err != nil {
		cancelStartup()
		log.Fatalf("database auto-seed failed: %v", err)
	}
	cancelStartup()

	mux := http.NewServeMux()
	h := handlers.New(conn, cfg)
	h.RegisterRoutes(mux)

	limiter := middleware.NewRateLimiter(cfg.RateLimitRPM, cfg.RateLimitBurst)

	// Middleware order (outermost to innermost):
	// CORS -> SyntheticAuth -> Observability -> Gzip -> RateLimiter -> SimulatedLatency -> CachePolicy -> Mux
	var reqLogger = slog.Default()
	if otelProviders != nil && otelProviders.Logger != nil {
		reqLogger = otelProviders.Logger
	}
	var handler http.Handler = mux
	handler = middleware.CachePolicy(handler)
	handler = middleware.SimulatedLatency(cfg.SimulatedLatencyMS)(handler)
	handler = limiter.Middleware(handler)
	handler = middleware.Gzip(handler)
	handler = middleware.ObservabilityWithConfig(reqLogger, middleware.ObservabilityConfig{
		ExpActive:  cfg.ExpActive,
		ExpMode:    cfg.ExpMode,
		FFSQLBatch: cfg.FFSQLBatch,
	})(handler)
	handler = middleware.SyntheticAuth(cfg.SyntheticTrafficKey)(handler)
	handler = middleware.CORS(cfg.CORSAllowedOrigins)(handler)

	server := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		log.Printf("api listening on :%s (latency=%dms, rate_limit=%d rpm, burst=%d, ff_sql_batch=%t, exp_active=%s, exp_mode=%s)",
			cfg.Port, cfg.SimulatedLatencyMS, cfg.RateLimitRPM, cfg.RateLimitBurst, cfg.FFSQLBatch, cfg.ExpActive, cfg.ExpMode)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	log.Println("shutting down api server...")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}

func runHealthcheck(port string) error {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/health")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("unexpected status code: %d", resp.StatusCode)
	}
	return nil
}
