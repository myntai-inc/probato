FROM node:24.11-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY bench ./bench
CMD ["node", "bench/src/rehearse.ts"]
