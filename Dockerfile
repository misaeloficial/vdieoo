FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-liberation libchromaprint-tools && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package*.json server/.npmrc server/
RUN npm --prefix server ci --omit=dev
COPY client/package*.json client/
RUN npm --prefix client ci
COPY . .
RUN npm --prefix client run build
ENV NODE_ENV=production DATA_DIR=/var/data
CMD ["node","server/index.js"]
