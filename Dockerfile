# Cockpit 3.0: één image voor het dashboard en de motoren. De compose kiest per container wat er draait.
FROM node:22-alpine
ARG BOUWDATUM=onbekend
ARG VERSIE=onbekend
RUN echo "bouw $BOUWDATUM" && apk upgrade --no-cache && apk add --no-cache tini tzdata smartmontools python3 py3-cryptography
WORKDIR /app
COPY gemeen/ /app/gemeen/
COPY web/ /app/web/
COPY metingen/ /app/metingen/
COPY docker/ /app/docker/
COPY gate/app/ /app/gate/app/
COPY gate/VERSIE /app/gate/VERSIE
ENV TZ=Europe/Amsterdam PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 C3_SOCKET_DIR=/run/c3 C3_DATA=/data DOCK_DATA=/data
LABEL org.opencontainers.image.title="Cockpit" org.opencontainers.image.version=$VERSIE \
      org.opencontainers.image.source="https://github.com/jobberns82/cockpit3.0" \
      org.opencontainers.image.vendor="© 2026 jobberns82. Alle rechten voorbehouden."
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "/app/web/server.js"]
