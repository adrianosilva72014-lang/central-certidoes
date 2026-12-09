# Imagem oficial do Playwright já traz Chromium e dependências do sistema
FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
ENV NODE_ENV=production PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 DATA_DIR=/data HEADLESS=true
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 3000
CMD ["node", "src/server.js"]
