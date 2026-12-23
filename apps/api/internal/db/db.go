package db

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"log"
	"time"

	"github.com/XSAM/otelsql"
	_ "github.com/jackc/pgx/v5/stdlib"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
)

//go:embed schema.sql
var schemaSQL string

func Open(databaseURL string) (*sql.DB, error) {
	conn, err := otelsql.Open("pgx", databaseURL,
		otelsql.WithAttributes(semconv.DBSystemPostgreSQL),
		otelsql.WithSpanOptions(otelsql.SpanOptions{
			DisableErrSkip: true,
		}),
	)
	if err != nil {
		return nil, err
	}

	if _, err := otelsql.RegisterDBStatsMetrics(conn,
		otelsql.WithAttributes(semconv.DBSystemPostgreSQL),
	); err != nil {
		log.Printf("warning: failed to register db stats metrics: %v", err)
	}

	conn.SetMaxOpenConns(15)
	conn.SetMaxIdleConns(5)
	conn.SetConnMaxLifetime(5 * time.Minute)

	var lastErr error
	for attempt := 1; attempt <= 10; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		lastErr = conn.PingContext(ctx)
		cancel()
		if lastErr == nil {
			log.Println("connected to postgres")
			return conn, nil
		}
		log.Printf("waiting for postgres (attempt %d/10): %v", attempt, lastErr)
		time.Sleep(1500 * time.Millisecond)
	}

	_ = conn.Close()
	return nil, fmt.Errorf("could not reach postgres after retries: %w", lastErr)
}

func Migrate(ctx context.Context, conn *sql.DB) error {
	if _, err := conn.ExecContext(ctx, schemaSQL); err != nil {
		return fmt.Errorf("apply schema migrations: %w", err)
	}
	log.Println("database migrations applied")
	return nil
}
