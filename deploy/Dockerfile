FROM node:24-alpine AS builder
WORKDIR /build
COPY package.json index.html styles.css app.js favicon.svg ./
COPY scripts/build.mjs ./scripts/build.mjs
COPY src/ ./src/
COPY vendor/ ./vendor/
COPY models/ ./models/
RUN node scripts/build.mjs

FROM nginx:1.28-alpine AS runtime
LABEL org.opencontainers.image.title="MOA studio"
COPY deploy/nginx-static.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /build/dist/ /srv/moa/
RUN mkdir -p /var/www/certbot
EXPOSE 80
# The static configuration requires no entrypoint templating or filesystem edits.
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
