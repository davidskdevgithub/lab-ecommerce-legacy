package config

import (
	"os"
	"testing"
)

func TestLoadFFSQLBatch(t *testing.T) {
	tests := []struct {
		name  string
		value string
		set   bool
		want  bool
	}{
		{name: "unset defaults to false", set: false, want: false},
		{name: "empty defaults to false", set: true, value: "", want: false},
		{name: "true string", set: true, value: "true", want: true},
		{name: "TRUE uppercase", set: true, value: "TRUE", want: true},
		{name: "trimmed true", set: true, value: " true ", want: true},
		{name: "numeric 1", set: true, value: "1", want: true},
		{name: "false string", set: true, value: "false", want: false},
		{name: "numeric 0", set: true, value: "0", want: false},
		{name: "invalid falls back to false", set: true, value: "not-a-bool", want: false},
		{name: "yes is invalid for ParseBool and falls back to false", set: true, value: "yes", want: false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FF_SQL_BATCH", tc.value)
			if !tc.set {
				if err := os.Unsetenv("FF_SQL_BATCH"); err != nil {
					t.Fatalf("os.Unsetenv failed: %v", err)
				}
			}

			cfg := Load()
			if cfg.FFSQLBatch != tc.want {
				t.Fatalf("FFSQLBatch = %v, want %v (env set=%v value=%q)", cfg.FFSQLBatch, tc.want, tc.set, tc.value)
			}
		})
	}
}
