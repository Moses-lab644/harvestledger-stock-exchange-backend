# HarvestLedger Supplier Stock Exchange
Initial backend service baseline built with TypeScript, Node.js, Fastify, PostgreSQL and Vitest.
## Requirements
- Node.js 20 or later
- npm
- PostgreSQL (for future database integration)
## Installation
    npm install
## Local Environment Setup
Copy `.env.example` to `.env` for local configuration (never commit `.env`):
    cp .env.example .env
## Development
    npm run dev
The service starts on port `3000` by default (configurable via `PORT`).
## Health Check
    GET http://localhost:3000/health
Expected response:
    {
      "status": "ok",
      "service": "harvestledger-exchange-api"
    }
## Production Build
    npm run build
    npm start
## Tests & Coverage
    npm test
    npm run coverage
## Environment & Safety
- The application supports the `PORT` and `HOST` environment variables.
- `.gitignore` excludes `.env` and local secret files while permitting `.env.example`.
- No real credentials or secrets are committed to this repository.

<!-- Baseline verified: .gitignore committed first (746f5b1); npm run dev & GET /health verified -->
