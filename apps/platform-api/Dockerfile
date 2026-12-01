FROM node:24-alpine
WORKDIR /srv/vibeboard
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY migrations ./migrations
USER node
ENV PLATFORM_API_HOST=0.0.0.0 PLATFORM_API_PORT=8080
EXPOSE 8080
CMD ["node", "src/main.ts"]
