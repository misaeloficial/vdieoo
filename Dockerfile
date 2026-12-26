FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-liberation libchromaprint-tools unzip && rm -rf /var/lib/apt/lists/*
COPY lyricforge-reparado.zip /tmp/app.zip
RUN unzip -q /tmp/app.zip -d /tmp && mv /tmp/lyricforge /app
WORKDIR /app
RUN npm --prefix server ci --omit=dev && npm --prefix client ci && npm --prefix client run build
ENV NODE_ENV=production DATA_DIR=/var/data
CMD ["node","server/index.js"]
