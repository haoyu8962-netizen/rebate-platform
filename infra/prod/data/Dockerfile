# Production PostgreSQL (B1-26c): the pgvector image staging runs, plus pgBackRest.
#   docker build --platform linux/amd64 -t couli-prod-pg:18-pgbackrest-2.60.2 infra/prod/data
FROM pgvector/pgvector:0.8.6-pg18-trixie
RUN apt-get update \
  && apt-get install -y --no-install-recommends pgbackrest=2.60.2-1.pgdg13+1 ca-certificates \
  && rm -rf /var/lib/apt/lists/*
