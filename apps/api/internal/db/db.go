package db

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"log"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

//go:embed schema.sql
var schemaSQL string

func Open(databaseURL string) (*sql.DB, error) {
	conn, err := sql.Open("pgx", databaseURL)
	if err != nil {
		return nil, err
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
