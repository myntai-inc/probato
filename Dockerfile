FROM node:24.11-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY bench ./bench
CMD ["node", "bench/src/rehearse.ts"]
