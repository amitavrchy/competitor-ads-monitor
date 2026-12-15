# Build stage
FROM apify/actor-node-playwright-chrome:22 AS builder
COPY --chown=myuser package*.json ./
RUN npm ci --include=dev --audit=false
COPY --chown=myuser . ./
RUN npm run build

# Runtime stage
FROM apify/actor-node-playwright-chrome:22
COPY --chown=myuser package*.json ./
RUN npm ci --omit=dev --omit=optional --audit=false \
    && echo "Installed NPM packages:" && (npm list --omit=dev --all || true)
COPY --from=builder --chown=myuser /home/myuser/dist ./dist
COPY --chown=myuser . ./
CMD ["npm", "run", "start", "--silent"]
