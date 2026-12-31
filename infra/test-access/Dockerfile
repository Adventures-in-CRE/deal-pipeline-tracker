FROM node:24-bookworm-slim
WORKDIR /sim
RUN npm init -y >/dev/null && npm install --silent --no-audit --no-fund jose@6
COPY *.mjs ./
USER node
