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

func TestLoadExpConfig(t *testing.T) {
	t.Run("EXP_ACTIVE normalization", func(t *testing.T) {
		tests := []struct {
			name  string
			value string
			set   bool
			want  string
		}{
			{name: "unset defaults to none", set: false, want: "none"},
			{name: "empty defaults to none", set: true, value: "", want: "none"},
			{name: "explicit none", set: true, value: "none", want: "none"},
			{name: "pdp_rsc", set: true, value: "pdp_rsc", want: "pdp_rsc"},
			{name: "cwv_v1 uppercase with whitespace", set: true, value: "  CWV_V1 ", want: "cwv_v1"},
			{name: "search_v1", set: true, value: "search_v1", want: "search_v1"},
			{name: "invalid arbitrary value falls back to none", set: true, value: "evil_high_card_exp", want: "none"},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				t.Setenv("EXP_ACTIVE", tc.value)
				if !tc.set {
					if err := os.Unsetenv("EXP_ACTIVE"); err != nil {
						t.Fatalf("os.Unsetenv failed: %v", err)
					}
				}
				cfg := Load()
				if cfg.ExpActive != tc.want {
					t.Fatalf("ExpActive = %q, want %q (set=%v raw=%q)", cfg.ExpActive, tc.want, tc.set, tc.value)
				}
			})
		}
	})

	t.Run("EXP_MODE normalization", func(t *testing.T) {
		tests := []struct {
			name  string
			value string
			set   bool
			want  string
		}{
			{name: "unset defaults to control", set: false, want: "control"},
			{name: "empty defaults to control", set: true, value: "", want: "control"},
			{name: "control", set: true, value: "control", want: "control"},
			{name: "ab lowercase", set: true, value: "ab", want: "ab"},
			{name: "treatment uppercase with whitespace", set: true, value: " TREATMENT\t", want: "treatment"},
			{name: "invalid arbitrary value falls back to control", set: true, value: "canary_50", want: "control"},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				t.Setenv("EXP_MODE", tc.value)
				if !tc.set {
					if err := os.Unsetenv("EXP_MODE"); err != nil {
						t.Fatalf("os.Unsetenv failed: %v", err)
					}
				}
				cfg := Load()
				if cfg.ExpMode != tc.want {
					t.Fatalf("ExpMode = %q, want %q (set=%v raw=%q)", cfg.ExpMode, tc.want, tc.set, tc.value)
				}
			})
		}
	})
}
