package config

import (
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Port                string
	DatabaseURL         string
	CORSAllowedOrigins  []string
	SyntheticTrafficKey string
	SimulatedLatencyMS  int
	RateLimitRPM        int
	RateLimitBurst      int
	OTLPEndpoint        string
	AppVersion          string
	DeployEnv           string
	FFSQLBatch          bool
	ExpActive           string
	ExpMode             string
}

func Load() Config {
	originsRaw := getEnv("CORS_ALLOWED_ORIGIN", "http://localhost:3000")
	var origins []string
	for _, part := range strings.Split(originsRaw, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			origins = append(origins, trimmed)
		}
	}

	return Config{
		Port:                getEnv("PORT", "8080"),
		DatabaseURL:         os.Getenv("DATABASE_URL"),
		CORSAllowedOrigins:  origins,
		SyntheticTrafficKey: getEnv("SYNTHETIC_TRAFFIC_KEY", "dev-synthetic-key-change-me"),
		SimulatedLatencyMS:  getEnvInt("SIMULATED_LATENCY_MS", 80),
		RateLimitRPM:        getEnvInt("RATE_LIMIT_RPM", 60),
		RateLimitBurst:      getEnvInt("RATE_LIMIT_BURST", 20),
		OTLPEndpoint:        strings.TrimRight(os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"), "/"),
		AppVersion:          getEnv("APP_VERSION", "v0"),
		DeployEnv:           getEnv("DEPLOY_ENV", "production"),
		FFSQLBatch:          getEnvBool("FF_SQL_BATCH", false),
		ExpActive:           NormalizeExpActive(os.Getenv("EXP_ACTIVE")),
		ExpMode:             NormalizeExpMode(os.Getenv("EXP_MODE")),
	}
}

// NormalizeExpActive constrains EXP_ACTIVE to the closed Carril C allowlist (ADR 0002).
func NormalizeExpActive(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "none", "pdp_rsc", "cwv_v1", "search_v1":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "none"
	}
}

// NormalizeExpMode constrains EXP_MODE to the closed allowlist (ADR 0002).
func NormalizeExpMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "control", "ab", "treatment":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "control"
	}
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return parsed
}

func getEnvBool(key string, fallback bool) bool {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(raw)
	if err != nil {
		return fallback
	}
	return parsed
}
