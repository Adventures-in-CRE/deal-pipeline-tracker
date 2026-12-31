FROM node:24-bookworm-slim
WORKDIR /app
RUN npm init -y >/dev/null && npm install --silent --no-audit --no-fund pg@8 jose@6
COPY infra/placeholder/server.mjs infra/placeholder/run ./
RUN chmod 0755 run
USER node
