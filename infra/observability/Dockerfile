FROM otel/opentelemetry-collector-contrib:0.120.0

COPY otel-collector-config.yaml /etc/otelcol-contrib/config-cloud.yaml
COPY otel-collector-local.yaml /etc/otelcol-contrib/config-local.yaml

EXPOSE 4317 4318 13133
