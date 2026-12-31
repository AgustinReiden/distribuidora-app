# =============================================================================
# Stage 1: Build
# =============================================================================
# node:20-alpine
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder

WORKDIR /app

# Install dependencies first (layer caching)
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

# Copy source and build
COPY . .

# Build args for Vite env vars (baked at compile time).
# Tienen que estar TODAS las que usa el código: una que falte no rompe el
# build, se compila con `undefined` y la feature muere en silencio en prod.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_GOOGLE_API_KEY
# Map ID del vector map (cámara heading-up de navegación). Sin esto el mapa
# cae al raster y se pierde la rotación.
ARG VITE_GOOGLE_MAP_ID
# Key de mosaicos CARTO del mapa Leaflet. Sin esto el mapa cae a OpenStreetMap.
ARG VITE_CARTO_API_KEY
ARG VITE_SENTRY_DSN
ARG VITE_TELEGRAM_BOT_USERNAME
ARG VITE_N8N_WEBHOOK_URL
# Identidad del build para /version.json. Sin esto el build cae al fallback por
# timestamp (`t<base36>`), que sirve para detectar deploys nuevos pero no dice
# qué commit corre: pasarle el SHA hace que el dato sirva para soporte.
ARG VITE_BUILD_ID
# El commit que publica Coolify: lo pasa si «Source commit availability» está en «Available during build».
ARG SOURCE_COMMIT

RUN npm run build:strict

# =============================================================================
# Stage 2: Serve
# =============================================================================
# nginx:1.27-alpine
FROM nginx:1.31-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8

# Remove default config
RUN rm /etc/nginx/conf.d/default.conf

# Copy nginx config as template (envsubst replaces ${N8N_UPSTREAM} at startup)
COPY nginx.conf /etc/nginx/conf.d/default.conf.template

# Copy built assets
COPY --from=builder /app/dist /usr/share/nginx/html

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://localhost/ || exit 1

# N8N upstream URL for reverse proxy (set at runtime, e.g. https://n8n.shycia.com.ar)
ENV N8N_UPSTREAM=""

EXPOSE 80

# At startup: substitute N8N_UPSTREAM in nginx template, then start nginx
CMD ["/bin/sh", "-c", "envsubst '${N8N_UPSTREAM}' < /etc/nginx/conf.d/default.conf.template > /etc/nginx/conf.d/default.conf && nginx -g 'daemon off;'"]
